// Review suggestions for a verified profile's own laboratory link. No requests or writes.
import {createRequire} from "node:module";
import {webDomain} from "./university-cohort.mjs";
import {publicURL} from "./university-http.mjs";
const {parse}=createRequire(import.meta.url)("next/dist/compiled/node-html-parser");
const clean=s=>String(s||"").normalize("NFKC").replace(/\s+/gu," ").trim();
const fields=new Map([
  ["言語学","语言学"],["社会言語学","语言学"],["応用言語学","语言学"],["理論言語学","语言学"],
  ["心理学","心理学"],["社会学","社会学"],["教育学","教育学"],["経済学","经济学"],
  ["哲学","哲学"],["歴史学","历史学"],["政治学","政治学"],["法学","法学"],
  ["数学","数学"],["物理学","物理学"],["化学","化学"],["生物学","生物学"],
  ["機械工学","机械工程"],["材料工学","材料工程"],["情報科学","信息科学"]
]);
export function labFieldCandidate(profile,page){
  if(!profile?.verifiedLabLink||!profile.domain||profile.ambiguous||profile.conflict||
     clean(profile.field)||clean(profile.keywords)||!page?.html)return null;
  const url=publicURL(page.url,profile.domain);
  if(!url||webDomain(url)!==profile.domain||url!==publicURL(profile.lab,profile.domain))return null;
  if(/\/(?:old|past|archive[s]?|alumni|former)(?:[./_-]|$)/i.test(new URL(url).pathname))return null;
  const doc=parse(page.html);
  for(const el of doc.querySelectorAll("script,style,noscript,template,nav,footer,aside,[hidden]"))el.remove();
  const headings=doc.querySelectorAll("title,h1,h2,h3,center > b,center > font,b,strong").slice(0,24)
    .filter(e=>!e.closest("a")).map(e=>clean(e.text));
  if(headings.some(t=>/研究室一覧|旧研究室|過去の|歴代|閉鎖|卒業生|archive|alumni|former|not found|access denied/i.test(t)))return null;
  const names=new Set();
  for(const h of headings){
    for(const part of h.split(/[|/:]/)){
      const s=part.replace(/\s/gu,"");
      if(/^[\p{L}ー・]{1,40}研究室$/u.test(s))names.add(s);
    }
  }
  if(names.size!==1)return null;
  const [labName]=names;
  if(profile.labName&&clean(profile.labName).replace(/\s/g,"")!==labName)return null;
  const field=fields.get(labName.slice(0,-3));
  if(!field)return null;
  return {field,labName,url,basis:"lab-heading",reviewOnly:true};
}
