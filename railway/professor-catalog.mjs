import ExcelJS from "exceljs";
import JSZip from "jszip";
import { digest } from "./professor-ai.mjs";
import { emailOf, web } from "./professor-records.mjs";

export const columns = [
  "学校",
  "所属研究科",
  "所属专攻",
  "教授联系邮件",
  "教授姓名",
  "教授职称",
  "研究方向关键词",
  "教授介绍链接",
  "研究室官网链接",
];
const aliases = [
  ["学校名称", "大学名称", "大学", "大学名", "院校名称", "申请学校"],
  ["研究科", "所属学院"],
  ["专攻", "所属专业"],
  [
    "教授联系邮箱",
    "教授邮箱",
    "教授邮件",
    "教授邮件地址",
    "联系邮件",
    "联系邮箱",
    "教授联络邮箱",
    "教授联络邮件",
    "教授电子邮箱",
    "教授联系方式（邮箱）",
    "教授联系地址",
  ],
  ["教授名", "教授名字", "教员姓名", "导师姓名", "教授姓名（日文）", "教授姓名(日文)"],
  ["职称", "教授职位", "教授职务", "职位"],
  [
    "研究方面关键词",
    "研究方向关键字",
    "研究方面关键字",
    "研究方向",
    "研究关键词",
    "研究内容关键词",
    "研究领域关键词",
    "研究方向(关键词)",
  ],
  [
    "教授介绍网址",
    "教授主页链接",
    "教授介绍",
    "教授个人主页",
    "教授介绍网页",
    "教授个人主页链接",
    "教授个人介绍链接",
    "教授网页链接",
  ],
  ["研究室官网", "研究室网址", "研究室官网网址", "研究室主页", "研究室主页链接", "研究室链接", "研究室网站链接"],
];
const text = (value) =>
  String(value ?? "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim();
const norm = (v) => text(v).normalize("NFKC").replace(/\s/g, "");
const header = (v) =>
  norm(v)
    .replace(/[*＊:：]+$|[（(](?:必填|选填|非必填)[）)]$/g, "")
    .replaceAll("鏈接", "链接")
    .replaceAll("學校", "学校")
    .replaceAll("聯繫", "联系")
    .replaceAll("職稱", "职称")
    .replaceAll("關鍵詞", "关键词")
    .replaceAll("郵件", "邮件")
    .replaceAll("專攻", "专攻");
const missing = (v) =>
  !v ||
  /^(?:[-—–~－/／?？.。×＊*]+|无|暂无|没有|不明|不详|待定|未定|待查|待补充|なし|無し|无链接|无邮箱|N\/A|NULL|#N\/A|#REF!)$/i.test(
    norm(v),
  );
// ExcelJS can wrap rich text inside the display value of a hyperlink.
export function cellLabel(v, depth = 0) {
  if (v == null || depth > 6 || v.error) return "";
  if (typeof v !== "object" || v instanceof Date) return String(v);
  if (Array.isArray(v.richText)) return v.richText.map(t => cellLabel(t?.text, depth+1)).join("");
  return cellLabel(v.text ?? v.result, depth+1);
}
function value(cell, col) {
  const v = cell.value;
  if (v == null || v.error || v.result?.error) return "";
  const raw = text(cellLabel(v));
  const url = text(v.hyperlink || /^\s*=?HYPERLINK\(\s*"([^"]+)"/i.exec(v.formula || "")?.[1]);
  if (col === 4 && !emailOf(raw) && /^mailto:/i.test(url)) return url.slice(7).split("?")[0];
  if ((col === 8 || col === 9) && !web(raw) && web(url)) return url;
  if (col > 9 && !raw && web(url)) return url;
  if (raw && (col === 4 || col === 8 || col === 9)) return raw.replace(/＠/g, "@").replace(/：\/\//g, "://");
  return raw;
}
export function link(v) {
  const url = text(v);
  return web(url) && !/[\s<>]/.test(url) ? url : "";
}

const addressRE =
  /^[a-z0-9_+'.%&~-]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/i;
const folded = (v) => text(v).normalize("NFKC").toLowerCase().replace(/\s/g, "");
function singleAddress(str) {
  const s = str.replace(/^mailto:/i, "").replace(/[。.,，;；]+$/g, "");
  if (
    !addressRE.test(s) ||
    s.startsWith(".") ||
    s.includes("..") ||
    s.includes(".@") ||
    s.indexOf("@") > 64 ||
    s.length > 254
  )
    return "";
  return emailOf(s);
}

// Only decode explicit spellings. Never manufacture a username or a domain.
export function catalogEmail(input) {
  const s = text(input)
    .normalize("NFKC")
    .replace(/[\[({【〈<]\s*(?:at|アット(?:マーク)?|@)\s*[\])}】〉>]/gi, "@")
    .replace(/[\[({【〈<]\s*(?:dot|ドット|\.)\s*[\])}】〉>]/gi, ".")
    .replace(/。(?=[a-z]{2,}(?:[.。]|$))/gi, ".")
    .replace(/^mailto:([^?]+)\?.*$/i, "$1")
    .replace(/^([a-z0-9.+_%~-]+)\s*[★☆●◎※]\s*([a-z0-9.-]+\.[a-z]{2,})$/i, "$1@$2")
    .replace(
      /^(?:(?:教授|教员|教师|个人)?(?:联系)?(?:邮箱|邮件|電子郵件|电子邮件|电邮|e-?mail|mail|メール(?:アドレス)?)(?:地址)?\s*[:：]?\s*)/i,
      (m) => (/[:：\s]|[\u3000-\u9fff]/.test(m) ? "" : m),
    )
    .replace(/\s*@\s*/g, "@")
    .replace(/\s*\.\s*/g, ".")
    .trim();
  if (
    !s ||
    (s.match(/@/g) || []).length !== 1 ||
    /(?:学生|教務|教务|办公室|事務局|招生办|秘书|秘書|管理员|事务室|教員以外|学部入試|大学院係)/.test(s)
  )
    return "";
  const direct = singleAddress(s);
  if (direct) return direct;
  const wrapped = /^[<【(「\[]?\s*([a-z0-9_.+%&'~-]+@[a-z0-9.-]+\.[a-z]{2,})\s*[>】)」\]]?$/i.exec(s);
  if (wrapped) return singleAddress(wrapped[1]);
  const parts = s.match(
    /(?:^|[\s<（(「【:：、,，;；\u3000-\u9fff])([a-z0-9_.+%&'~-]+@[a-z0-9.-]+\.[a-z]{2,})(?=$|[\s>）)」】。、,，;；\u3000-\u9fff])/i,
  );
  if (!parts || /https?:\/\//i.test(s)) return "";
  return singleAddress(parts[1]);
}
function href(cell) {
  const v = cell.value;
  return text(v?.hyperlink || /^\s*=?HYPERLINK\(\s*"([^"]+)"/i.exec(v?.formula || "")?.[1]);
}
function cellEmail(cell) {
  const address = catalogEmail(value(cell)),
    dest = href(cell);
  if (!/^mailto:/i.test(dest)) return address;
  let mail = dest.slice(7).split("?")[0];
  try {
    mail = decodeURIComponent(mail);
  } catch {
    return "";
  }
  const target = catalogEmail(mail);
  if (address && target && folded(address) !== folded(target)) return "";
  return address || target;
}
function reference(cell) {
  const v = value(cell, 8);
  const raw = link(v) || link(href(cell));
  if (raw) return raw;
  const urls = v.match(/https?:\/\/[^\s<>「」【】。，；]+/gi);
  return urls?.length === 1 ? link(urls[0]) : "";
}

const letters = "ABCDEFGHI";
export const required = [0, 1, 3, 4];
const extraNames = [
  [
    "学校名",
    "学校名(日文)",
    "大学名称(日文)",
    "大学名称(中文)",
    "大学(学校)",
    "大学院大学",
    "院校",
    "校名",
    "申请院校",
    "大学院校",
    "日本大学",
    "大学院名称",
    "学校名称(日文)",
    "大学名(日文)",
    "school",
    "university",
    "大学院名",
  ],
  [
    "研究科名",
    "所属研究科/所属专攻",
    "所属研究科・所属专攻",
    "所属研究科及所属专攻",
    "所属研究科、所属专攻",
    "研究科/专攻",
    "所属学部/研究科",
    "所属院系",
    "所属院校/学院",
    "学院",
    "学部",
    "学部名",
    "研究科名称",
    "研究科/学部",
    "所属学部",
    "所属研究院",
    "所属研究科/学部",
    "大学院研究科",
    "faculty",
    "所属学科",
  ],
  [
    "専攻",
    "専攻名",
    "所属専攻",
    "专业",
    "专攻名",
    "专攻名称",
    "所属专攻名",
    "专业名称",
    "专攻/专业",
    "专业方向",
    "所属方向",
    "major",
  ],
  [
    "E-Mail",
    "email",
    "教授E-mail",
    "教授email地址",
    "教授邮箱地址",
    "教授联系邮件地址",
    "电子邮件",
    "邮箱",
    "邮箱地址",
    "邮件地址",
    "联系邮件地址",
    "联络邮箱",
    "mail",
    "e-mailaddress",
    "メール",
    "メールアドレス",
    "教授メールアドレス",
    "連絡先メールアドレス",
    "教授のメールアドレス",
    "教授mail",
    "教授联系方式(邮箱)",
    "教授联系邮箱地址",
    "教授的邮箱",
    "教师邮箱",
    "导师邮箱",
    "教授联系用邮箱",
  ],
  [
    "教授",
    "教授名(汉字)",
    "教授姓名(英文)",
    "教授姓名(日文汉字)",
    "教授姓名(中文)",
    "教授全名",
    "教授名前",
    "教授名称(日文)",
    "教授名(中文)",
    "教员",
    "导师",
    "教师姓名",
    "教授氏名",
    "老师姓名",
    "氏名",
    "教員名",
    "指導教員",
    "姓名",
    "教授名称",
    "教员名",
    "教授姓名(汉字)",
    "教授姓名(日语)",
    "教授名(日文)",
    "professor",
  ],
  [
    "职务",
    "教员职称",
    "职名",
    "役職",
    "职位名称",
    "职阶",
    "教員職名",
    "教授职名",
    "教授职别",
    "职称(教授/副教授)",
    "position",
  ],
  [
    "研究领域",
    "研究内容",
    "研究方向及关键词",
    "研究课题",
    "主要研究方向",
    "研究方向关键词(日文)",
    "教授研究方向",
    "研究内容关键字",
    "研究分野",
    "研究テーマ",
    "研究キーワード",
    "研究关键字",
    "研究方向/关键词",
    "研究方向&关键词",
    "keywords",
  ],
  [
    "教授个人链接",
    "教授个人网页",
    "教授官网链接",
    "教授主页",
    "教授个人介绍",
    "教授紹介",
    "教授个人页",
    "教授介绍网站",
    "教授详细介绍链接",
    "教授信息链接",
    "教授研究介绍链接",
    "教授官网",
    "教授网址",
    "教授网站",
    "教授简介",
    "教授简介链接",
    "教授介绍页面",
    "教员介绍链接",
    "教授介绍url",
    "教员主页",
    "教授个人主页网址",
    "教授链接",
    "研究者情報",
    "教授ホームページ",
    "profileurl",
  ],
  [
    "研究室官网地址",
    "研究室官方链接",
    "研究室官方网页",
    "研究室官方网站",
    "研究室网站",
    "研究室网站地址",
    "研究室主页网址",
    "研究室网页",
    "研究室网页链接",
    "实验室官网",
    "实验室官网链接",
    "研究室url",
    "研究室hp",
  ],
];
const key = (v) =>
  header(v)
    .toLowerCase()
    .replaceAll("專", "专")
    .replaceAll("學", "学")
    .replaceAll("聯", "联")
    .replaceAll("絡", "络")
    .replaceAll("鏈", "链")
    .replaceAll("稱", "称")
    .replaceAll("網址", "网址")
    .replaceAll("郵", "邮")
    .replaceAll("網", "网")
    .replaceAll("職", "职")
    .replaceAll("紹", "绍")
    .replaceAll("關", "关")
    .replaceAll("鍵", "键")
    .replaceAll("詞", "词")
    .replace(/[（(](?:如果有|如有|没有可不填|无则不填|必填项|可选|选填项|链接|url)[)）]$/i, "")
    .replace(/[*:]+$/g, "");
const headerCodes = new Map();
columns.forEach((name, i) => [name, ...aliases[i], ...extraNames[i]].forEach((t) => headerCodes.set(key(t), i)));
function classify(h) {
  const k = key(h);
  if (headerCodes.has(k)) return headerCodes.get(k);
  if (/^(?:教授|导师|教员)(?:姓名|名字|名)\([^()]{1,14}\)$/.test(k) && !/读|音|假名|拼音|カナ|ふりがな/.test(k))
    return 4;
  if (/^所属研究科.{0,4}所属专攻$/.test(k)) return 1;
  if (
    /^(?:教授|教员|导师|教师)?(?:联系|联络)?(?:邮箱|电子邮件|邮件|e-?mail)(?:地址)?\(.{1,30}\)$/.test(k) &&
    !/来源|秘书|助理|事务|办公室|事務/.test(k)
  )
    return 3;
  if (/^研究(?:领域|方向|方面|内容)(?:的)?(?:[(/、:]*关键词|[(/、:]*关键字)/.test(k)) return 6;
  return -1;
}
const colName = (n) =>
  n ? (n > 26 ? colName(Math.floor((n - 1) / 26)) : "") + String.fromCharCode(65 + ((n - 1) % 26)) : "";

function findLayout(sheet) {
  let chosen;
  for (let i = 1; i <= Math.min(20, sheet.rowCount); i++) {
    const row = sheet.getRow(i);
    const keys = new Map(),
      groups = columns.map(() => []);
    row.eachCell((c, j) => {
      const v = key(value(c));
      const code = classify(v);
      if (code >= 0) groups[code].push(j);
      if (v) keys.set(j, v);
    });
    const strength = groups.slice(0, 8).filter((g) => g.length).length;
    const score = strength + 3 * required.filter((j) => groups[j].length).length;
    if (strength < 3 || (!groups[0].length && !groups[1].length) || ![3, 4].some((j) => groups[j].length))
      continue;
    if (!chosen || score > chosen.score) chosen = { i, keys, groups, score };
    if (strength === 8) break;
  }
  if (!chosen) return;
  const { i, keys, groups } = chosen;
  const col = groups.map((g) => (g.length === 1 ? g[0] : 0));
  for (const j of [0, 1, 3, 4, 7, 8])
    if (groups[j].length > 1) {
      const exact = groups[j].filter((n) => keys.get(n) === key(columns[j]));
      if (exact.length === 1) col[j] = exact[0];
    }
  const rows = [];
  sheet.eachRow((r) => {
    if (r.number > i && rows.length < 120) rows.push(r);
  });
  const evidence = (j, kind) => {
    let n = 0,
      good = 0;
    for (const r of rows) {
      const cell = r.getCell(j);
      if (!value(cell) && !href(cell)) continue;
      n++;
      if (kind(cell)) good++;
    }
    return good >= 2 && good / n >= 0.75;
  };
  let mailMode = "";
  if (!col[3]) {
    // A named email column always wins over positional inference. Never use
    // student/office contacts, remarks or emails from another record.
    const candidates = groups[3].length
      ? groups[3]
      : Array.from({ length: Math.min(40, Math.max(12, sheet.columnCount)) }, (_, k) => k + 1).filter(
          (j) =>
            !col.includes(j) &&
            (!keys.has(j) ||
              /^(?:教授)?(?:联系方式|联络方式|联系先|联系|联络|連絡先|电子信箱|信箱|电邮|メール先|contact)$/.test(
                keys.get(j),
              )),
        );
    const strong = candidates.filter((j) => evidence(j, cellEmail));
    if (strong.length === 1) {
      col[3] = strong[0];
      mailMode = "按列内邮箱格式识别";
    }
  }
  if (
    !col[0] &&
    col[1] === 2 &&
    col[2] === 3 &&
    !col.includes(1) &&
    !/(?:排名|序号|编号)/.test(keys.get(1) || "") &&
    evidence(1, (c) => /大学|大學|学校|大学院|大学校|university|institute/i.test(value(c)))
  )
    col[0] = 1;
  if (
    !col[4] &&
    !col.includes(5) &&
    !/(性别|年龄|职称|备注|读音|学生|担当)/.test(keys.get(5) || "") &&
    col[3] === 4 &&
    col[5] === 6 &&
    col[6] === 7 &&
    evidence(5, (c) => /^[\p{L}.\s·・-]{2,60}$/u.test(value(c)) && !/研究科|研究室|大学|教授/.test(value(c)))
  )
    col[4] = 5;
  const numbered = [...keys]
    .filter(([, k]) => /^研究(?:方向|方面|关键词|关键字|领域|课题|内容|テーマ|分野)?[一二三四五六1-9]$/.test(k))
    .map(([j]) => j);
  return { head: i, col, keys, groups, mailMode, numbered };
}
// A single name followed by a blank line and study topics is common in linked staff tables.
export function catalogName(text) {
  const match=/^([\p{Script=Han}々]{1,6}[ 　]+[\p{Script=Han}々]{1,6})\r?\n[ \t　]*\r?\n(.+)$/su.exec(text);
  if(match&&match[2].split(/\r?\n/).every(line=>/^[\p{L}・ー]{2,30}(学|論|史|研究|哲学|学研究)$/u.test(line)))return match[1];
  return text;
}
export async function parseCatalog(bytes, inspectRow) {
  if (!bytes?.length || bytes.length >= 16777216) throw Error("size");
  const zip = await JSZip.loadAsync(bytes);
  const entries = Object.values(zip.files);
  if (
    entries.length >= 2500 ||
    entries.reduce((n, e) => n + (e._data?.uncompressedSize || 0), 0) >= 80 * 1024 * 1024
  )
    throw Error("size");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes, {
    ignoreNodes: ["drawing", "picture", "conditionalFormatting", "dataValidations", "extLst"],
  });

  const records = [],
    rejected = [],
    issues = {},
    layouts = [];
  let foundMail = 0,
    emailFixed = 0;
  for (const sheet of wb.worksheets) {
    if (sheet.state === "hidden" || sheet.state === "veryHidden") continue;
    const layout = findLayout(sheet);
    if (!layout) continue;
    const { head, col, mailMode, numbered } = layout;
    const used = new Set(col.filter(Boolean));
    const labels = [];
    sheet.getRow(head).eachCell((c, i) => {
      if (!used.has(i) && value(c)) labels.push([i, colName(i), value(c)]);
    });
    const labeled = new Set(labels.map(([i]) => i));
    const absent = required
      .filter((j) => !col[j])
      .map((j) => letters[j])
      .join("");
    layouts.push({ sheet: sheet.name, cols: col.map(colName), mailMode, missing: absent });
    sheet.eachRow((row) => {
      if (row.number <= head) return;
      const cell = (j) => (col[j] ? row.getCell(col[j]) : null);
      const get = (j) => (cell(j) ? j===4?catalogName(value(cell(j))):value(cell(j)) : "");
      const optional = (j) => (missing(get(j)) ? "" : get(j));
      const school = get(0),
        faculty = get(1),
        raw = get(3),
        name = get(4);
      const email = cell(3) ? cellEmail(cell(3)) : "";
      if(typeof inspectRow==="function")inspectRow(sheet.name,row.number,{name,email,school,faculty});
      if (!school && !faculty && !name && !email && !raw) return;
      if (classify(school) === 0 && classify(faculty) === 1 && classify(name) === 4) return;
      if (email) foundMail++;
      const problems = [];
      let blanks = "";
      for (const j of required) {
        const v = get(j);
        const isEmpty = missing(v) && !(j === 3 && email);
        const bad =
          isEmpty ||
          (j === 3 && !email) ||
          (j === 4 &&
            (!/[\p{L}]/u.test(v) ||
              v.length > 150 || /\[object\s+Object\]/i.test(v) ||
              /[<>@\r\n]|^https?:|^教授姓名$|测试|^test$|^(?:教授|准教授|助教|讲师|講師|副教授|教员|事務局|研究室|招生办|教务处|事务室|办公室|問い合わせ|連絡先|未确认|未知)$/i.test(
                v,
              ))) ||
          ((j === 0 || j === 1) && (/^https?:|@|^[0-9.]+$/.test(v) || !/[\p{L}]/u.test(v) || v.length > 400)) ||
          (j === 3 && cell(3)?.isMerged && cell(3).master.row !== row.number && !cell(4)?.isMerged);
        if (bad) {
          const k = letters[j];
          problems.push(k);
          if (isEmpty) blanks += k;
          const issue = k + (!v && isEmpty ? "Empty" : isEmpty ? "Placeholder" : "Format");
          issues[issue] = (issues[issue] || 0) + 1;
        }
      }
      if (problems.length) {
        rejected.push([sheet.name, row.number, problems.join(""), blanks]);
        return;
      }
      if (!emailOf(raw)) emailFixed++;
      const major = optional(2),
        title = optional(5),
        keywords =
          optional(6) ||
          numbered
            .map((i) => value(row.getCell(i)))
            .filter((s) => !missing(s) && !web(s))
            .join("、");
      const intro = cell(7) ? reference(cell(7)) : link(href(cell(4)));
      const lab = cell(8) ? reference(cell(8)) : "";
      const extra = labels.map(([i, key, label]) => ({ col: key, label, value: value(row.getCell(i), 10) }));
      row.eachCell((c, i) => {
        if (used.has(i) || labeled.has(i) || !value(c, 10)) return;
        const key = colName(i);
        extra.push({ col: key, label: key + " 列", value: value(c, 10) });
      });
      const data = { school, faculty, major, email, name, title, keywords, reference: intro, lab, extra };
      records.push({ ...data, sheet: sheet.name, row: row.number, hash: digest(data) });
    });
  }
  return {
    records,
    rejected,
    issues,
    layouts,
    sheets: layouts.length,
    bad: layouts.length ? "" : "ABDE",
    foundMail,
    emailFixed,
  };
}
