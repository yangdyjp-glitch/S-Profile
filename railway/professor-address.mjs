import { personal } from "./professor-email-type.mjs";
import { compact } from "./professor-ai.mjs";
import { emailOf,shared } from "./professor-records.mjs";
import { schoolLabel } from "../lib/profile/universities.mjs";
import { Converter } from "opencc-js";
import { displayName } from "./professor-display-name.mjs";
import { official } from "./professor-publication.mjs";
import { directory } from "./professor-store.mjs";

// Compare spelling only within an institution. Never change stored names or
// infer an English transliteration, and never join on the folded name alone.
let convert;
const glyphs = new Map();
function spelling(name) {
  const raw = compact(displayName(name).value || name);
  if (!/^[\p{Script=Han}々]{2,16}$/u.test(raw)) return compact(name);
  return Array.from(raw, ch => {
    if (!glyphs.has(ch)) {
      const value = ch === "髙" ? "高" : ch === "﨑" ? "崎" : ch === "邉" ? "边" : ch;
      glyphs.set(ch, (convert ??= Converter({from:"jp",to:"cn"}))(value));
    }
    return glyphs.get(ch);
  }).join("");
}

export const address = raw => emailOf(String(raw || "").normalize("NFKC").replace(/[\u200b\ufeff]/g,"").trim()).toLowerCase();
export const groupBox = mail => shared(mail) || /(?:^|[-_.])(?:office|jimu|kyomu|admissions?|contact|group|info|admin|lab|staff|secretary|koho|web|desk|center|nyushi|support|inquir\w*|master|team|help|gakumu|gakusei|soumu|kenkyu|ml)(?:[-_.+]|$)|(?:lab|office|jimu|kyomu|gakumu|secretary)$/.test(mail.split("@")[0]);
export const institution = p => compact(schoolLabel(p.school,p.email));
export const cleanName = name => String(name||"").normalize("NFKC")
  .replace(/[\u200b\ufeff]/gu,"")
  .replace(/^(?:(?:assoc(?:iate)?\.?\s+)?prof(?:essor)?\.?|dr\.?)\s+/iu,"")
  .replace(/^(?:特任|特命|名誉|客員|客座|専任|特別)?(?:副教授|准教授|準教授|教授|助教|讲师|講師)\s*/u,"")
  .replace(/[\s,]*(?:先生|老师|老師|博士)$/u,"")
  .replace(/\s*\(?(?:特任|特命|名誉|客員|客座|専任|特別)?(?:副教授|准教授|準教授|教授|助教|讲师|講師)\)?$/u,"").trim();
export function personKey(name){
  const value=cleanName(name);
  if(!value || /事務|事务|教務|教务|教室|研究室|各位|担当|办公室|不明|未定|未知|未確認|待核|^[-?x]+$|@/iu.test(value))return "";
  const key=spelling(value).replace(/[\u3041-\u3096]/gu,c=>String.fromCodePoint(c.codePointAt(0)+96)).replace(/[·・]/gu,"");
  return key.length>=2 && /^[\p{Script=Han}々\p{Script=Katakana}ー\p{Script=Latin}\p{M}.'’-]+$/u.test(key)?key:"";
}
const count=(rows,fn)=>new Set(rows.map(fn)).size;
const script=n=>/^[\p{Script=Han}々]+$/u.test(n)?"han":/^[\p{Script=Katakana}ー]+$/u.test(n)?"kana":/^[\p{Script=Latin}\p{M}.'’-]+$/u.test(n)?"latin":"mixed";
export function classify(rows){
  const profiles=rows.map(x=>x.profile), mail=address(profiles[0].email);
  if(!mail || profiles.some(p=>address(p.email)!==mail))return "multiAddress";
  if(groupBox(mail))return "shared";
  if(profiles.some(p=>!institution(p)||/^(?:x+|未知|不明|待核实|[-?]+)$/i.test(institution(p)))||count(profiles,institution)>1)return "school";
  if(rows.some(({sources})=>sources.some(s=>!s.removed && s.email && address(s.email)!==mail)))return "multiAddress";
  const keys=profiles.map(p=>personKey(p.name));
  if(keys.includes(""))return "unknown";
  if(new Set(keys).size===1)return "same";
  const kinds=new Set(keys.map(script));
  if(kinds.size>1){
    // A written name with its explicit reading is evidence for both spellings.
    const written=new Set(keys.filter(n=>script(n)==="han"));
    const readings=new Set(profiles.filter(p=>written.has(personKey(p.name))).flatMap(p=>Array.from(cleanName(p.name).matchAll(/\(([^()]+)\)/gu),m=>personKey(m[1]))).filter(Boolean));
    if(written.size===1 && keys.every(n=>written.has(n)||readings.has(n)))return "reading";
    return "crossScript";
  }
  if(kinds.has("latin") && count(profiles,p=>cleanName(p.name).toLowerCase().split(/[\s,]+/).sort().join(" "))===1)return "order";
  return "different";
}
export function inspect(state,store){
  const groups=new Map(),stats={active:0,formal:0,invalid:0,groups:0,extra:0,formalGroups:0,both:0,manual:0,events:0,reasons:{}};
  for(const row of directory(state,store)){
    const p=row.profile,mail=address(p.email);
    stats.active++;
    if(official(state.people.get(p.id)))stats.formal++;
    if(!mail){stats.invalid++;continue}
    if(!groups.has(mail))groups.set(mail,[]);
    groups.get(mail).push(row);
  }
  const duplicates=[];
  for(const rows of groups.values()){
    if(rows.length<2)continue;
    const people=rows.map(r=>state.people.get(r.profile.id));
    const formal=people.filter(official).length;
    const reason=state.rules&&!personal(rows[0].profile.email,state.rules)?"shared":classify(rows);
    duplicates.push({rows,reason});
    stats.groups++;
    stats.extra+=rows.length-1;
    if(formal>1)stats.formalGroups++;
    if(formal&&formal<rows.length)stats.both++;
    if(people.some(p=>p.manual||p.edits||p.verified))stats.manual++;
    if(people.some(p=>p.mailEvents?.length))stats.events++;
    const t=stats.reasons[reason]??={groups:0,extra:0,multipleFormal:0};
    t.groups++;t.extra+=rows.length-1;
    if(formal>1)t.multipleFormal++;
  }
  return {stats,duplicates};
}
