// Read-only pilot. No database handle, production credentials or message body in this module.
import {createRequire} from "node:module";
import {profileAffiliation} from "./university-affiliation.mjs";
import {createHash} from "node:crypto";
import {nkey,webDomain,campus} from "./university-cohort.mjs";
import {publicURL} from "./university-http.mjs";
const {parse}=createRequire(import.meta.url)("next/dist/compiled/node-html-parser");

export const quotas=Object.freeze({candidate:26,profile:20,mail:20,sameName:17,difficult:17});
export const duration=30*60*1000;
export const review500=Object.freeze({candidate:130,profile:100,mail:100,sameName:85,difficult:85});
export const reviewDuration=2*60*60*1000;
const hash=id=>createHash("sha256").update("faculty-pilot-v3-100-v1:"+id).digest("hex");
export function group(p) {
  if(!p.unique||p.reason==="sameName")return "sameName";
  if(p.reason==="insufficient")return "candidate";
  if(["changed","conflict","noAnchor","restricted","unreachable"].includes(p.reason)||
     !p.mail||!p.domain||p.inferred||campus(p.mail)!==p.domain)return "difficult";
  return p.home?"profile":"mail";
}
// Assign each ID exactly once, then sample across schools. Never replenish from a sixth pool.
export function sample(rows,plan=quotas){
  if(plan!==quotas&&plan!==review500)throw Error("scope");
  const pools=new Map(Object.keys(plan).map(k=>[k,[]])),seen=new Set();
  for(const p of rows){
    if(!p.id||seen.has(p.id)||p.verified||p.manual||p.merged||p.reason==="changed")continue;
    seen.add(p.id);
    const stratum=group(p);
    pools.get(stratum).push({...p,stratum,rank:hash(p.id)});
  }
  const batches=[];

  for(const [k,pool] of pools){
    const counts=new Map();
    pool.sort((a,b)=>a.rank.localeCompare(b.rank));
    for(const p of pool){
      const key=p.school||p.domain;
      p.schoolOrder=counts.get(key)||0;
      counts.set(key,p.schoolOrder+1);
    }
    pool.sort((a,b)=>a.schoolOrder-b.schoolOrder||a.rank.localeCompare(b.rank));
    if(plan===review500){
      pool.splice(0,quotas[k]);
    }
    if(plan!==review500&&pool.length<plan[k])throw Error("insufficient-"+k);
    batches.push(pool.slice(0,plan[k]));
  }
  if(plan===review500){
    // Fill any shortage from the same five disjoint, prior-pilot-excluded pools.
    let missing=500-batches.reduce((n,b)=>n+b.length,0);
    const groups=[...pools.values()];
    while(missing){
      const before=missing;
      for(let i=0;i<groups.length&&missing;i++){
        if(batches[i].length>=groups[i].length)continue;
        batches[i].push(groups[i][batches[i].length]);missing--;
      }
      if(before===missing)throw Error("insufficient-total");
    }
  }
  return Array.from({length:Math.max(...batches.map(b=>b.length))},(_,i)=>batches.map(g=>g[i]).filter(Boolean)).flat();
}

