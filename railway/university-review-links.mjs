import {createRequire} from "node:module";
import {nkey} from "./university-cohort.mjs";
import {publicURL,mapProfile} from "./university-http.mjs";
import {profileAffiliation} from "./university-affiliation.mjs";
import {labFieldCandidate} from "./university-lab-field.mjs";
const {parse}=createRequire(import.meta.url)("next/dist/compiled/node-html-parser");
const clean=v=>String(v||"").normalize("NFKC").replace(/\s+/gu," ").trim();
const bad=/卒業生|修了生|退職|退官|名誉|訃報|歴代|元教授|過去の|旧教員|alumni|former|archive|not found|captcha|access denied/i;
const nameKey=v=>nkey(clean(v).replace(/(?:特任|特命|客員|専任|特定|招聘)?(?:准教授|教授|講師|助教)|先生/g,"").replace(/\s*\([ァ-ヶーA-Za-z .-]+\)$/u,""));
const unique=xs=>[...new Set(xs.filter(Boolean))];
function documentOf(page){
  const doc=parse(page.html);
  for(const node of doc.querySelectorAll("script,style,noscript,nav,footer,template,iframe,[hidden],svg"))node.remove();
  return doc;
}
// Supplemental links may be uniquely bound in the source or on a university profile.
// It supplies department suggestions and never enters the identity score.
export function supplement(p,page){
  if(!p.unique||p.inferred||!p.faculty||!mapProfile(page.url))return null;
  const doc=documentOf(page),name=nkey(p.name);
  if(!doc.querySelectorAll("h1,h2,.researcher-name,.rm-researcher-name,.name").some(n=>nameKey(n.text)===name))return null;
  const lines=(doc.querySelector("main")||doc).structuredText.split(/\n/).map(clean).filter(Boolean);
  const start=lines.findIndex(s=>/^(?:所属|現所属)(?:[:：]|$)/.test(s));
  if(start<0)return null;
  const a=profileAffiliation(lines.slice(start,start+12),{...p,school:p.rawSchool||p.school});
  return a?.school?a:null;
}
export function discover(p,page,evidence){
  const out={direct:[],sections:[],labs:[],maps:[]};
  if(!publicURL(page.url,p.domain)||/\/(?:news|old|archives?|past|alumni|former|events?|20\d\d)(?:[./_-]|$)/i.test(page.url))return out;
  const doc=documentOf(page),title=clean(doc.querySelector("title")?.text);
  if(bad.test(title))return out;
  const profile=p.unique&&!p.inferred&&evidence.some(h=>h.kind==="profile"&&!h.mailConflict);
  // A link must share the exact person's directory row, never a neighboring row.
  if(p.unique&&!p.inferred&&p.faculty){
    for(const row of doc.querySelectorAll("tr,.staff-item,.member-item,.researcher,.person").slice(0,1500)){
      if(row.text.length>550||bad.test(row.text)||row.querySelectorAll(".name,.name-gng").length>1)continue;
      if(!row.querySelectorAll("td,th,.name,.name-gng,.researcher-name,a").some(n=>nameKey(n.text)===nkey(p.name)))continue;
      if(!nkey(row.text).includes(nkey(p.faculty).replace(/^大学院/,"")))continue;
      for(const el of row.querySelectorAll("a[href]")){
        const url=mapProfile(el.getAttribute("href"));
        if(url)out.maps.push(url);
      }
    }
  }
  const links=doc.querySelectorAll("a[href]").slice(0,2400);
  for(const a of links){
    const label=clean(a.text),raw=a.getAttribute("href");
    if(!raw||bad.test(label)||label.length>120)continue;
    if(profile&&/^https:\/\/researchmap\.jp\//i.test(raw)){
      const link=mapProfile(raw);
      if(link)out.maps.push(link);
      continue;
    }
    const u=publicURL(raw,p.domain,page.url);
    if(!u||u===page.url||/\/(?:archives?|news|alumni|old|former|past|event|20\d\d)(?:[./_-]|$)/i.test(u))continue;
    if(nameKey(label)===nkey(p.name))out.direct.push(u);
    if(profile&&/^(?:[^\s]{0,38}研究室(?:サイト|ウェブサイト|ホームページ|HP|URL)?|laboratory(?: website)?|lab website)$/i.test(label)&&!label.includes("一覧"))out.labs.push(u);
    if(/教員(?:紹介|一覧|情報|検索|組織|名簿)|研究者(?:紹介|一覧|情報|総覧|検索)|教職員|メンバー|スタッフ|構成員|研究室一覧|faculty members|researchers|staff list|^members$|^次へ$|^next$/i.test(label)||
       (p.faculty&&nkey(p.faculty).length>=4&&nkey(label).includes(nkey(p.faculty))))out.sections.push(u);
  }
  for(const k of Object.keys(out))out[k]=unique(out[k]);
  for(const k of ["labs","maps"])if(out[k].length>1)out[k]=[];
  return out;
}
export function enrichment(p,hits,extra,flags){
  if(!p.unique||p.inferred||flags.includes("conflict"))return {};
  const anchored=hits.some(h=>!h.mailConflict&&(h.department||h.exactMail));
  const suggestions=hits.filter(h=>h.affiliationCandidate).map(h=>({major:h.affiliationCandidate.major,url:h.url})).concat(anchored?extra.majors:[]);
  const result={};
  if(!p.major&&unique(suggestions.map(x=>x.major)).length===1){
    result.major=suggestions[0].major;result.majorURL=suggestions[0].url;
  }
  if(unique(extra.labs.map(x=>x.url)).length===1){
    const lab=extra.labs[0],candidate=labFieldCandidate({...p,lab:lab.url,verifiedLabLink:true},lab);
    if(candidate){result.field=candidate.field;result.labName=candidate.labName;result.labURL=lab.url}
  }
  return result;
}
