// Read-only comparison. No catalog writes, free-text logs, remote model or applicant data.
import { open } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { createRequire } from "node:module";
import { snapshot, sourceRows } from "./professor-store.mjs";
import { keywordStats } from "./professor-keywords.mjs";
import { cohort, webDomain, nkey } from "./university-cohort.mjs";
import { newPlan, entryPages } from "./university-route.mjs";
import { publicURL, reader } from "./university-http.mjs";
import { deepPage } from "./university-faculty.mjs";
import { scheduler, windowKey } from "./university-window.mjs";
import { campaign, oldCursor, targetSet, readRun, assertScope } from "./university-census.mjs";
import { directories, admissions } from "./university-public-index.mjs";

const {parse}=createRequire(import.meta.url)("next/dist/compiled/node-html-parser");
export const start=Date.parse("2026-12-29T05:33:36Z"),cutoff=start+86400000;
const ends=[0,0,6,10,14,18,22,24].map(h=>start+h*3600000);
const dataSite=/^https:\/\/(?:[^/]*\.)?(?:r-info|kdb|kyouindb|researchers?\d*|rdb|hyoka|w-rdb|kuid-rm-web|researchmap|profs|er-web|kyoiku-kenkyudb|univdb|nrid|soran|researchdb|researcherdb|ridb|k-ris)\./i;
const isAdmission=/(?:入学試験|大学院入試|入試情報|出願|募集要項|受入教員|指導教員|入学案内|入試案内|研究生|admission|nyushi|juken|entrance.exam)/i;
const isArchive=/過年度|過去の|以前の|旧年度|過去問|20(?:0\d|1\d|2[0-5])年度|令和[1-7]年度/;
const count=(m,k)=>{m[k]=(m[k]||0)+1};
const blank=()=>({confirmed:0,updated:0,fields:{},written:0});
const available=c=>[...c.sites.values()].reduce((n,s)=>n+s.todo.size,0);
const validName=n=>n&&n.length>=2&&n.length<=64;
export function restricted(db){
  const statements=new WeakSet();
  // Only calls made by targetSet, readRun and snapshot are allowed through.
  return {prepare(sql){
    if(!/^SELECT (?:id,data|data|max\(seq\) AS seq) FROM professor_(?:people|files|sources|choices|runs|events)(?: WHERE id(?:=| LIKE )\?)?$/.test(sql))throw Error("query");
    const st=db.prepare(sql);
    statements.add(st);
    return st;
  },batch(q){
    if(!q.every(x=>statements.has(x)))throw Error("query");
    return db.batch(q);
  }};
}
export async function claim(dir,now){
  if(now<start||now>=cutoff)return false;
  try{
    const f=await open(join(dir,".faculty-compare-20261229-v1"),"wx",0o600);
    try{await f.writeFile(JSON.stringify({start,cutoff,claimed:now}))}finally{await f.close()}
    return true;
  }catch(e){if(e.code==="EEXIST")return false;throw Error("claim")}
}
export function context(items,pending,entries){
  const plan=newPlan(items,[]);
  const session={plan,entries,pending,seen:new Set(),attempted:new Set(),admissions:new Set(admissions),
    research:new Set(),pdf:new Set(),record:new Map(),deferred:new Map(),indicators:new Set(),
    totalPages:0,admissionScopes:{},started:Date.now()};
  for(const site of plan.sites.values()){
    site.ready=0;
    site.busy=false;
    for(const [u,ids] of site.refs){
      if(ids.size===1&&dataSite.test(u))session.research.add(u);
    }
  }
  return session;
}
function reset(plan){
  plan.known.clear();
  for(const c of plan.sites.values()){c.todo.clear();c.levels=[[],[],[],[]]}
}
export function queue(session,stage){
  const {plan,entries,pending,seen,attempted,research}=session;
  reset(plan);
  const add=(url,level=1,linked=[],depth=0)=>{
    const c=plan.sites.get(webDomain(url));
    if(!c)return;
    const u=publicURL(url,c.domain);
    if(!u||seen.has(u)||stage!==6&&attempted.has(u))return;
    if(stage===2&&dataSite.test(u)){research.add(u);return}
    const names=linked.filter(n=>c.names.has(n));
    if(linked.length&&!names.length)return;
    plan.enqueue(c,u,level,depth,names);
  };
  if(stage===2){
    for(const u of directories)add(u,0);
    for(const [domain,t] of pending){
      if(!t?.url||webDomain(t.url)!==domain)continue;
      add(t.url,t.linked?.length?1:2,t.linked||[],Math.min(5,t.depth||0));
    }
    for(const u of entries)add(u,3);
  }
  if(stage===3){
    for(const c of plan.sites.values())for(const [url,ids] of c.refs){
      const names=[...new Set([...ids].map(id=>nkey(plan.people.get(id).name)))];
      if(dataSite.test(url)){research.add(url);continue}
      add(url,ids.size===1?0:1,names);
    }
  }
  if(stage===4)for(const u of session.admissions)add(u,1);
  if(stage===5){
    for(const u of research)add(u,0);
    for(const u of entries)if(dataSite.test(u))add(u);
  }
  if(stage===6)for(const [u,names] of session.deferred)add(u,0,[...names]);
  return available(plan);
}
export function candidate(session,c,id,ev,stage){
  const it=session.plan.people.get(id);
  if(!it||it.domain!==c.domain||ev.name!==nkey(it.name)||!validName(ev.name)||!publicURL(ev.url,c.domain))return;
  let item=session.record.get(id);
  if(!item){
    item={stage,urls:new Set(),methods:new Set(),refs:new Set(),titles:new Set(),linked:false,mail:false,ambiguous:!it.unique};
    session.record.set(id,item);
  }
  item.urls.add(ev.url);item.methods.add(ev.method);
  if(ev.exactMail)item.mail=true;
  const ref=publicURL(ev.values?.reference,c.domain);
  if(ref)item.refs.add(ref);
  if(ev.values?.title)item.titles.add(ev.values.title);
  for(const link of [ref,ev.url]){
    if(link&&c.refs.get(link)?.size===1&&c.refs.get(link).has(id))item.linked=true;
  }
}
export function auditCandidates(session){
  const buckets={conflicting:0,sameName:0,corroborated:0,singleSource:0};
  for(const t of session.record.values()){
    const conflict=t.refs.size>1||t.titles.size>1;
    count(buckets,conflict?"conflicting":t.ambiguous&&!t.mail&&!t.linked?"sameName":
      (t.mail||t.linked)&&t.urls.size>1?"corroborated":"singleSource");
  }
  return buckets;
}

