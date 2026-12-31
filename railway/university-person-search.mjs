// Pure parser and cohort selection. No network, scheduling or database access.
// Input is the live pending index from prepare() and the sealed prior review.
import {createRequire} from "node:module";
import {nkey,campus,webDomain} from "./university-cohort.mjs";
import {publicURL} from "./university-http.mjs";
import {nameOf} from "./university-pending-scan.mjs";
import {classify} from "./university-pilot.mjs";
import {currentAffiliation,profileAffiliation} from "./university-affiliation.mjs";
const {parse}=createRequire(import.meta.url)("next/dist/compiled/node-html-parser");
const clean=s=>String(s||"").normalize("NFKC").replace(/\s+/gu," ").trim();
const dep=s=>nkey(s).replace(/^大学院/,"");
const unique=a=>[...new Set(a.filter(Boolean))];
const historical=/退職|退官|元教授|名誉|歴代|修了生|卒業生|訃報|旧教員|元教員|前任|former|alumni|retired|emeritus|obituary|past members|20(?:0\d|1\d|2[0-5])年度/i;
const blocked=/\/(?:news|event[s]?|old|archives?|20(?:0\d|1\d|2[0-5])|alumni|former|past|recruit|apply|contact|inquiry)(?:[./_-]|$)/i;
export const valid=(u,d,base)=>{
  const link=publicURL(u,d,base);
  return link&&!blocked.test(link)?link:"";
};
const lane=p=>p.grade==="B"?"B":p.scope==="matched"?"name":
  p.scope==="linked"?"link":p.scope==="indexOnly"?"school":"manual";
export function planPilot(index,prior,quotas={B:30,name:20,link:15,school:35}){
  const {report:f,rows}=prior;
  if(!f.final||!f.queueDrained||f.started!==1798664980843||f.at!==1798667562091||
    rows.length!==f.detailRows||rows.length!==f.sample||new Set(rows.map(r=>r.id)).size!==rows.length)throw Error("baseline");
  const pools=new Map(Object.keys(quotas).map(k=>[k,new Map()]));
  const manual=new Map(),skip=(id,k)=>manual.set(id,k);
  const known=new Set();
  for(const r of rows){
    const p=index.get(r.id);
    if(!p)continue; // Already published, merged or removed.
    known.add(r.id);
    if(["S","A"].includes(r.grade)){skip(r.id,"priorApproval");continue}
    if(p.name!==r.name||p.rawSchool!==r.school||p.faculty!==r.faculty||p.mail!==r.mail){skip(r.id,"changed");continue}
    if(!p.domain||p.inferred){skip(r.id,"schoolBinding");continue}
    if(r.flags.includes("conflict")){skip(r.id,"conflict");continue}
    if(!p.unique||!p.mailUnique||!p.campusMail){skip(r.id,"ambiguousIdentity");continue}
    const key=lane(r),pool=pools.get(key);
    if(!pool){skip(r.id,r.scope);continue}
    if(!pool.has(p.domain))pool.set(p.domain,[]);
    const seed=unique([r.bestURL,p.home,p.lab,...p.urls].map(u=>valid(u,p.domain)));
    pool.get(p.domain).push({id:p.id,domain:p.domain,key,grade:r.grade,seed});
  }
  for(const id of index.keys())if(!known.has(id))skip(id,"outsideBaseline");
  const selected=[],shortage={};
  for(const [key,pool] of pools){
    let left=quotas[key];
    while(left>0){
      const before=left;
      for(const group of pool.values())if(left&&group.length){selected.push(group.shift());left--}
      if(before===left)break;
    }
    shortage[key]=left;
  }
  return {selected,manual,shortage,notSelected:index.size-selected.length-manual.size};
}

