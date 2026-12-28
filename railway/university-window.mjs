import {randomUUID} from "node:crypto";
import {deflateRawSync,inflateRawSync} from "node:zlib";
import {setTimeout as pause} from "node:timers/promises";
import {cohort,wave} from "./university-cohort.mjs";
import {reader,publicURL} from "./university-http.mjs";
import {newPlan,entryPages} from "./university-route.mjs";
import {deepPage,combine} from "./university-faculty.mjs";
import {saveGroup} from "./university-save.mjs";
import {summarizeRuns} from "./university-worker.mjs";

export const windowKey=wave+":deep-20261229";
const label="deep-20261229:group:";
const groupKey=wave+":"+label;
const duration=36000000;
const get=async(db,id)=>(await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(id).first())?.data;
const records=async(db,prefix)=>(await db.prepare("SELECT data FROM professor_runs WHERE id LIKE ?").bind(prefix+"%").all()).results.map(r=>JSON.parse(r.data));
const put=(db,id,data)=>db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,0,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data").bind(id,data).run();
const doneIds=jobs=>new Set(jobs.flatMap(j=>j.outcome.filter(x=>x[1]==="verified").map(x=>x[0])));
const encode=o=>deflateRawSync(JSON.stringify(o),{level:2}).toString("base64");
const decode=s=>JSON.parse(inflateRawSync(Buffer.from(s,"base64"),{maxOutputLength:48000000}).toString());
const message=e=>["scope","guard","readback","lease","seeds","clock"].includes(e?.message)?e.message:"transient";
export async function remainingIds(db){
 const ids=new Map(JSON.parse(await get(db,wave)||"[]"));
 const first=await records(db,wave+":first:");
 const other=await records(db,wave+":supplement:%:group:");
 const completed=doneIds([...first,...other]);
 if(ids.size!==22629||completed.size!==5115||[...completed].some(k=>!ids.has(k)))throw Error("scope");
 for(const id of completed)ids.delete(id);
 return ids;
}
export async function reserve(db,now=Date.now()){
 const leaseKey=windowKey+":owner";
 const prev=await get(db,leaseKey);
 if(prev&&JSON.parse(prev).until>now)return;
 const id=randomUUID();
 let held=JSON.stringify({id,until:now+150000});
 const cas=async next=>{
  const stmt=held!==undefined?db.prepare("UPDATE professor_runs SET data=? WHERE id=? AND data=?").bind(next,leaseKey,held)
    :db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,0,?) ON CONFLICT(id) DO NOTHING").bind(leaseKey,next);
  const ok=(await stmt.run()).meta.changes===1;
  if(ok)held=next;
  return ok;
 };
 const first=held;held=prev;
 if(!await cas(first))return;
 return {renew:async t=>{if(!await cas(JSON.stringify({id,until:t+150000})))throw Error("lease")},
    release:()=>cas(JSON.stringify({id,until:0})),valid:()=>Date.now()<JSON.parse(held).until};
}
export async function openWindow(db,now=Date.now()){
 const initial=JSON.stringify({start:now,until:now+duration});
 await db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,0,?) ON CONFLICT(id) DO NOTHING").bind(windowKey,initial).run();
 const at=JSON.parse(await get(db,windowKey));
 if(!Number.isSafeInteger(at.start)||at.start>now||at.until-at.start!==duration)throw Error("clock");
 return at;
}
function status(plan){
 return {remainingTasks:[...plan.sites.values()].reduce((s,c)=>s+c.todo.size,0),discovered:plan.known.size};
}
function saveProgress(plan,stats,hits,read){
 return encode({stats,read:[...read],visited:[...plan.known],pending:[...plan.sites.values()].flatMap(c=>[...c.todo.values()].map(t=>[c.domain,t])),
   hits:[...hits].map(([id,t])=>[id,t])});
}
function restore(plan,state){
 if(!state)return {stats:{attempts:0,pages:0,errors:0,requests:0,failed:0,denied:0},hits:new Map()};
 const {stats,visited,pending,hits,read}=decode(state);
 for(const c of plan.sites.values()){c.todo.clear();c.levels=[[],[],[],[]]}
 plan.known.clear();
 for(const [d,t]of pending){
   const c=plan.sites.get(d);
   if(c){
    plan.enqueue(c,t.url,t.level,t.depth,t.linked);
    if(c.todo.has(t.url))Object.assign(c.todo.get(t.url),{retry:t.retry,after:t.after});
   }
 }
 for(const h of visited)plan.known.add(h);
 return {stats,read:new Set(read),hits:new Map(hits.filter(([id])=>plan.people.has(id)))};
}
// Priority is by purpose and then university. Limit each campus to one active
// network request. Do not let the largest directories starve direct URLs.
export function scheduler(plan){
 const sites=[...plan.sites.values()].sort((a,b)=>b.count-a.count);
 const turn=[0,1,2,1,0,2,3,2];
 let cursor=0,seq=0;
 return now=>{
  const mode=turn[seq++%turn.length];
  for(const priority of new Set([mode,0,1,2,3])){
   for(let i=0;i<sites.length;i++){
    const c=sites[cursor++%sites.length];
    if(c.busy||c.ready>now||!c.todo.size)continue;
    const q=c.levels[priority];
    for(let n=q.length;n>0;n--){
     const h=q.shift(),task=c.todo.get(h);
     if(!task||task.level!==priority)continue;
     if(task.after>now){q.push(h);continue}
     c.busy=true;return {task,c};
    }
   }
  }
 };
}
export async function runPlan(plan,control){
 const {until,stopped,save,checkpoint,log}=control;
 const end=()=>stopped()||Date.now()>=until;
 const client=control.client||reader(end,3000);
 const {stats,hits,read=new Set()}=restore(plan,control.state);
 const base={...stats},choose=scheduler(plan),inflight=new Set();
 const counters=()=>{
   for(const k of ["requests","failed","denied"])stats[k]=base[k]+(client.stats[k]||0);
   return {...stats,...status(plan),linkedRecordsRead:read.size,pendingEvidence:[...hits.values()].filter(x=>!x.blocked).length};
 };
 async function processOne({c,task}){
   const {url,linked,depth}=task;
   try{
    const page=await client.read(url,c.domain,task);
    if(end())return;
    stats.attempts++;
    if(!page){
      if(task.transient&&!task.retry&&Date.now()+4500000<until){
        task.retry=true;task.after=Date.now()+4500000;
        c.levels[task.level].push(url);return;
      }
      c.todo.delete(url);
      return;
    }
    stats.pages++;
    for(const n of linked)for(const item of c.names.get(n)||[])read.add(item.id);
    const {matches,next}=deepPage(page,c,linked,depth);
    for(const [h,z] of next)plan.enqueue(c,h,z.level,z.depth,z.linked);
    for(const [id,ev]of matches){
      const item=plan.people.get(id);
      if(!item||item.saved||!publicURL(ev.url,c.domain))continue;
      const old=hits.get(id);
      if(old?.blocked)continue;
      if(old?.ev?.values.reference&&ev.values.reference&&old.ev.values.reference!==ev.values.reference&&
         !ev.exactMail&&!old.ev.exactMail){hits.set(id,{blocked:true});continue}
      const best=combine(old?.ev,ev);
      hits.set(id,{ev:best,at:old?.at||Date.now()});
    }
    c.todo.delete(url);
   }catch{stats.errors++;c.todo.delete(url)}
   finally{c.ready=Date.now()+(control.fast?0:2400);c.busy=false}
 }
 async function flush(force){
   const batch=[];
   const write=async()=>{
     if(!batch.length)return;
     await save(batch);
     for(const {item}of batch){item.saved=true;hits.delete(item.id)}
     batch.length=0;
   };
   for(const [id,t] of hits){
     if(t.blocked)continue;
     const item=plan.people.get(id);
     if(!item||item.saved)continue;
     const v=t.ev.values;
     const site=plan.sites.get(item.domain);
     const linked=site.todo.has(v.reference)||site.todo.has(v.lab);
     if(!force&&Date.now()-t.at<(linked?900000:t.ev.method==="profile"?25000:180000))continue;
     batch.push({item,evidence:t.ev});
     if(batch.length===100)await write();
   }
   await write();
 }
 let nextSave=Date.now()+45000,nextCheck=Date.now()+150000,nextLog=Date.now()+60000;
 let round=0;
 while(!end()){
   const now=Date.now();
   if(now>=nextSave){await flush(false);nextSave=Date.now()+90000}
   if(now>=nextCheck){counters();await checkpoint(saveProgress(plan,stats,hits,read));nextCheck=Date.now()+240000}
   if(now>=nextLog){await log(counters());nextLog=Date.now()+300000}
   if(inflight.size>=6){await Promise.race(inflight);continue}
   const selected=choose(Date.now());
   if(selected){
     const task=processOne(selected).finally(()=>inflight.delete(task));
     inflight.add(task);
     // Spread discovery across the window. Linked personal pages and direct
     // evidence get the first opportunities and are not held behind broad links.
     let ms=650;
     if(selected.task.level===3||selected.task.level===2&&selected.task.depth>0){
       const open=status(plan).remainingTasks;
       ms=Math.min(16000,Math.max(800,Math.floor((until-Date.now()-90000)/Math.max(1,open))));
     }
     if(!control.fast)await pause(Math.min(ms,Math.max(1,until-Date.now())));
   }else{
     if(!inflight.size&&!status(plan).remainingTasks)break;
     if(inflight.size)await Promise.race([...inflight,pause(450)]);
     else await pause(Math.min(3000,Math.max(1,until-Date.now())));
   }
   if(++round%50===0&&stopped())break;
 }
 await Promise.all(inflight);
 if(!stopped())await flush(true);
 counters();
 if(control.live())await checkpoint(saveProgress(plan,stats,hits,read));
 return {stats:counters(),exhausted:!status(plan).remainingTasks};
}
async function report(db,ids,at,stats,final=false){
 const jobs=await records(db,groupKey);
 const checked=doneIds(jobs),s=summarizeRuns(jobs);
 if(s.verified!==checked.size||[...checked].some(id=>!ids.has(id)))throw Error("scope");
 let confirmed=0;
 if(final){
   const profiles=(await db.prepare("SELECT id,data FROM professor_people").all()).results;
   for(const row of profiles)if(checked.has(row.id)){
    const review=JSON.parse(row.data).academicReview;
    if(review?.url&&review.checkedAt>=at.start&&review.checkedAt<=at.until)confirmed++;
   }
   if(confirmed!==s.verified)throw Error("readback");
 }
 return {...at,...stats,targets:ids.size,verified:s.verified,updated:s.updated,prior:s.prior,
   fields:s.fields,days:s.days,methods:s.methods,conflict:s.held,remaining:ids.size-s.verified,...(final?{confirmed}:{})};
}
export async function launchWindow(db,state,env,info,closed,scanning){
 if(!env.PROFESSOR_TEN_HOUR_SEEDS||closed()||await get(db,windowKey+":complete"))return;
 const first=await get(db,windowKey);
 if(!first&&(Date.now()<Date.parse("2026-12-28T16:00:00Z")||Date.now()>=Date.parse("2026-12-29T16:00:00Z")))throw Error("clock");
 const lease=await reserve(db);
 if(!lease)return;
 try{
   const entries=entryPages(env.PROFESSOR_TEN_HOUR_SEEDS);
   const ids=await remainingIds(db);
   const history=await records(db,groupKey);
   const done=doneIds(history);
   const {index}=cohort(state);
   const items=[...index.values()].filter(it=>ids.get(it.id)===it.identity&&!done.has(it.id));
   const plan=newPlan(items,entries);
   const progress=await get(db,windowKey+":cursor");
   const at=await openWindow(db);
   const startInfo={...at,targets:ids.size,eligible:items.length,routed:plan.people.size,
      sites:plan.sites.size,entries:entries.length,resume:!!progress,verified:done.size};
   info("deep-start",startInfo);
   return {run:()=>executeWindow(db,info,ids,plan,at,progress,lease,closed,scanning)};
 }catch(e){await lease.release();throw e}
}
async function executeWindow(db,info,ids,plan,at,state,lease,closed,scanning){
 let lost=false,renewing=false;
 const live=()=>!lost&&lease.valid();
 const stopped=()=>closed()||!live();
 const beat=setInterval(async()=>{
   if(renewing||stopped())return;
   renewing=true;
   try{await lease.renew(Date.now())}catch{lost=true}finally{renewing=false}
 },45000);
 beat.unref();
 try{
   const save=async group=>{
     while(scanning()&&!stopped())await pause(2500);
     for(let i=0;i<3;i++){
       if(stopped())throw Error("lease");
       try{
        const r=await saveGroup(db,ids,group,label+randomUUID(),()=>{});
        info("deep-saved",{confirmed:r.verified,updated:r.updated,fields:r.fields,days:r.days});
        return;
       }catch(e){
         if(i===2||e.message==="readback"||e.message==="guard")throw e;
         await pause(4000);
       }
     }
   };
   const result=await runPlan(plan,{...at,state,live,stopped,save,
      checkpoint:s=>live()?put(db,windowKey+":cursor",s):undefined,
      log:async stats=>info("deep-progress",await report(db,ids,at,stats))});
   if(stopped())return;
   const final=await report(db,ids,at,{...result.stats,exhausted:result.exhausted,finished:Date.now()},true);
   await put(db,windowKey+":complete",JSON.stringify(final));
   info("deep-complete",final);
 }finally{clearInterval(beat);if(!lost)await lease.release()}
}
export function issue(e){return message(e)}
