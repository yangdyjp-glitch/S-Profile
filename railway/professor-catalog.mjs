import ExcelJS from "exceljs";
import JSZip from "jszip";
import { compact, digest } from "./professor-ai.mjs";
import { emailOf, web } from "./professor-records.mjs";
import { driveSession, listCatalogBooks, readCatalogBook } from "./professor-drive.mjs";
import { driveCredential } from "./professor-credential.mjs";

export const columns = ["学校","所属研究科","所属专攻","教授联系邮件","教授姓名","教授职称","研究方面关键词","教授介绍链接","研究室官网链接"];
const aliases = [
  ["学校名称","大学名称"],["研究科","所属学院"],["专攻","所属专业"],["教授联系邮箱","教授邮箱","教授邮件","教授邮件地址"],
  ["教授名"],["职称","教授职位"],["研究方向关键词","研究方向关键字","研究方面关键字","研究方向"],["教授介绍网址","教授主页链接"],["研究室官网","研究室网址"],
];
const text = value => String(value ?? "").replace(/[\u200B-\u200D\uFEFF]/g,"").trim();
const norm = v => text(v).normalize("NFKC").replace(/\s/g,"");
const missing = v => !v || /^(?:[-—–~－/／?？.。×＊*]+|无|暂无|没有|不明|不详|待定|未定|待查|待补充|なし|無し|无链接|无邮箱|N\/A|NULL|#N\/A|#REF!)$/i.test(norm(v));
function value(cell, col) {
  const v = cell.value;
  if (v == null || v.error || v.result?.error) return "";
  const raw = text(v.richText ? v.richText.map(t=>t.text).join("") : v.text ?? (typeof v === "object" && !(v instanceof Date) ? v.result : v));
  const url = text(v.hyperlink);
  if (col === 4 && !emailOf(raw) && /^mailto:/i.test(url)) return url.slice(7).split("?")[0];
  if ((col === 8 || col === 9) && !web(raw) && web(url)) return url;
  return raw;
}
export function link(v) {
  const url = text(v);
  return web(url) && !/[\s<>]/.test(url) ? url : "";
}
export async function parseCatalog(bytes) {
  if (!bytes?.length || bytes.length >= 16777216) throw Error("size");
  const zip = await JSZip.loadAsync(bytes);
  const entries = Object.values(zip.files);
  if (entries.length >= 2500 || entries.reduce((n,e)=>n+(e._data?.uncompressedSize||0),0) >= 80*1024*1024) throw Error("size");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(bytes, {ignoreNodes:["drawing","picture","conditionalFormatting","dataValidations","extLst"]});
  const records = [], rejected = [], layouts = [], headers = [];
  let bad = "ABCDEFGHI", sheets = 0;
  for (const sheet of wb.worksheets) {
    if (sheet.state === "hidden" || sheet.state === "veryHidden") continue;
    let head;
    for (let i=1; i<=Math.min(10,sheet.rowCount); i++) {
      const row = sheet.getRow(i);
      const mismatch = columns.map((key,j) => [key,...aliases[j]].includes(norm(value(row.getCell(j+1)))) ? "" : "ABCDEFGHI"[j]).join("");
      if (mismatch.length < bad.length) bad = mismatch;
      if (!mismatch) {head = row;break}
    }
    if (!head) continue;
    sheets++;
    const labels = [];
    head.eachCell((c,i) => {
      if (i>9 && value(c)) labels.push([i, c.address.replace(/\d+$/,""), value(c)]);
    });
    headers.push(labels.map(([,col,key])=>[col,key]));
    layouts.push(head.number);
    sheet.eachRow(row => {
      if (row.number <= head.number) return;
      const vals = columns.map((_,i)=>value(row.getCell(i+1),i+1));
      if (!vals.some(Boolean)) return;
      const [school,faculty,major,rawEmail,name,title,keywords,reference,lab] = vals;
      const email = emailOf(rawEmail);
      const invalid = vals.map((v,i)=>missing(v) || (i===3 && !email) || ((i===7||i===8) && !link(v)) ||
        (i===4 && (v.length>150 || /[<>@\r\n]|^教授姓名$|测试|^test$/i.test(v))) ? "ABCDEFGHI"[i] : "").join("");
      if (invalid) {
        rejected.push({sheet:sheet.name,row:row.number,invalid,blank:vals.filter(missing).length>0});
        return;
      }
      const extra = labels.map(([i,col,label])=>({col,label,value:value(row.getCell(i),i)}));
      const data = { school,faculty,major,email,name,title,keywords,reference,lab,extra };
      records.push({...data, sheet:sheet.name, row:row.number, hash:digest(data)});
    });
  }
  return {records,rejected,sheets,headers,layouts,bad};
}

// Aggregate only. Workbook names, cell data and Drive IDs stay out of the logs.
export async function auditCatalog(store,env,roots) {
  const headers = await driveSession(driveCredential(store,env).account,fetch,true);
  const books = await listCatalogBooks(roots,headers);
  const stats = {files:books.length,read:0,sheets:0,rows:0,accepted:0,incomplete:0,invalid:0,errors:{},layouts:{},missing:{},optional:{}};
  const count = (obj,key) => {obj[key]=(obj[key]||0)+1};
  const unique = new Set();
  let next = 0;
  const log = () => console.info("professor-catalog", "audit", JSON.stringify({...stats,unique:unique.size}));
  log();
  async function work() {
    while(next<books.length) {
      const f = books[next++];
      try {
        const p = await parseCatalog(await readCatalogBook(f,headers));
        if (!p.sheets) count(stats.errors,"header-"+p.bad);
        stats.sheets+=p.sheets;
        for(const n of p.layouts) count(stats.layouts,n);
        for(const labels of p.headers) for(const [col,key] of labels)
          count(stats.optional,col+"-"+(/^(?:本科|申请|教授|学校|研究|联系|备注|专攻|出愿|考试|语言|修士|日语|英语|募集|入学|托福|托业|是否|招生|官网|学费)[\u4e00-\u9fff（）()、/]{0,24}$/.test(norm(key)) ? norm(key) : "other"));
        stats.accepted+=p.records.length;
        for(const s of p.records) unique.add(JSON.stringify([compact(s.school),compact(s.name),compact(s.email)]));
        for(const r of p.rejected) {
          stats[r.blank?"incomplete":"invalid"]++;
          for(const c of r.invalid)count(stats.missing,c);
        }
        stats.rows+=p.records.length+p.rejected.length;
      }catch(e){ count(stats.errors,/^Google Drive 请求未成功 \d{3}$/.test(e.message)?e.message:e.message==="size"?"size":"read") }
      if (++stats.read%75===0) log();
    }
  }
  await Promise.all(Array.from({length:4},work));
  log();
}
