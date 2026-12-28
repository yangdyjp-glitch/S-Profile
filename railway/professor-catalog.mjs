import ExcelJS from "exceljs";
import JSZip from "jszip";
import { digest } from "./professor-ai.mjs";
import { emailOf, web } from "./professor-records.mjs";

export const columns = ["学校","所属研究科","所属专攻","教授联系邮件","教授姓名","教授职称","研究方向关键词","教授介绍链接","研究室官网链接"];
const aliases = [
  ["学校名称","大学名称","大学","大学名","院校名称","申请学校"],["研究科","所属学院"],["专攻","所属专业"],["教授联系邮箱","教授邮箱","教授邮件","教授邮件地址","联系邮件","联系邮箱","教授联络邮箱","教授联络邮件","教授电子邮箱","教授联系方式（邮箱）","教授联系地址"],
  ["教授名","教授名字","教员姓名","导师姓名","教授姓名（日文）","教授姓名(日文)"],["职称","教授职位","教授职务","职位"],["研究方面关键词","研究方向关键字","研究方面关键字","研究方向","研究关键词","研究内容关键词","研究领域关键词","研究方向(关键词)"],["教授介绍网址","教授主页链接","教授介绍","教授个人主页","教授介绍网页","教授个人主页链接","教授个人介绍链接","教授网页链接"],["研究室官网","研究室网址","研究室官网网址","研究室主页","研究室主页链接","研究室链接","研究室网站链接"],
];
const text = value => String(value ?? "").replace(/[\u200B-\u200D\uFEFF]/g,"").trim();
const norm = v => text(v).normalize("NFKC").replace(/\s/g,"");
const header = v => norm(v).replace(/[*＊:：]+$|[（(](?:必填|选填|非必填)[）)]$/g,"")
  .replaceAll("鏈接","链接").replaceAll("學校","学校").replaceAll("聯繫","联系")
  .replaceAll("職稱","职称").replaceAll("關鍵詞","关键词").replaceAll("郵件","邮件").replaceAll("專攻","专攻");
const missing = v => !v || /^(?:[-—–~－/／?？.。×＊*]+|无|暂无|没有|不明|不详|待定|未定|待查|待补充|なし|無し|无链接|无邮箱|N\/A|NULL|#N\/A|#REF!)$/i.test(norm(v));
function value(cell, col) {
  const v = cell.value;
  if (v == null || v.error || v.result?.error) return "";
  const raw = text(v.richText ? v.richText.map(t=>t.text).join("") : v.text ?? (typeof v === "object" && !(v instanceof Date) ? v.result : v));
  const url = text(v.hyperlink || /^\s*=?HYPERLINK\(\s*"([^"]+)"/i.exec(v.formula || "")?.[1]);
  if (col === 4 && !emailOf(raw) && /^mailto:/i.test(url)) return url.slice(7).split("?")[0];
  if ((col === 8 || col === 9) && !web(raw) && web(url)) return url;
  if (raw && (col===4 || col===8 || col===9)) return raw.replace(/＠/g,"@").replace(/：\/\//g,"://");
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
  const records = [], rejected = [], layouts = [], headers = [], issues = {};
  let signature="", bad = "ABCDEFGHI", sheets = 0;
  for (const sheet of wb.worksheets) {
    if (sheet.state === "hidden" || sheet.state === "veryHidden") continue;
    let head;
    for (let i=1; i<=Math.min(10,sheet.rowCount); i++) {
      const row = sheet.getRow(i);
      const mismatch = columns.map((key,j) => [key,...aliases[j]].includes(header(value(row.getCell(j+1)))) ? "" : "ABCDEFGHI"[j]).join("");
      if (mismatch.length < bad.length) {
        bad=mismatch;
        signature=Array.from({length:12},(_,i)=>{
          const key=header(value(row.getCell(i+1)));
          if (!key) return "-";
          return /^(?:[学校名大学院所研究科属专攻业门类教授师导系姓日文称职务位方领域向关键字词内容主页网络介绍链接网地址联系电邮邮件箱备注是否中国人本科生数用申请路径语言要求招生简历个式编码号序办法查找来源级别室有无情报职制考事项可及方式全辅详细个人信站公式、()\/EemaMilAILURLurl]+)$/.test(key) && key.length<20 ?key:"?";
        }).join("|");
      }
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
        const blank = vals.map((v,i)=>missing(v)?"ABCDEFGHI"[i]:"").join("");
        for(const col of invalid) {
          const v=vals["ABCDEFGHI".indexOf(col)];
          const type = col+(!v?"Empty":missing(v)?"Placeholder":"Format");
          issues[type]=(issues[type]||0)+1;
        }
        rejected.push([sheet.name,row.number,invalid,blank]);
        return;
      }
      const extra = labels.map(([i,col,label])=>({col,label,value:value(row.getCell(i),i)}));
      const data = { school,faculty,major,email,name,title,keywords,reference,lab,extra };
      records.push({...data, sheet:sheet.name, row:row.number, hash:digest(data)});
    });
  }
  return {records,rejected,sheets,headers,layouts,bad,issues,signature};
}

import {driveSession,listCatalogBooks,readCatalogBook} from "./professor-drive.mjs";
import {driveCredential} from "./professor-credential.mjs";
// Anonymous template preflight. Emit repeated header patterns, never file names, contacts or rows.
export async function auditCatalog(store,env,roots) {
  const h=await driveSession(driveCredential(store,env).account,fetch,true);
  const files=await listCatalogBooks(roots,h);
  let next=0,n=0,accepted=0,failed=0;
  const layouts=new Map(),issues={};
  async function worker(){
    while(next<files.length){
      const f=files[next++];
      try{
        const b=await parseCatalog(await readCatalogBook(f,h));
        if(!b.sheets)layouts.set(b.signature,(layouts.get(b.signature)||0)+1);
        for(const [k,v] of Object.entries(b.issues))issues[k]=(issues[k]||0)+v;
        accepted+=b.records.length;
      }catch{failed++}
      if(++n%120===0 || n===files.length)
        console.info("professor-catalog","formats",JSON.stringify({n,failed,accepted,issues,layouts:[...layouts].filter(([s,n])=>n>1&&s.includes("研究科")).sort((a,b)=>b[1]-a[1]).slice(0,10)}));
    }
  }
  await Promise.all(Array.from({length:5},worker));
}
