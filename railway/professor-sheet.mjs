import JSZip from "jszip";
import { SaxesParser } from "saxes";
import { compact, digest } from "./professor-ai.mjs";

const ensure = (ok) => {
  if (!ok) throw new Error("Excel 结构与邮件模板不一致");
};
const xml = (s) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const columns = ["B", "C", "D", "E", "F", "G"];
const headers = ["学校", "所属学院", "教授姓名", "研究室官网", "教授回信", "备注"];
export const emailHeaders = ["教授邮箱", "教授邮件地址", "教授email"];

function parse(text, callbacks) {
  const p = new SaxesParser();
  p.on("doctype", () => ensure(false));
  for (const [k, fn] of Object.entries(callbacks)) p.on(k, (tag) => fn(tag, p.position));
  p.write(text).close();
}

export async function openTable(buffer, readOnly = false, allowBlankTitle = false) {
  ensure(buffer.length < 16 * 1024 * 1024);
  const zip = await JSZip.loadAsync(buffer);
  const entries = Object.values(zip.files);
  ensure(
    entries.length < 2500 &&
      entries.reduce((n, e) => n + (e._data?.uncompressedSize || 0), 0) < 80 * 1024 * 1024,
  );
  const get = async (name) => {
    const entry = zip.file(name);
    ensure(entry);
    return entry.async("string");
  };
  let sheetId, file, sheetName;
  parse(await get("xl/workbook.xml"), {
    opentag({ name, attributes: a }) {
      if (name === "sheet" && (a.name === "邮件发送情况" ||
        (readOnly && ["邮件发送情况一览", "邮件发送记录"].includes(a.name.trim())))) {
        if (sheetId) throw new Error("Excel 有多个候选工作表");
        ensure(!sheetId && (!a.state || a.state === "visible"));
        sheetName = a.name;
        sheetId = a["r:id"];
      }
    },
  });
  if (!sheetId) throw new Error("Excel 缺少邮件发送情况工作表");
  parse(await get("xl/_rels/workbook.xml.rels"), {
    opentag({ name, attributes: a }) {
      if (name === "Relationship" && a.Id === sheetId) {
        ensure(!file && !a.TargetMode && /^(\/?xl\/)?worksheets\/sheet\d+\.xml$/.test(a.Target));
        file = "xl/" + a.Target.replace(/^\/?xl\//, "");
      }
    },
  });
  const shared = [];
  if (zip.file("xl/sharedStrings.xml")) {
    let on = false,
      value = "";
    parse(await get("xl/sharedStrings.xml"), {
      opentag({ name }) {
        if (name === "si") value = "";
        on = name === "t";
      },
      text(t) {
        if (on) value += t;
      },
      closetag({ name }) {
        on = false;
        if (name === "si") shared.push(value);
      },
    });
  }
  const src = await get(file);
  const links = new Map(), rows = new Map(),
    merges = [];
  let row,
    cell,
    reading = false;
  parse(src, {
    opentag({ name, attributes: a, isSelfClosing }, pos) {
      if (name === "sheetProtection" && !readOnly) ensure(false);
      if (name === "hyperlink") links.set(a.ref, a["r:id"]);
      if (name === "mergeCell") merges.push(a.ref);
      if (name === "row") {
        ensure(+a.r > 0 && !rows.has(+a.r));
        row = {
          n: +a.r,
          cells: {},
          start: src.lastIndexOf("<row", pos - 1),
          hidden: a.hidden === "1",
          isSelfClosing,
        };
        rows.set(row.n, row);
      }
      if (name === "c" && row) {
        const col = /^([A-Z]+)\d+$/.exec(a.r)?.[1];
        ensure(col && col + row.n === a.r && !row.cells[col]);
        cell = { value: "", t: a.t, style: a.s, start: src.lastIndexOf("<c", pos - 1), formula: false };
        row.cells[col] = cell;
      }
      if (name === "f" && cell) cell.formula = true;
      reading = name === "v" || name === "t";
    },
    text(t) {
      if (cell && reading) cell.value += t;
    },
    closetag({ name }, pos) {
      reading = false;
      if (name === "c" && cell) {
        if (cell.t === "s") {
          ensure(shared[+cell.value] !== undefined);
          cell.value = shared[+cell.value];
        }
        cell.end = pos;
        cell = null;
      }
      if (name === "row" && row) {
        row.end = pos;
        row = null;
      }
    },
  });
  const first = rows.get(1)?.cells.A;
  const blankTitle = !compact(first?.value) && !first?.formula;
  if (!readOnly) {
    ensure((blankTitle && allowBlankTitle) || (!first?.formula && compact(first?.value) === "邮件发送情况一览"));
    ensure(columns.every((c, i) => !rows.get(2)?.cells[c]?.formula && compact(rows.get(2)?.cells[c]?.value) === headers[i]));
  }
  const urls = new Map();
  const rels = file.replace(/(sheet\d+\.xml)$/, "_rels/$1.rels");
  if (readOnly && links.size && zip.file(rels)) parse(await get(rels), {
    opentag({name, attributes: a}) {
      if (name === "Relationship" && a.Type?.endsWith("/hyperlink") && a.TargetMode === "External")
        urls.set(a.Id, a.Target);
    },
  });
  return { zip, rows, merges, src, file, sheetName, blankTitle, hyperlink: ref => urls.get(links.get(ref)) };
}

export async function inspectBook(buffer) {
  const { blankTitle } = await openTable(buffer,false,true);
  return { blankTitle };
}

const order = (a, b) => a.length - b.length || a.localeCompare(b);
function emailPlan({rows, merges}, number, email) {
  if (!email) return {};
  if (!/^[^\s@=+\-][^\s@]*@[^\s@]+\.[^\s@]+$/.test(email)) return { issue: "教授邮箱格式需核实" };
  const head = rows.get(2);
  const matches = Object.keys(head.cells).filter(c => emailHeaders.includes(compact(head.cells[c].value)));
  const col = matches[0] || "H";
  if (matches.length > 1 || order(col, "H") < 0 || head.cells[col]?.formula || head.hidden)
    return { issue: "教授邮箱表头冲突" };
  const occupied = c => c?.formula || c?.value;
  const merged = merges.some(range => {
    const [from, to = from] = range.split(":");
    const lo = from.replace(/\d/g, ""), hi = to.replace(/\d/g, "");
    return order(lo,col) <= 0 && order(col,hi) <= 0;
  });
  if (merged) return { issue: "教授邮箱列存在合并单元格" };
  if (!matches.length && [...rows.values()].some(r => occupied(r.cells.H)))
    return { issue: "教授邮箱 H 列已占用" };
  const current = rows.get(number)?.cells[col];
  if (current?.formula || (current?.value && current.value !== email)) return { issue: "教授邮箱已有不同内容或公式" };
  return { col, addHeader: !matches.length, write: !current?.value };
}

function rowPatch(sheet, item) {
  const { rows, merges } = sheet;
  const filled = [...rows.values()]
    .sort((a, b) => a.n - b.n)
    .filter((r) => r.n >= 3 && Object.values(r.cells).some((c) => c.value || c.formula));
  const matches = filled.filter(
    (r) =>
      compact(r.cells.D?.value) === compact(item.name) &&
      (!compact(r.cells.B?.value) || compact(r.cells.B?.value) === compact(item.school)),
  );
  ensure(item.school && item.name);
  if (matches.length > 1 || matches.some((r) => !r.cells.B?.value)) throw new Error("Excel 教授身份需核实");
  if (item.emailOnly && matches.length !== 1) throw new Error("Excel 原教授行已变更，请核实");
  const number = matches[0]?.n || (filled.at(-1)?.n || 2) + 1;
  const row = rows.get(number);
  const cells = row?.cells || {};
  const test = /(?:^|\s|\[|【)TEST(?:$|\s|\]|】)/i.test(cells.G?.value || "");
  if (matches.length && (item.test !== test || /测试(?:邮件|记录|专用|数据)|^测试$/.test(cells.G?.value || "")))
    throw new Error("测试与正式记录冲突");
  if (item.email && (cells.B?.formula || cells.D?.formula)) throw new Error("Excel 教授身份含公式，请核实");
  if (cells.C?.value && item.faculty && !compact(cells.C.value).includes(compact(item.faculty)))
    throw new Error("Excel 所属学院需核实");
  if (
    row?.hidden ||
    merges.some((range) => {
      if (order(range.split(":")[0].replace(/\d/g, ""), "G") > 0) return false;
      const [lo, hi] = range.split(":").map((a) => Number(a.replace(/[A-Z]/g, "")));
      return lo <= number && (hi || lo) >= number;
    })
  )
    throw new Error("Excel 目标行隐藏或有合并单元格");
  const changes = {};
  const values = {
    B: item.school,
    C: [item.faculty, item.major].filter(Boolean).join(" · "),
    D: item.name,
    E: item.lab,
    G: item.test ? "TEST" : "",
  };
  for (const [col, v] of Object.entries(item.emailOnly ? {} : values)) {
    if (v && !cells[col]?.value && !cells[col]?.formula) changes[col] = v;
  }
  const old = cells.F?.value || "";
  let reply = old;
  for (const m of item.emailOnly ? [] : item.replies) {
    const body = m.body.trim();
    const label = "【回信 " + m.time + "】";
    if (
      !body ||
      reply.includes(label) ||
      (item.replies[0] === m && (compact(old) === compact(body) || old.startsWith(body + "\n\n【回信 ")))
    )
      continue;
    // Preserve manually authored or rich text instead of converting it to plain text.
    if (
      cells.F?.formula ||
      (old &&
        !item.previousReply &&
        !item.replies.some((x) => x.body === old || old.startsWith(x.body + "\n\n【回信 ")))
    )
      throw new Error("已有人工回信，请核对");
    if (item.previousReply && item.previousReply !== digest(old)) throw new Error("回信已被修改，请核对");
    if (old && cells.F.t !== "inlineStr" && !item.previousReply) throw new Error("已有人工回信，请核对");
    reply += (reply ? "\n\n" : "") + label + "\n" + body;
  }
  if (reply !== old) changes.F = reply;
  const plan = emailPlan(sheet, number, item.email);
  if (plan.write) changes[plan.col] = item.email;
  if (!Object.keys(changes).length) return { number, reply, plan };
  const patch = editRow(sheet, number, changes);
  return { number, reply, patch, changes, plan };
}

function editRow({ rows, src }, number, changes) {
  const row = rows.get(number), cells = row?.cells || {};
  const columns = Object.keys(changes).sort(order);
  const safeValue = (val) => {
    if (val.length > 32767 || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(val))
      throw new Error("单元格内容超出 Excel 限制");
    return xml(val.replace(/_x[\da-f]{4}_/gi, (part) => "_x005F_" + part.slice(1)));
  };
  const makeCell = (col) => {
    const style = cells[col]?.style ?? rows.get(number - 1)?.cells[col]?.style;
    return (
      '<c r="' +
      col +
      number +
      '"' +
      (style && /^\d+$/.test(style) ? ' s="' + style + '"' : "") +
      ' t="inlineStr"><is><t xml:space="preserve">' +
      safeValue(changes[col]) +
      "</t></is></c>"
    );
  };
  let patch;
  if (!row || row.isSelfClosing) {
    const pos =
      row?.start ?? [...rows.values()].find((r) => r.n > number)?.start ?? src.indexOf("</sheetData>");
    ensure(pos > 0);
    patch = [
      pos,
      row?.end ?? pos,
      '<row r="' +
        number +
        '">' +
        columns
          .filter((c) => changes[c])
          .map(makeCell)
          .join("") +
        "</row>",
    ];
  } else {
    let content = src.slice(row.start, row.end);
    const edits = [];
    for (const col of columns.filter((c) => changes[c])) {
      const next = Object.keys(cells).sort(order).find((k) => order(k, col) > 0);
      const start = cells[col]?.start ?? cells[next]?.start ?? src.lastIndexOf("</row>", row.end);
      ensure(start >= row.start && start < row.end);
      edits.push([start - row.start, (cells[col]?.end ?? start) - row.start, makeCell(col)]);
    }
    for (const [start, end, text] of edits.reverse())
      content = content.slice(0, start) + text + content.slice(end);
    patch = [row.start, row.end, content];
  }
  return patch;
}

export async function patchBook(buffer, item) {
  const sheet = await openTable(buffer,false,item.allowBlankTitle === true);
  const update = rowPatch(sheet, item);
  const status = { row: update.number, hash: digest(update.reply) };
  const { issue, addHeader, col: emailColumn } = update.plan;
  if (issue) status.emailIssue = issue;
  if (emailColumn) status.emailColumn = emailColumn;
  if (!update.patch) return status;
  const patches = [update.patch];
  if (addHeader) patches.push(editRow(sheet, 2, { H: "教授邮箱" }));
  const right = emailColumn || "G";
  const result = patches.sort((a,b) => b[0]-a[0]).reduce((src, [start, end, chunk]) =>
    src.slice(0,start) + chunk + src.slice(end), sheet.src).replace(
    /(<dimension ref="[A-Z]+\d+:)([A-Z]+)(\d+)"/,
    (_, prefix, col, last) =>
      prefix + (order(col,right) < 0 ? right : col) + Math.max(+last, update.number) + '"',
  );
  sheet.zip.file(sheet.file, result);
  const output = await sheet.zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const check = await openTable(output,false,item.allowBlankTitle === true);
  if (addHeader) ensure(check.rows.get(2).cells.H.value === "教授邮箱");
  ensure(
    Object.entries(update.changes).every(
      ([col, val]) => check.rows.get(update.number)?.cells[col]?.value === val,
    ),
  );
  return { ...status, output };
}
