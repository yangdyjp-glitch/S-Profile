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
function value(cell, col) {
  const v = cell.value;
  if (v == null || v.error || v.result?.error) return "";
  const raw = text(
    v.richText
      ? v.richText.map((t) => t.text).join("")
      : (v.text ?? (typeof v === "object" && !(v instanceof Date) ? v.result : v)),
  );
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
export async function parseCatalog(bytes, inspect) {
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
  if (inspect) inspect(wb);
  const records = [],
    rejected = [],
    issues = {};
  let bad = "ABCDEFGHI",
    sheets = 0;
  for (const sheet of wb.worksheets) {
    if (sheet.state === "hidden" || sheet.state === "veryHidden") continue;
    let head;
    for (let i = 1; i <= Math.min(10, sheet.rowCount); i++) {
      const row = sheet.getRow(i);
      const mismatch = columns
        .map((key, j) => ([key, ...aliases[j]].includes(header(value(row.getCell(j + 1)))) ? "" : "ABCDEFGHI"[j]))
        .join("");
      if (mismatch.length < bad.length) bad = mismatch;
      if (!mismatch) {
        head = row;
        break;
      }
    }
    if (!head) continue;
    sheets++;
    const labels = [];
    head.eachCell((c, i) => {
      if (i > 9 && value(c)) labels.push([i, c.address.replace(/\d+$/, ""), value(c)]);
    });
    const labeled = new Set(labels.map(([i]) => i));
    sheet.eachRow((row) => {
      if (row.number <= head.number) return;
      const vals = columns.map((_, i) => value(row.getCell(i + 1), i + 1));
      if (!vals.some(Boolean)) return;
      const [school, faculty, major, rawEmail, name, title, keywords, reference, lab] = vals;
      const email = emailOf(rawEmail);
      const invalid = vals
        .map((v, i) =>
          missing(v) ||
          (i === 3 && !email) ||
          ((i === 7 || i === 8) && !link(v)) ||
          (i === 4 &&
            (v.length > 150 ||
              /[<>@\r\n]|^教授姓名$|测试|^test$|^(?:教授|事務局|研究室|招生办|教务处|事务室|办公室|問い合わせ|連絡先)$/i.test(
                v,
              )))
            ? "ABCDEFGHI"[i]
            : "",
        )
        .join("");
      if (invalid) {
        const blank = vals.map((v, i) => (missing(v) ? "ABCDEFGHI"[i] : "")).join("");
        for (const col of invalid) {
          const v = vals["ABCDEFGHI".indexOf(col)];
          const type = col + (!v ? "Empty" : missing(v) ? "Placeholder" : "Format");
          issues[type] = (issues[type] || 0) + 1;
        }
        rejected.push([sheet.name, row.number, invalid, blank]);
        return;
      }
      const extra = labels.map(([i, col, label]) => ({ col, label, value: value(row.getCell(i), i) }));
      row.eachCell((cell, i) => {
        if (i <= 9 || labeled.has(i) || !value(cell, i)) return;
        const col = cell.address.replace(/\d+$/, "");
        extra.push({ col, label: col + " 列", value: value(cell, i) });
      });
      const data = { school, faculty, major, email, name, title, keywords, reference, lab, extra };
      records.push({ ...data, sheet: sheet.name, row: row.number, hash: digest(data) });
    });
  }
  return { records, rejected, sheets, bad, issues };
}


// Count field categories and hyperlink coverage, never cell data or links.
export function inventoryFormats(){
  const groups=new Map();
  const tokens=/学校|大学|院校|研究室|实验室|研究科|専攻|专攻|专业|学部|学院|联系|邮箱|邮件|教授|教员|名字|日文|读音|姓名|名|性别|职称|年龄|职务|出身|研究|方向|关键字|关键词|领域|内容|公开|论文|信息|个人|主页|简介|介绍|官网|网址|链接|地址|网站|网页|详情|照片|头像|招生|学生|中国人|人数|备注|来源|申请|博士|修士|日语|英语|要求|研究生|英文|中文|班级|履历|所属|职位|1|2|3|4|URL|mail|WEB|HP/gi;
  function inspect(wb,legacy,selected){
    for(const sheet of wb.worksheets){
      if(sheet.state!=="visible")continue;
      let top,score=-1,sig="";
      for(let i=1;i<=Math.min(sheet.rowCount,8);i++){
        const h=sheet.getRow(i), keys=[];
        let n=0;
        for(let j=1;j<=Math.min(h.cellCount,32);j++){
          const v=header(value(h.getCell(j)));
          const words=v.match(tokens);
          if(words&&v.length<32)n++;
          keys.push(v&&v.length<32&&words?words.join("").slice(0,16):v?"?":"-");
        }
        if(n>score){score=n;top=i;sig=keys.join("/").replace(/(\/[-?])+$/,"")}
      }
      if(!top)continue;
      const title=(selected?"selected ":"")+sig;
      if(!groups.has(title))groups.set(title,{sheets:0,rows:0,urls:{},hyper:{},emails:{},texts:{}});
      const g=groups.get(title);
      g.sheets++;
      sheet.eachRow(r=>{
        if(r.number<=top)return;
        let has=false;
        r.eachCell((cell,i)=>{
          const val=value(cell), dest=cell.value?.hyperlink;
          if(!val&&!dest)return;
          has=true;
          if(web(dest))g.hyper[i]=(g.hyper[i]||0)+1;
          if(web(val))g.urls[i]=(g.urls[i]||0)+1;
          else if(/https?:\/\//i.test(val))g.texts[i]=(g.texts[i]||0)+1;
          if(emailOf(val))g.emails[i]=(g.emails[i]||0)+1;
        });
        if(has)g.rows++;
      });
    }
  }
  function dump(){
    const rows=[...groups].sort((a,b)=>b[1].rows-a[1].rows);
    for(let i=0;i<rows.length;i+=4)console.info("catalog-layouts",i,JSON.stringify(rows.slice(i,i+4)));
  }
  return {inspect,dump};
}