function emails(node){
  const parts=[node.structuredText];
  for(const el of node.querySelectorAll("a[href]")){
    const href=el.getAttribute("href")||"";
    if(!/^mailto:/i.test(href))continue;
    try{parts.push(decodeURIComponent(href.slice(7).split("?")[0]))}catch{}
  }
  const text=clean(parts.join(" ")).toLowerCase()
    .replace(/\s*(?:@|\[at\]|\(at\)|【at】|〔at〕|〈at〉|\[アットマーク\]|\(アットマーク\))\s*/gi,"@")
    .replace(/\s*(?:\[dot\]|\(dot\)|【dot】|〔dot〕)\s*/gi,".");
  return unique(text.match(/[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}/g)||[]);
}
function addKey(map,key,p){
  if(!key)return;
  if(!map.has(key))map.set(key,new Set());
  map.get(key).add(p);
}
// Separate observation cohort. Do not alter eligibility for scoring or email lookup.
export function observeB(index,prior,plan){
  const buckets=new Map();
  for(const r of prior.rows){
    const p=index.get(r.id);
    if(r.grade!=="B"||!p||!p.domain||p.inferred||plan.manual.get(r.id)!=="ambiguousIdentity"||
      r.flags.includes("conflict")||!p.name||p.name!==r.name||p.rawSchool!==r.school||p.mail!==r.mail||p.faculty!==r.faculty)continue;
    const seed=unique([r.bestURL,p.home,p.lab,...p.urls].map(u=>valid(u,p.domain)));
    if(!seed.length)continue;
    if(!buckets.has(p.domain))buckets.set(p.domain,[]);
    buckets.get(p.domain).push({id:p.id,domain:p.domain,key:"B",grade:"B",seed,observe:true});
  }
  const out=[];
  while(out.length<plan.shortage.B){
    const n=out.length;
    for(const pool of buckets.values())if(pool.length&&out.length<plan.shortage.B)out.push(pool.shift());
    if(out.length===n)break;
  }
  return out;
}
export function buildCampus(domain,people){
  const names=new Map(),mails=new Map(),faculties=new Map();
  for(const p of people){
    if(p.observe&&domain&&p.domain===domain&&!p.inferred){addKey(names,nameOf(p.name),p);continue}
    if(!domain||p.domain!==domain||p.inferred||!p.unique||!p.mailUnique||!p.campusMail||campus(p.mail)!==domain)continue;
    addKey(names,nameOf(p.name),p);
    addKey(mails,p.mail,p);
    if(dep(p.faculty).length>=4)addKey(faculties,dep(p.faculty),p);
  }
  return {domain,names,mails,faculties};
}
const rows="tr,li,.person,.faculty-item,.staff-item,.member-item,.researcher,.teacher-card,.profile-card,[itemtype$='/Person']";
const labels="th,td,h1,h2,h3,h4,.name,.name-gng,.profile-name,.researcher-name,[itemprop=name],a,dt,strong";
const profileLink=/^(?:詳しく見る|詳細|詳細を見る|個人ページ|研究者情報|教員紹介|プロフィール|ホームページ|研究室(?:HP|サイト)?|profile|details?|laboratory|lab website)$/i;
const historySection=/^(?:経歴|学歴|受賞|論文|過去の所属|職歴|education|publications|career)/i;

