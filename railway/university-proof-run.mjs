// Separate, deadline-bound follow-up. The sealed window and comparison are inputs only.
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {cohort,webDomain,nkey} from "./university-cohort.mjs";
import {campaign,readRun,oldCursor,targetSet,assertScope} from "./university-census.mjs";
import {windowKey,scheduler} from "./university-window.mjs";
import {newPlan,entryPages} from "./university-route.mjs";
import {directories} from "./university-public-index.mjs";
import {acquireProof} from "./university-recovery.mjs";
import {publicURL,reader} from "./university-http.mjs";
import {snapshot} from "./professor-store.mjs";
import {inspectProof,consider} from "./university-proof.mjs";
import {inspectLibrary,receipts,commitProof,manualReview} from "./university-proof-sync.mjs";

export const from=Date.parse("2026-12-29T20:04:00Z"),cutoff=Date.parse("2026-12-30T05:33:36Z");
const count=plan=>[...plan.sites.values()].reduce((n,c)=>n+c.todo.size,0);
const safeError=e=>["scope","guard","seeds","checkpoint","lease","shutdown","readback","missing-receipt"].includes(e?.message)?e.message:"processing";
export function buildPlan(items,entries,pending,focus,prior){
 const plan=newPlan(items,[]);
 for(const c of plan.sites.values()){
   c.ready=0;c.busy=false;
   c.todo.clear();c.levels=[[],[],[],[]];
 }
 plan.known.clear();
 if(prior){
   for(const [d,t] of prior.queue){
     const c=plan.sites.get(d);
     if(c)plan.enqueue(c,t.url,t.level,t.depth,t.linked.filter(x=>c.names.has(x)));
   }
   for(const u of prior.known)plan.known.add(u);
   return plan;
 }
 function add(url,level,depth=0,names=[]){
   const c=plan.sites.get(webDomain(url));
   if(!c||!publicURL(url,c.domain))return;
   const linked=names.filter(n=>c.names.has(n));
   if(names.length&&!linked.length)return;
   plan.enqueue(c,url,level,depth,linked);
 }
 for(const url of directories)add(url,0);
 for(const url of entries)add(url,focus.has(webDomain(url))?1:2);
 for(const c of plan.sites.values()){
   for(const [url,ids] of c.refs){
     const names=[...ids].map(id=>nkey(plan.people.get(id).name));
     const linked=[...ids].some(id=>plan.people.get(id).unique&&plan.people.get(id).mail);
     if(linked||ids.size>1)add(url,ids.size===1&&linked?0:1,0,names);
   }
   add("https://www."+c.domain+"/",2);
 }
 // Only source URLs, never import any former attempt counter, hit or verification.
 for(const [d,t] of [...pending].reverse()){
    if(!t?.url||webDomain(t.url)!==d)continue;
    const linked=t.linked||[];
    add(t.url,linked.length?1:2,Math.min(4,t.depth||0),linked);
 }
 return plan;
}
export async function runProof({plan,db,ids,lease,eligible,info,closed,totals,client,fast=false,until=cutoff}){
 const prior=lease.state;
 const work=prior?.work??{started:Date.now(),initial:count(plan),attempts:0,pages:0,errors:0,duplicates:0,
   sites:new Set(),seen:new Set(),hits:new Map(),checked:new Map(),requests:0,denied:0,failed:0};
 lease.state=null;
 const {sites,seen,hits,started}=work;
 const base={requests:work.requests,failed:work.failed,denied:work.denied};
 const live=()=>!closed()&&lease.valid()&&Date.now()<Math.min(until,cutoff);
 const end=()=>!live()||Date.now()>=Math.min(until,cutoff)-100000;
 client??=reader(end,3000);
 const update=()=>{for(const k of Object.keys(base))work[k]=base[k]+(client.stats[k]||0)};
 const report=()=>{
   update();
   return {started,cutoff:until,initial:work.initial,attempts:work.attempts,pages:work.pages,
     requests:work.requests,denied:work.denied,failed:work.failed,errors:work.errors,duplicates:work.duplicates,
     sites:sites.size,remainingPages:count(plan),candidates:hits.size,confirmed:totals.done.size,updated:totals.updated,
     fields:{...totals.fields},remaining:ids.size-totals.done.size,at:Date.now()};
 };
 const checkpoint=async()=>{
   update();
   const queue=[];
   for(const c of plan.sites.values())for(const t of c.todo.values())queue.push([c.domain,t]);
   await lease.save({work,queue,known:plan.known});
 };
 const allowed=()=>live()&&Date.now()<Math.min(until,cutoff)-30000;
 const flush=async()=>{
   if(!allowed())return;
   try{return await commitProof(db,ids,plan,hits,totals,allowed,started,info,eligible)}
   catch(e){if(e.status===409||e.statusCode===409)return;throw e}
 };
 const inflight=new Set(),choose=scheduler(plan);
 let aborted=false;
 async function visit(c,t){
   const u=t.url;
   try{
     if(seen.has(u)){work.duplicates++;return}
     const trace={transient:false};
     const page=await client.read(u,c.domain,trace);
     if(!live()||aborted)return;
     work.attempts++;
     for(const name of t.linked){
       const group=c.names.get(name);
       if(group?.length!==1)continue;
       const id=group[0].id,flags=work.checked.get(id)||{};
       flags[page?"read":trace.denied?"denied":"failed"]=true;
       work.checked.set(id,flags);
     }
     if(!page)return;
     if(!publicURL(page.url,c.domain))throw Error("domain");
     if(seen.has(page.url)){work.duplicates++;return}
     seen.add(page.url);seen.add(u);work.pages++;sites.add(c.domain);
     const {matches,next}=inspectProof(page,c,t);
     for(const [id,ev] of matches){
       if(!ids.has(id)||totals.done.has(id))continue;
       consider(hits,plan.people.get(id),c,ev);
     }
     for(const [url,task] of next){
       if(seen.has(url)||task.depth>5||task.level===3&&task.depth>2)continue;
       plan.enqueue(c,url,task.level,task.depth,task.linked);
     }
   }catch{work.errors++}
   finally{c.todo.delete(u);c.busy=false;c.ready=Date.now()+(fast?0:1900)}
 }
 try{
   if(!live())throw Error("shutdown");
   await checkpoint();
   info(prior?"followup-proof-resume":"followup-proof-start",report());
   let pulse=Date.now()+15000,saveAt=Date.now()+40000,writeAt=Date.now()+90000,first=true;
   while(!end()){
     const now=Date.now();
     if(now>=pulse){info("followup-proof-progress",report());pulse=now+120000}
     if(now>=saveAt||now>=writeAt){
       if(now>=writeAt){await flush();writeAt=Date.now()+240000}
       if(!live())break;
       await checkpoint();saveAt=Date.now()+40000;
       if(first){info("followup-proof-checkpoint",report());first=false}
       continue;
     }
     if(inflight.size>=5){await Promise.race([...inflight,wait(850)]);continue}
     const pick=choose(now);
     if(pick){
       const p=visit(pick.c,pick.task).finally(()=>inflight.delete(p));
       inflight.add(p);
       if(!fast)await wait(500);
     }else if(!inflight.size&&!count(plan))break;
     else await Promise.race([...inflight,wait(650)]);
   }
   await Promise.all(inflight);
   if(!live())throw Error("shutdown");
   await checkpoint();
   while(allowed()&&await flush()===100){await checkpoint()}
   const latest=await snapshot(db);
   const proof=await receipts(db,ids,latest);
   const audit=inspectLibrary(latest,ids,eligible);
   if(!audit.consistent||proof.done.size!==totals.done.size||proof.updated!==totals.updated||
      audit.targetVerified!==proof.done.size)throw Error("readback");
   const result={...report(),...audit,readback:true,exhausted:count(plan)===0,finished:Date.now()};
   if(!live())throw Error("shutdown");
   const manual=await manualReview(db,ids,latest,plan,work,allowed);
   if(manual.unresolved!==audit.remaining)throw Error("readback");
   info("followup-proof-manual",manual);
   await lease.finish();
   info("followup-proof-complete",result);
   return result;
 }catch(e){
   aborted=true;
   info("followup-proof-hold",{...report(),reason:safeError(e)});
 }
}
export async function launchProof(db,state,env,info,closed,eligible){
 if(closed()||Date.now()<from||Date.now()>=cutoff-100000||
   env.RAILWAY_ENVIRONMENT_ID!=="b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe"||
   env.RAILWAY_SERVICE_ID!=="6698fe26-d4b6-4535-b3a1-ae908005cf70"||
   (env.RAILWAY_PROJECT_ID&&env.RAILWAY_PROJECT_ID!=="f8bde49b-2021-4838-9812-bbca7f46d1cf")||
   !env.RAILWAY_VOLUME_MOUNT_PATH)return;
 const census=JSON.parse(await readRun(db,campaign+":census")||"null");
 assertScope(census?.started===1798522416472&&census.targets===15586&&census.total===25217&&census.verifiedBefore===9631);
 const ids=await targetSet(db),audit=inspectLibrary(state,ids,eligible),totals=await receipts(db,ids,state);
 assertScope(audit.consistent&&audit.targetVerified===totals.done.size&&audit.verifiedInLibrary>=9631);
 const lease=await acquireProof(join(env.RAILWAY_VOLUME_MOUNT_PATH,"s-profile"),from,cutoff,closed);
 if(!lease||closed()||!lease.valid())return;
 const index=cohort(state).index;
 const items=[...index.values()].filter(it=>ids.get(it.id)===it.identity&&!totals.done.has(it.id));
 const pending=lease.state?[]:oldCursor(await readRun(db,windowKey+":cursor")).pending;
 assertScope(lease.state||pending.length===census.queuedPages);
 const entries=lease.state?[]:entryPages(env.PROFESSOR_TEN_HOUR_SEEDS);
 const plan=buildPlan(items,entries,pending,new Set(census.priority.focus.map(x=>x[0])),lease.state);
 assertScope(plan.people.size>0&&plan.people.size<=ids.size);
 info("followup-proof-baseline",{...audit,targets:ids.size,routed:plan.people.size,campuses:plan.sites.size,confirmed:totals.done.size});
 void runProof({plan,db,ids,lease,eligible,info,closed,totals}).catch(()=>info("followup-proof-hold",{reason:"unexpected"}));
}
