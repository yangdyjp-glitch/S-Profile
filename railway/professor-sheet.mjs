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

function parse(text, callbacks) {
  const p = new SaxesParser();
  p.on("doctype", () => ensure(false));
  for (const [k, fn] of Object.entries(callbacks)) p.on(k, (tag) => fn(tag, p.position));
  p.write(text).close();
}

async function openTable(buffer, allowBlankTitle = false) {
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
  let sheetId, file;
  parse(await get("xl/workbook.xml"), {
    opentag({ name, attributes: a }) {
      if (name === "sheet" && a.name === "邮件发送情况") {
        ensure(!sheetId && (!a.state || a.state === "visible"));
        sheetId = a["r:id"];
      }
    },
  });
  ensure(sheetId);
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
  const rows = new Map(),
    merges = [];
  let row,
    cell,
    reading = false;
  parse(src, {
    opentag({ name, attributes: a, isSelfClosing }, pos) {
      if (name === "sheetProtection") ensure(false);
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
  ensure((blankTitle && allowBlankTitle) || (!first?.formula && compact(first?.value) === "邮件发送情况一览"));
  ensure(columns.every((c, i) => !rows.get(2)?.cells[c]?.formula && compact(rows.get(2)?.cells[c]?.value) === headers[i]));
  return { zip, rows, merges, src, file, blankTitle };
}

export async function inspectBook(buffer) {
  const { blankTitle } = await openTable(buffer,true);
  return { blankTitle };
}

function rowPatch(sheet, item) {
  const { rows, merges, src } = sheet;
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
  const number = matches[0]?.n || (filled.at(-1)?.n || 2) + 1;
  const row = rows.get(number);
  const cells = row?.cells || {};
  const test = /(?:^|\s|\[|【)TEST(?:$|\s|\]|】)/i.test(cells.G?.value || "");
  if (matches.length && item.test !== test) throw new Error("测试与正式记录冲突");
  if (cells.C?.value && item.faculty && !compact(cells.C.value).includes(compact(item.faculty)))
    throw new Error("Excel 所属学院需核实");
  if (
    row?.hidden ||
    merges.some((range) => {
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
  for (const [col, v] of Object.entries(values)) {
    if (v && !cells[col]?.value && !cells[col]?.formula) changes[col] = v;
  }
  const old = cells.F?.value || "";
  let reply = old;
  for (const m of item.replies) {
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
  if (!Object.keys(changes).length) return { number, reply };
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
      const next = Object.keys(cells).find((k) => k.length > 1 || k > col);
      const start = cells[col]?.start ?? cells[next]?.start ?? src.lastIndexOf("</row>", row.end);
      ensure(start >= row.start && start < row.end);
      edits.push([start - row.start, (cells[col]?.end ?? start) - row.start, makeCell(col)]);
    }
    for (const [start, end, text] of edits.reverse())
      content = content.slice(0, start) + text + content.slice(end);
    patch = [row.start, row.end, content];
  }
  return { number, reply, patch, changes };
}

export async function patchBook(buffer, item) {
  const sheet = await openTable(buffer,item.allowBlankTitle === true);
  const update = rowPatch(sheet, item);
  const status = { row: update.number, hash: digest(update.reply) };
  if (!update.patch) return status;
  const [start, end, chunk] = update.patch;
  const result = (sheet.src.slice(0, start) + chunk + sheet.src.slice(end)).replace(
    /(<dimension ref="[A-Z]+\d+:)([A-Z]+)(\d+)"/,
    (_, prefix, col, last) =>
      prefix + (col.length === 1 && col < "G" ? "G" : col) + Math.max(+last, update.number) + '"',
  );
  sheet.zip.file(sheet.file, result);
  const output = await sheet.zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" });
  const check = await openTable(output,item.allowBlankTitle === true);
  ensure(
    Object.entries(update.changes).every(
      ([col, val]) => check.rows.get(update.number)?.cells[col]?.value === val,
    ),
  );
  return { ...status, output };
}
