import {readFile,writeFile,rename} from "node:fs/promises";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {acquireRefresh} from "./university-recovery.mjs";
import {inspectJob,finishJob,applyBatch,mailOutcome,auditMail} from "./faculty-refresh.mjs";
import {bridge} from "./faculty-refresh-bridge.mjs";
import {balance,paidEnd} from "./faculty-refresh-budget.mjs";
import {sources} from "./university-individual-search.mjs";
import {reader} from "./university-http.mjs";
import {discovery} from "./university-web.mjs";
import {mailCredential} from "./professor-credential.mjs";

const start=Date.parse("2027-01-01T09:10:00Z");
const sum=(a,b)=>{for(const [k,v] of Object.entries(b))if(typeof v==="number")a[k]=(a[k]||0)+v};
async function prepare(dir,lease,stop){
  const prior=JSON.parse(await readFile(join(dir,".individual-v1.json"),"utf8"));
  if(!lease.state||lease.state.data.started!==1798795223228||lease.state.data.jobs.length!==22241)throw Error("scope");
  const budget=await balance(dir,prior.report,stop,Date.now,Math.max(690,lease.state.data.holds||0));
  return {budget,data:lease.state.data};
}

export async function runRefresh({db,store,env,closed,info,busy}){
  if(closed()||Date.now()<start||Date.now()>=paidEnd||!env.RAILWAY_VOLUME_MOUNT_PATH||
     env.RAILWAY_SERVICE_ID!=="6698fe26-d4b6-4535-b3a1-ae908005cf70"||
     env.RAILWAY_ENVIRONMENT_ID!=="b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe"||
     env.RAILWAY_PROJECT_ID!=="f8bde49b-2021-4838-9812-bbca7f46d1cf")return;
  const dir=join(env.RAILWAY_VOLUME_MOUNT_PATH,"s-profile");
  const lease=await acquireRefresh(dir,start,paidEnd,closed);
  if(!lease)return;
  let failed=false,pending=Promise.resolve(),key;
  const stop=()=>failed||closed()||!lease.valid()||Date.now()>=paidEnd-60000;
  const {budget,data}=await prepare(dir,lease,stop);
  const {jobs,counts,results,totals,applied}=data;
  try{if(env.MAIL_AI_CIPHERTEXT||env.OPENAI_API_KEY)key=mailCredential(store,env).key}catch{}
  const web=discovery(key,{},stop,fetch,budget),academic=sources(stop),client=reader(stop,2500,true);
  const remote=bridge(env.FACULTY_REFRESH_KEY,stop);
  const mailReview=data.mailReview??={};
  // The 1,019 and 1,909 observations can each include out-of-order
  // completions. Cover both full boundary batches, separate from live totals.
  const mailAudit=data.mailAudit??={first:956,end:2036,checked:0,outcomes:{}};
  const report=()=>({started:data.started,at:Date.now(),sample:jobs.length,processed:data.cursor+results.size,
    remaining:jobs.length-data.cursor-results.size,...totals,applied,mailReview,mailAudit,
    workerEnabled:!!remote,paid:{meter:budget.metrics(),enabled:!!key&&budget.available("person"),held:budget.status.held,calls:budget.status.calls,
      capUsd:budget.status.cap/1e6,reservedUsd:budget.status.reserved/1e6}});
  function save(log=false){
    pending=pending.then(async()=>{
      if(failed)return;
      data.holds=Math.max(data.holds||0,budget.status.calls);
      await lease.save({data});
      if(log)info("faculty-refresh-progress",report());
    }).catch(()=>{failed=true});
    return pending;
  }
  await lease.save({data});
  info(lease.state?"faculty-refresh-resume":"faculty-refresh-start",{...report(),counts});
  let lastSave=Date.now();
  const timer=setInterval(()=>save(true),40000);
  // One read-only lane shares the existing campus rate limiter and checkpoint.
  // Never delay completion of the main queue or hold up the first batch.
  let stoppingAudit=false;
  const auditStop=()=>stoppingAudit||stop();
  async function audit(){
    while(!auditStop()&&data.cursor>=mailAudit.end&&mailAudit.first+mailAudit.checked<mailAudit.end){
      const j=jobs[mailAudit.first+mailAudit.checked];
      let reason;
      try{reason=await auditMail(j,client,budget.replay,auditStop)}
      catch{reason="error"}
      if(auditStop()||!reason)break;
      sum(mailAudit.outcomes,{[reason]:1});
      mailAudit.checked++;
      if(mailAudit.checked%10===0)await wait(500);
    }
  }
  const auditTask=jobs[mailAudit.first]?.domain?audit():Promise.resolve();
  try{
    while(data.cursor<jobs.length&&!stop()){
      let next=data.cursor;
      const end=Math.min(jobs.length,next+(next===0?6:next<50?50:180));
      let offline=false;
      if(remote){
        const todo=jobs.slice(data.cursor,end).filter((_,i)=>!results.has(data.cursor+i));
        try{await remote.prime(todo)}catch{offline=true;sum(totals,{workerFallbackBatches:1})}
      }
      async function worker(){
        while(!stop()&&next<end){
          const i=next++,job=jobs[i];
          if(results.has(i))continue;
          let r;
          try{
            let free;
            if(remote&&!offline){
              try{free=await remote.get(job)}
              catch{if(!stop())sum(totals,{workerFallback:1})}
            }
            r=free?await finishJob(job,free,client,web,budget,stop):
              await inspectJob(job,client,web,budget,stop,academic);
            r.worker=!!free;
          }
          catch{r={id:job.id,signature:job.signature,hits:[],error:true}}
          if(stop())return;
          results.set(i,r);
          if(r.mailOnPage)sum(mailReview,{[mailOutcome(r)]:1});
          const searched=r.named||r.paid==="ok";
          sum(totals,{searched:+!!searched,read:+!!r.read,paidOk:+(r.paid==="ok"),paidFailed:+(r.paid==="failed"),
            reusedPaid:+(r.paid==="recovered"),workerDone:+!!r.worker,mailOnPage:+!!r.mailOnPage,mailInBlock:+!!r.mailInBlock,
            hits:+!!r.hits.length,mailHits:+r.hits.some(h=>h.personal&&(h.address||h.exactMail)),
            manual:+!!r.manual,failed:+!!(r.error||!searched&&!r.read)});
          if(Date.now()-lastSave>=15000){lastSave=Date.now();await save()}
        }
      }
      await Promise.all(Array.from({length:5},worker));
      if(stop())break;
      const batch=jobs.slice(data.cursor,end).map((j,k)=>results.get(data.cursor+k));
      if(batch.some((r,k)=>!r||r.id!==jobs[data.cursor+k].id))throw Error("scope");
      await save();
      if(batch.some(r=>r.hits.length)){
        while(!stop()&&busy())await wait(2000);
        if(stop())break;
        const stats=await applyBatch(db,batch,stop);
        sum(applied,stats);sum(applied.fields,stats.fields);
      }
      data.cursor=end;
      results.clear();
      await save(true);
    }
  }finally{stoppingAudit=true;clearInterval(timer);await pending;await auditTask}
  if(stop()){
    if(closed())return;
    throw Error(failed?"checkpoint":"lease");
  }
  const summary={...report(),counts,final:true};
  const file=join(dir,".faculty-refresh-20270101.json");
  await writeFile(file+".tmp",JSON.stringify(summary),{mode:0o600});
  if(stop())throw Error("lease");
  await rename(file+".tmp",file);
  await lease.finish();
  info("faculty-refresh-finish",summary);
}