const clear=s=>String(s||"").normalize("NFKC").replace(/\s+/gu," ").trim();
const roles=/(?:特任|特命|客員|専任|特別|特定|招聘|卓越)?(?:准教授|助教|教授|講師)|\b(?:(?:associate|assistant|visiting|full|adjunct)\s+professor|professor|lecturer)\b/giu;
const exclude=/退官|名誉|前任|歴代|元教授|退職|卒業生|訃報|過去の|兼任終了|追悼|(?:emeritus|former|retired|alumni|obituary|past members)\b|20(?:0\d|1\d|2[0-5])年度/i;
const canonicalRole=s=>({professor:"教授",fullprofessor:"教授",associateprofessor:"准教授",lecturer:"講師"})[nkey(s)]||nkey(s);
const nameKey=s=>nkey(clear(s).replace(roles,"").replace(/(?:先生|博士)$|^Dr\.\s*/giu,"").replace(/[（）(][ァ-ヶーA-Za-z .-]+[）)]$/u,"").replace(/^[・■●:：]|[,、:：]$/g,""));
const emailText=s=>clear(s).toLowerCase().replace(/\s*(?:\[at\]|\(at\)|【at】|\[アットマーク\]|\(アットマーク\)|@)\s*/gi,"@").replace(/\s*(?:\[dot\]|\(dot\)|【dot】)\s*/gi,".");
const cleanLink=(s,p,base)=>publicURL(s,p.domain,base);
const unique=v=>[...new Set(v.filter(Boolean))];
const noPage=/認証|ログイン|captcha|forbidden|not found|access denied|404|403/i;
// Keep fragments person-specific. An email anywhere else on a roster is not evidence.
export function extract(p,page){
  const evidence=[],next=[],sources=[];
  const empty={evidence,next,sources};
  if(!p.domain||!cleanLink(page.url,p)||webDomain(page.url)!==p.domain||!p.name)return empty;
  const root=parse(page.html,{comment:false,blockTextElements:{script:true,style:true,noscript:true}});
  for(const e of root.querySelectorAll("script,style,noscript,footer,iframe,template,[hidden],svg,nav"))e.remove();
  const title=clear(root.querySelector("title")?.text);
  if(noPage.test(title)||exclude.test(title)||/\/(?:old|news|alumni|past|archives?|former|event|20(?:0\d|1\d|2[0-5]))(?:[./_-]|$)/i.test(page.url))return empty;
  const name=nkey(p.name);
  if(name.length<2)return empty;
  const exact=s=>nameKey(s)===name;
  const headings=root.querySelectorAll("h1,h2,h3,.researcher-name,.name-gng,.profile-name,.researcher_name,.faculty-name").slice(0,10);
  const identity=[title,...headings.map(e=>e.text)].some(h=>h.split(/[|｜【】\[\]:：／]| - | – | － /).some(exact));
  const links=root.querySelectorAll("a[href]").slice(0,2200);
  for(const a of links){
    const label=clear(a.text),href=a.getAttribute("href");
    if(!label||exclude.test(label))continue;
    const u=cleanLink(href,p,page.url);
    if(!u||u===page.url)continue;
    if(exact(label))next.push(u);
    else if(/^(?:研究室|研究者情報|プロフィール|個人ホームページ|研究者詳細|教員紹介|faculty profile|laboratory|website|profile)$/i.test(label)&&identity)next.push(u);
    else if(/^(?:教員一覧|教員紹介|研究者一覧|研究者総覧|メンバー|スタッフ|研究室一覧|faculty|members|staff|people|researchers)$/i.test(label))sources.push(u);
  }
  function capture(s,kind,ref){
    const str=clear(s);
    if(!str||str.length>850||exclude.test(str))return;
    const titles=unique((str.match(roles)||[]).map(canonicalRole));
    const mails=unique(emailText(str).match(/[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}/g)||[]);
    const exactMail=!!p.mail&&mails.length===1&&mails[0]===p.mail&&campus(p.mail)===p.domain;
    const faculty=nkey(p.faculty).replace(/^大学院/,"");
    evidence.push({kind,url:page.url,ref,at:page.checkedAt,exactMail,
      mailConflict:!!mails.length&&!!p.mail&&!exactMail,
      role:titles.length===1?titles[0]:"",ambiguous:titles.length>1,
      department:faculty.length>=4&&nkey(str).includes(faculty)});
  }
  if(identity&&!/一覧|教員検索|研究者検索|名簿|メンバー|スタッフ紹介|members|staff list/i.test(title)){
    const lines=(root.querySelector("main")||root).structuredText.split(/\n/).map(clear).filter(Boolean).slice(0,150);
    const at=lines.findIndex(s=>exact(s)||exact(s.replace(/^(?:氏名|教員名|名前)\s*[:：]\s*/,"")));
    if(at>=0){
      const block=lines.slice(at,at+22);
      const stop=block.findIndex((v,i)=>i>0&&/経歴|学歴|略歴|研究業績|受賞|publications|career|education/i.test(v));
      const current=block.slice(0,stop<0?undefined:stop);
      capture(current.join(" "),"profile",page.url);
      const hit=evidence.at(-1);
      if(hit&&!hit.mailConflict&&p.unique&&p.faculty&&!p.inferred){
        const affiliation=profileAffiliation(current,{...p,school:p.rawSchool||p.school});
        if(affiliation)hit.affiliationCandidate=affiliation;
      }
    }
  }
  for(const row of root.querySelectorAll("tr,.staff-item,.member-item,.researcher,.teacherList li,.card-body.result,.person").slice(0,1800)){
    if(row.text.length>600)continue;
    const labels=row.querySelectorAll("td,th,.name,.name-gng,.researcher-name,a");
    if(!labels.some(e=>exact(e.text)))continue;
    const anchors=row.querySelectorAll("a[href]").filter(a=>exact(a.text));
    if(anchors.length>1||row.querySelectorAll(".name,.name-gng").length>1)continue;
    const ref=anchors.length?cleanLink(anchors[0].getAttribute("href"),p,page.url):"";
    capture(row.structuredText,"directory",ref);
  }
  return {evidence,next:unique(next).slice(0,4),sources:unique(sources).slice(0,2)};
}