export function inspectCampus(site,page){
  const {domain,names,mails,faculties}=site;
  const result={hits:[],routes:[],warnings:[]};
  const {url,html,checkedAt}=page;
  if(!valid(url,domain)||webDomain(url)!==domain||!html||!Number.isSafeInteger(checkedAt))return result;
  const root=parse(html);
  for(const n of root.querySelectorAll("script,style,nav,footer,noscript,svg,template,iframe,[hidden],aside"))n.remove();
  const title=clean(root.querySelector("title")?.text);
  if(historical.test(title)||/access denied|captcha|not found|forbidden|認証が必要|just a moment/i.test(title))return {...result,excluded:true};
  const body=root.querySelector("main")||root;
  const seen=new Set();
  function route(el,type,p){
    const dest=valid(el.getAttribute("href"),domain,url);
    const key=JSON.stringify([dest,type,p?.id]);
    if(!dest||dest===url||seen.has(key))return;
    seen.add(key);
    result.routes.push({url:dest,from:url,type,id:p?.id,lab:!!p&&/研究室|laboratory|lab website/i.test(clean(el.text))});
    return dest;
  }
  for(const a of body.querySelectorAll("a[href]").slice(0,2500)){
    const label=clean(a.text);
    if(!label||label.length>100||historical.test(label))continue;
    const candidates=names.get(nameOf(label));
    if(candidates?.size===1)route(a,"name",[...candidates][0]);
    else if(faculties.has(dep(label))||[...faculties.keys()].some(k=>dep(label).startsWith(k)&&/教員|研究者|研究室/.test(label)))route(a,"department");
    else if(/教員|研究者|研究室|faculty|researchers/i.test(title)&&/^(?:\d{1,3}|次へ|次の\d+件|next|[›»])$/i.test(label))route(a,"page");
    else if(/教員(?:一覧|紹介|検索)|研究者(?:情報|総覧|検索)|研究室一覧|faculty members|^members$|^staff$|^次へ|^next\b/i.test(label))route(a,"directory");
  }
  const blocks=body.querySelectorAll(rows).slice(0,2000);
  const subjectNodes=n=>n.querySelectorAll(labels).filter(e=>clean(e.text).length<=90&&names.has(nameOf(e.text)));
  function inspect(node,kind){
    const lines=node.structuredText.split(/\n/).map(clean).filter(Boolean);
    if(!lines.length||lines.join("").length>(kind==="profile"?2200:650)||lines.some(v=>historical.test(v)||historySection.test(v)))return;
    if(node.querySelectorAll(".name,.name-gng,.profile-name,.researcher-name,[itemprop=name]").length>1)return;
    const subjects=unique(subjectNodes(node).flatMap(e=>[...names.get(nameOf(e.text))]));
    const addresses=emails(node);
    const owners=unique(addresses.flatMap(a=>[...(mails.get(a)||[])]));
    if(subjects.length>1||addresses.length>1){
      for(const p of unique([...subjects,...owners]))result.warnings.push({id:p.id,url,reason:"mixedBlock"});
      return;
    }
    const p=subjects[0]||owners[0];
    if(!p)return;
    if(addresses.length&&addresses[0]!==p.mail){
      result.warnings.push({id:p.id,url,reason:"conflict"});
      return;
    }
    const targets=[];
    for(const a of node.querySelectorAll("a[href]")){
      const s=clean(a.text);
      if(nameOf(s)===nameOf(p.name)||profileLink.test(s)){
        const link=valid(a.getAttribute("href"),domain,url);
        if(link&&link!==url)targets.push(link);
        route(a,subjects.length?"personal":"emailLead",p);
      }
    }
    if(!subjects.length)return; // Email alone is a discovery hint only.
    const exactMail=addresses[0]===p.mail;
    const department=dep(p.faculty).length>=4&&nkey(lines.join(" ")).includes(dep(p.faculty));
    const h={kind,url,at:checkedAt,department,exactMail,mailConflict:false,
      ref:kind==="directory"&&unique(targets).length===1?targets[0]:""};
    const expected={school:p.rawSchool,faculty:p.faculty};
    if(!p.major&&department&&exactMail){
      const choices=unique([profileAffiliation(lines,expected),...lines.map(s=>currentAffiliation(s,expected))].map(x=>x?.major));
      if(choices.length===1)h.major=choices[0];
    }
    result.hits.push({id:p.id,hit:h});
  }
  for(const node of blocks){
    if(node.querySelector(rows))continue;
    inspect(node,"directory");
  }
  // A profile is eligible only with a single explicit identity. Never join neighboring cards.
  if(!/一覧|名簿|構成員|メンバー|staff list|members|faculty directory/i.test(title)){
    const heads=body.querySelectorAll("h1,h2,.profile-name,.researcher-name,.name-gng,[itemprop=name]").filter(h=>names.has(nameOf(h.text)));
    if(heads.length===1&&names.has(nameOf(heads[0].text))&&!body.querySelector(".person,.faculty-item,.staff-item,.member-item,.teacher-card,.profile-card")){
      const card=heads[0].closest("article,.profile,.researcher-profile")||body;
      // Extract a bounded identity block for long CVs. No mail is imported from the rest of the page.
      if(card.querySelectorAll("h1").length<=1&&!card.querySelector("table tr a[href^='mailto:'],li a[href^='mailto:']")){
        const lines=card.structuredText.split(/\n/).map(clean).filter(Boolean);
        const pos=lines.findIndex(s=>nameOf(s)===nameOf(heads[0].text));
        if(pos>=0){
          const section=lines.slice(pos,pos+24);
          const end=section.findIndex((s,i)=>i>0&&(historySection.test(s)||/^(?:業績|略歴|発表|関連教員|メンバー|スタッフ|教員一覧|共同研究者|research history|members|staff|related researchers)/i.test(s)));
          const slice=section.slice(0,end<0?undefined:end);
          if(lines.length===slice.length&&card.querySelectorAll("h1,h2,h3").length<=1)inspect(card,"profile");
          else if(!card.querySelector("ul li .name,tr .name,.person,.member")&&card.querySelectorAll("tr").length<24){
            const escaped=s=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
            const head="<h1>"+escaped(slice[0])+"</h1>";
            inspect(parse(head+slice.slice(1).map(s=>"<div>"+escaped(s)+"</div>").join("")),"profile");
          }
        }
      }
    }
  }
  return result;
}
export function decideCandidate(p,results){
  if(p.observe)return {status:"manual",warnings:["observation"]};
  const hits=results.flatMap(x=>x.hits).filter(x=>x.id===p.id).map(x=>x.hit);
  const warnings=unique(results.flatMap(x=>x.warnings).filter(x=>x.id===p.id).map(x=>x.reason));
  if(!p.unique||!p.mailUnique||p.inferred||!p.campusMail||!p.domain||campus(p.mail)!==p.domain||warnings.length)
    return {status:"manual",warnings};
  if(!hits.length)return {status:"unmatched"};
  const details={points:[0,0,0,0,0,0]};
  const r=classify(p,hits,details);
  const majors=unique(hits.map(h=>h.major));
  return {status:"candidate",...r,...details,major:majors.length===1?majors[0]:undefined};
}