// Collect only same-campus hyperlinks. JSON-LD is data, never executable code.
export function inspect(session,c,page,stage,stats){
  const {plan}=session,{url,html}=page;
  if(stage===3&&/<script\b[^>]*type=["']application\/ld\+json/i.test(html)){
    const rx=/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]{1,150000}?)<\/script>/gi;
    for(const match of html.matchAll(rx)){
      let obj;
      try{obj=JSON.parse(match[1])}catch{continue}
      const list=Array.isArray(obj)?obj:Array.isArray(obj?.["@graph"])?obj["@graph"]:[obj];
      for(const p of list.slice(0,500)){
        if(p?.["@type"]!=="Person"||typeof p.name!=="string")continue;
        const name=nkey(p.name),link=publicURL(p.url,c.domain,url);
        if(!validName(name)||!c.names.has(name)||!link||session.attempted.has(link))continue;
        plan.enqueue(c,link,0,1,[name]);count(stats,"structuredLinks");
      }
    }
  }
  if(stage<5&&!isAdmission.test(html)&&!/(?:researchmap\.jp|kaken\.nii\.ac\.jp|researchers?\.|hyoka\.|\/researcher\/)/i.test(html))return;
  if(stage>5)return;
  const root=parse(html,{comment:false,blockTextElements:{script:true,style:true,noscript:true}});
  for(const a of root.querySelectorAll("a[href]").slice(0,1600)){
    const raw=a.getAttribute("href")||"";
    if(!raw||raw.length>480)continue;
    const label=a.text.trim().slice(0,180);
    if(stage===5&&/^https:\/\/(?:researchmap\.jp|(?:nrid|kaken)\.nii\.ac\.jp)\//i.test(raw)){
      session.indicators.add(url);continue;
    }
    if(stage<=4&&isAdmission.test(label+" "+raw)&&!isArchive.test(label)){
      if(stage===4&&/\.pdf(?:[?#]|$)/i.test(raw)){
        let file;
        try{file=new URL(raw,url)}catch{continue}
        if(file.protocol!=="https:"||webDomain(file.href)!==c.domain||file.username||file.password||file.port||file.search)continue;
        file.hash="";
        if(session.pdf.has(file.href))continue;
        session.pdf.add(file.href);
        const yr=label.match(/20(?:26|27|28)年度/)?.[0]||label.match(/令和(?:8|9|10)年度/)?.[0]||"undated";
        const levels=[/修士|博士前期|博士課程前期/.test(label)&&"masters",/博士後期|博士課程後期|博士課程(?!前期)|博士一貫/.test(label)&&"doctoral",/研究生/.test(label)&&"researchStudent"].filter(Boolean);
        const batch=label.match(/[ABＡＢ]日程|第[1-3１-３]次|春季|秋季/)?.[0]||"unspecified";
        count(session.admissionScopes,[yr,levels.length===1?levels[0]:"mixedOrUnknown",batch].join("/"));
        continue;
      }
      const link=publicURL(raw,c.domain,url);
      if(!link||session.attempted.has(link)||session.admissions.size>=4500)continue;
      session.admissions.add(link);
      if(stage===4)plan.enqueue(c,link,2,1);
    }
    if(stage<=5&&session.research.size<16000){
      const link=publicURL(raw,c.domain,url);
      if(link&&dataSite.test(link)&&!session.attempted.has(link)){
        session.research.add(link);
        if(stage===5&&/所属別|組織別|研究者検索|教員一覧|次ページ|次へ/.test(label))plan.enqueue(c,link,2,1);
      }
    }
  }
}
export function scanPage(session,c,task,page,stage,stats){
  const {plan,attempted,seen,research}=session;
  if(!publicURL(page.url,c.domain))throw Error("origin");
  if(seen.has(page.url)){count(stats,"duplicate");return}
  seen.add(page.url);seen.add(task.url);
  stats.pages++;session.totalPages++;
  if(/<title[^>]*>[^<]*(?:access denied|not found|ログイン|エラー|403 |404 |captcha)/i.test(page.html)){
    count(stats,"accessPage");return;
  }
  inspect(session,c,page,stage,stats);
  if(stage===4)return;
  const {matches,next}=deepPage(page,c,task.linked,task.depth);
  for(const [id,ev] of matches)candidate(session,c,id,ev,stage);
  for(const [h,t] of next){
    if(attempted.has(h)||seen.has(h))continue;
    if(stage<5&&dataSite.test(h)){research.add(h);continue}
    if(stage===6||stage===3&&!t.linked?.length||t.depth>5)continue;
    if(t.level===3&&!t.linked.length&&t.depth>2)continue;
    plan.enqueue(c,h,t.level,t.depth,t.linked);
  }
}
export async function scan(session,stage,client,info,closed,until,fast=false){
  const {plan,record,attempted,seen}=session;
  const initial=queue(session,stage),before=record.size,started=Date.now();
  const baseline={...client.stats},stats={attempts:0,pages:0,errors:0},inflight=new Set(),sites=new Set();
  const ended=()=>closed()||Date.now()>=until;
  const report=()=>({stage,readOnly:true,started,until,at:Date.now(),initial,...stats,sites:sites.size,
    requests:client.stats.requests-baseline.requests,denied:client.stats.denied-baseline.denied,
    failed:client.stats.failed-baseline.failed,remainingPages:available(plan),pagesTotal:session.totalPages,
    candidatesNew:record.size-before,candidatesTotal:record.size,remaining:15586,...blank()});
  info("followup-start",report());
  async function processOne(c,task){
    const {url}=task;
    try{
      if(seen.has(url)||stage!==6&&attempted.has(url))return;
      attempted.add(url);stats.attempts++;
      const page=await client.read(url,c.domain,task);
      if(ended())return;
      if(!page){
        if(task.transient&&stage<6&&stage!==4&&task.linked.length&&!session.deferred.has(url)){
          session.deferred.set(url,new Set(task.linked));
        }
        return;
      }
      sites.add(c.domain);
      scanPage(session,c,task,page,stage,stats);
    }catch{stats.errors++}
    finally{c.todo.delete(url);c.ready=Date.now()+(fast?0:1900);c.busy=false}
  }
  const choose=scheduler(plan);
  let pulse=Date.now()+30000;
  while(!ended()){
    if(Date.now()>=pulse){info("followup-progress",report());pulse=Date.now()+180000}
    if(inflight.size>=5){await Promise.race(inflight);continue}
    const work=choose(Date.now());
    if(work){
      const req=processOne(work.c,work.task).finally(()=>inflight.delete(req));
      inflight.add(req);
      if(!fast)await wait(500);
    }else{
      if(!inflight.size&&!available(plan))break;
      if(inflight.size)await Promise.race([...inflight,wait(600)]);
      else await wait(1000);
    }
  }
  await Promise.all(inflight);
  if(closed())throw Error("shutdown");
  const out=report();
  out.exhausted=!out.remainingPages&&out.at<until;
  if(stage===3)out.renderedScripts=false;
  if(stage===4){
    out.pdfLinks=session.pdf.size;out.pdfRead=0;
    out.htmlOnly=true;
    for(const [scope,n] of Object.entries(session.admissionScopes))info("followup-admission",{stage,scope,links:n});
  }
  if(stage===5){out.externalIndexLinksOnPages=session.indicators.size;out.officialOnly=true}
  if(stage===6){out.evidence=auditCandidates(session);out.modelCalls=0}
  out.finished=Date.now();
  info(out.exhausted?"followup-queue-complete":"followup-partial",out);
  return out;
}

export async function readback(db,ids,eligible){
  const state=await snapshot(db);
  let rows=0,invalidSources=0,verifiedInLibrary=0,targetVerified=0;
  for(const s of sourceRows(state)){
    const f=state.files.get(s.file);rows++;
    if(!eligible(s)||!f?.catalog||f.version!==s.version||!state.people.has(s.professor))invalidSources++;
  }
  for(const [id,p] of state.people)if(!p.merged&&p.academicReview?.url){
    verifiedInLibrary++;if(ids.has(id))targetVerified++;
  }
  const keywords=keywordStats(state),people=state.people.size;
  const targetPresent=[...ids.keys()].filter(id=>state.people.has(id)).length;
  return {people,rows,invalidSources,keywords,verifiedInLibrary,targetPresent,targetVerified,
    remaining:targetPresent-targetVerified,consistent:targetPresent===ids.size&&!invalidSources&&!keywords.over&&!keywords.storedOver};
}
async function execute(db,ids,session,info,closed,eligible){
  let stage=2;
  try{
    const summary=[];
    const stopped=()=>closed()||Date.now()>=ends[stage];
    const client=reader(stopped,3000);
    for(;stage<=6;stage++){
      if(closed()||Date.now()>=cutoff)throw Error("shutdown");
      if(Date.now()>=ends[stage]){
        info("followup-partial",{stage,reason:"window",pages:0,readOnly:true,...blank()});continue;
      }
      const r=await scan(session,stage,client,info,closed,ends[stage]);
      summary.push({stage,pages:r.pages,remainingPages:r.remainingPages,exhausted:r.exhausted});
    }
    if(closed()||Date.now()>=cutoff)throw Error("shutdown");
    info("followup-start",{stage,readOnly:true,at:Date.now()});
    const audit=await readback(db,ids,eligible);
    const result={stage,readOnly:true,started:session.started,finished:Date.now(),cutoff,pages:0,
      pagesTotal:session.totalPages,candidatesTotal:session.record.size,summary,...audit,...blank()};
    info(audit.consistent?"followup-readback":"followup-hold",result);
  }catch(e){
    info("followup-hold",{stage,reason:["query","shutdown"].includes(e.message)?e.message:"comparison",pagesTotal:session.totalPages,readOnly:true});
  }
}
// The volume stores only an exclusive, anonymous start marker. A restart cannot replay the job.
export async function launchCompare(raw,state,env,info,closed,eligible){
  const now=Date.now();
  if(closed()||now<start||now>=ends[2]||
    env.RAILWAY_ENVIRONMENT_ID!=="b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe"||
    env.RAILWAY_SERVICE_ID!=="6698fe26-d4b6-4535-b3a1-ae908005cf70"||
    !env.RAILWAY_VOLUME_MOUNT_PATH)return;
  const db=restricted(raw);
  const census=JSON.parse(await readRun(db,campaign+":census")||"null");
  assertScope(census?.started===1798522416472&&census?.targets===15586&&census.total===25217&&census.verifiedBefore===9631);
  const ids=await targetSet(db),base=cohort(state);
  const items=[...base.index.values()].filter(it=>ids.get(it.id)===it.identity);
  assertScope(items.length>0&&items.length<=ids.size);
  const progress=oldCursor(await readRun(db,windowKey+":cursor"));
  assertScope(progress.pending.length===census.queuedPages);
  const entries=entryPages(env.PROFESSOR_TEN_HOUR_SEEDS);
  const session=context(items,progress.pending,entries);
  if(closed()||Date.now()>=ends[2]||!await claim(join(env.RAILWAY_VOLUME_MOUNT_PATH,"s-profile"),Date.now()))return;
  info("followup-compare",{readOnly:true,started:session.started,cutoff,targets:ids.size,eligible:items.length,
    routed:session.plan.people.size,campuses:session.plan.sites.size,publicSeeds:directories.length,excluded:ids.size-items.length});
  void execute(db,ids,session,info,closed,eligible);
}