const weights=Object.freeze({name:20,university:20,email:40,department:10,home:10,directory:10});
// Scores route cases to a reviewer. Even a high score never authorizes a write.
// The legacy switch is used solely for paired comparisons on identical page hits.
export function classify(p,hits,detail=null,legacy=false){
  let best=0,hasPair=false,coreProfile=false;
  const university=!!p.domain&&!p.inferred;
  const distinct=unique(hits.map(x=>x.role));
  const titleDifference=hits.some(x=>x.ambiguous)||distinct.length>1;
  const conflict=hits.some(x=>x.mailConflict)||(legacy&&titleDifference);
  if(detail){
    detail.conflictTypes=[];
    if(hits.some(x=>x.mailConflict))detail.conflictTypes.push("mail");
    if(hits.length)detail.titleNote=titleDifference?"varies":!distinct.length?"absent":"";
  }
  const strongMail=hits.some(x=>x.exactMail&&(!legacy||x.role))&&p.mailUnique===true;
  for(const h of hits){
    const pair=h.kind==="profile"&&(!legacy||h.role)&&hits.some(d=>d.kind==="directory"&&d.ref===h.url&&d.url!==h.url&&(!legacy||d.role===h.role));
    const tied=h.kind==="profile"&&p.home===h.url&&p.homeUnique===true;
    hasPair||=!!pair;
    // extract only creates hits on an exact name match. Score each person's fragment separately.
    const email=h.exactMail&&p.mailUnique===true;
    const core=weights.name+(university?weights.university:0)+(email?weights.email:0)+(h.department?weights.department:0);
    const score=core+(tied?weights.home:0)+(pair?weights.directory:0);
    // Bonus evidence cannot replace a core match or join fragments from different pages.
    if(h.kind==="profile"&&(!legacy||h.role)&&university&&email&&h.department)coreProfile=true;
    if(detail&&score>best && best<100){
      detail.points=[weights.name,university?weights.university:0,email?weights.email:0,h.department?weights.department:0,tied?weights.home:0,pair?weights.directory:0];
      detail.bestURL=h.url;
    }
    best=Math.max(best,Math.min(100,score));
  }
  const flags=[];
  if(conflict)flags.push("conflict");
  if(!p.unique)flags.push("sameName");
  if(!p.domain||p.inferred)flags.push("noSchool");
  if(legacy&&!distinct.length)flags.push("roleMissing");
  if(!strongMail)flags.push("mailUnproven");
  if(!hits.length)flags.push("noHit");
  const eligible=university&&p.unique&&(!legacy||distinct.length===1)&&!conflict;
  const strong=best>=90&&eligible&&coreProfile;
  const grade=strong?"S":best>=75&&eligible?"A":best>=55?"B":best>=30?"C":"D";
  const reason=conflict?"conflict":!p.unique?"sameName":!p.domain||p.inferred?"noSchool":!hits.length?"noHit":legacy&&!distinct.length?"roleMissing":strong?"strong":grade==="A"?"review":hasPair?"linkedEvidence":!strongMail?"mailUnproven":"partial";
  return {grade,best,reason,flags};
}

const bump=(m,k,n=1)=>{m[k]=(m[k]||0)+n};
export function summarizePilot(result){
  const counts={},grades={},reasons={},groups={},flags={};
  for(const x of result){
    bump(counts,x.status);
    const g=groups[x.stratum]??={size:0,done:0,read:0,matched:0,S:0,A:0};
    g.size++;
    if(x.status==="done")g.done++;
    if(x.read)g.read++;
    if(x.hits)g.matched++;
    if(x.status!=="done")continue;
    bump(grades,x.grade);bump(reasons,x.reason);
    for(const k of x.flags)bump(flags,k);
    if(x.grade==="S"||x.grade==="A")g[x.grade]++;
  }
  return {counts,grades,reasons,groups,flags};
}