// Replay a supplied set of pages by URL. Reads only the in-memory map.
// Never infer coverage from the fact that a university homepage was visited.
export function replayCampus({domain,people,entries,pages,limit=100}){
  if(!(pages instanceof Map)||!Number.isSafeInteger(limit)||limit<1)throw Error("replay");
  const site=buildCampus(domain,people);
  const queue=new Map(),seen=new Set(),results=[],unavailable=new Set();
  const priority={personal:0,emailLead:0,name:0,seed:1,department:2,page:3,directory:4};
  function stage(raw,type,depth){
    const url=valid(raw,domain);
    if(!url||seen.has(url)||depth>5)return;
    if(!queue.has(url)||priority[type]<priority[queue.get(url).type])queue.set(url,{url,type,depth});
  }
  for(const u of entries)stage(u,"seed",0);
  while(queue.size&&seen.size<limit){
    const next=[...queue.values()].reduce((a,b)=>priority[a.type]<=priority[b.type]?a:b);
    queue.delete(next.url);seen.add(next.url);
    const page=pages.get(next.url);
    if(page?.url!==next.url||!page?.html){unavailable.add(next.url);continue}
    const report=inspectCampus(site,page);
    results.push(report);
    for(const link of report.routes)stage(link.url,link.type,next.depth+1);
  }
  const decisions=new Map(people.map(p=>[p.id,decideCandidate(p,results)]));
  return {read:results.length,unavailable:unavailable.size,queued:queue.size,decisions};
}