// A single clock governs all workers. Never assign a fresh time budget to a retry.
export async function runPilot({people,started,read,entries=[],now=Date.now,closed=()=>false,progress=()=>{},plan=quotas}){
  if(plan!==quotas&&plan!==review500)throw Error('scope');
  const target=plan===review500?500:100;
  if(!Number.isSafeInteger(started)||started>now()||people.length!==target||new Set(people.map(p=>p.id)).size!==target||
    (plan===review500 ? people.some(p=>!Object.hasOwn(plan,p.stratum)) : Object.entries(plan).some(([k,n])=>people.filter(p=>p.stratum===k).length!==n)))throw Error("scope");
  const until=started+(plan===review500?reviewDuration:duration);
  const controller=new AbortController();
  const stop=()=>controller.signal.aborted||closed()||now()>=until-30000;
  const indexed=new Map();
  for(const url of entries){
    const d=webDomain(url);
    if(!indexed.has(d))indexed.set(d,[]);
    if(d&&publicURL(url,d))indexed.get(d).push(url);
  }
  const result=people.map(p=>({stratum:p.stratum,status:"unexamined",read:0,hits:0}));
  const stats={pages:0,denied:0,failed:0,parseErrors:0,reused:0};
  const cache=new Map();
  let cursor=0,done=0;
  async function load(url,d){
    if(cache.has(url)){stats.reused++;return cache.get(url)}
    const task=(async()=>{
      const trace={};
      let page;
      try{page=await read(url,d,trace,controller.signal)}catch{}
      if(stop())return {why:"timeout"};
      if(!page){const why=trace.denied?"denied":"failed";stats[why]++;return {why}}
      if(!publicURL(page.url,d)||webDomain(page.url)!==d){stats.failed++;return {why:"failed"}}
      stats.pages++;return {page};
    })();
    cache.set(url,task);
    if(cache.size>24)cache.delete(cache.keys().next().value);
    return task;
  }
  function report(){
    return {started,until,at:now(),sample:target,readOnly:true,written:0,...stats,...summarizePilot(result)};
  }
  async function worker(){
    while(!stop()&&cursor<target){
      const i=cursor++,p=people[i],x=result[i];
      x.status="partial";
      const d=p.domain;
      const seen=new Set(),visited=new Set(),hits=[];
      const queue=unique([...(p.evidence||[]),p.home,...(p.urls||[]).slice(0,3),...(indexed.get(d)||[]).slice(0,3),d?"https://www."+d+"/":""]).map(h=>cleanLink(h,p)).filter(Boolean);
      let denied=false,failed=false,parseFailed=false;
      while(queue.length&&seen.size<8&&!stop()){
        const u=queue.shift();
        if(!u||seen.has(u))continue;
        seen.add(u);
        const {page,why}=await load(u,d);
        if(stop())break;
        if(!page){if(why==="denied")denied=true;else failed=true;continue}
        if(visited.has(page.url))continue;
        visited.add(page.url);x.read++;
        try{
          const e=extract(p,page);
          hits.push(...e.evidence);
          queue.unshift(...e.next);queue.push(...e.sources);
          x.hits=hits.length;
        }catch{parseFailed=true;stats.parseErrors++}
      }
      if(stop())return;
      Object.assign(x,classify(p,hits));
      if(!x.hits&&p.domain&&!p.inferred&&p.unique){
        if(parseFailed)x.reason="parseError";
        else if(!x.read)x.reason=denied?"restricted":failed?"unreachable":"noLink";
      }
      x.status="done";
      if(++done%10===0)progress(report());
    }
  }
  // Stop dispatching 30s early. Resolve even if an adapter never settles.
  let alarm;
  try{
    const limit=new Promise(resolve=>{
      alarm=setTimeout(()=>{controller.abort();resolve()},Math.max(0,until-now()-30000));
    });
    await Promise.race([Promise.all(Array.from({length:4},()=>worker())),limit]);
    return {...report(),allProcessed:done===target};
  }finally{
    clearTimeout(alarm);
    controller.abort();
  }
}
