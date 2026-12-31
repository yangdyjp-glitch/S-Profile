// Private, restartable, single-cohort academic search. Never writes the catalog.
import {readFile,writeFile,rename} from "node:fs/promises";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";
import {digest} from "./professor-ai.mjs";
import {acquireIndividual} from "./university-recovery.mjs";
import {scopeFor,discoverMissing} from "./university-four.mjs";
import {reader,campusForm} from "./university-http.mjs";
import {sources,examine,terms} from "./university-individual-search.mjs";
const start=Date.parse("2026-12-31T16:00:00Z"),cutoff=Date.parse("2027-01-08T16:00:00Z");
const expected={indexOnly:8931,linked:2254,unreadable:418,noRoute:159,matched:1623};
export function cohort({rows,report:r}){
  if(!r.final||!r.queueDrained||r.started!==1798725201210||r.at!==1798728152826||
      r.sample!==13385||r.unmatched!==11762||r.hits!==1623||rows.length!==r.sample||
      new Set(rows.map(x=>x.id)).size!==r.sample||rows.some(x=>!x.id))throw Error("scope");
  for(const [k,v] of Object.entries(expected))if(rows.filter(x=>x.scope===k).length!==v)throw Error("scope");
  return rows.filter(x=>x.scope!=="matched");
}
export function summary(rows){
  const count=fn=>rows.filter(fn).length;
  const hits=count(x=>x.scope==="matched"),confirmed=count(x=>x.grade==="S");
  const conflict=count(x=>x.reason==="conflict");
  return {processed:rows.length,remaining:11762-rows.length,searched:count(x=>x.queried),
    manual:count(x=>x.scope==="manual"),failed:count(x=>x.searchFailure),crossref:count(x=>x.crossref),
    wikidata:count(x=>x.wikidata),formRead:count(x=>x.formRead),campusRead:count(x=>x.read),
    leads:count(x=>x.leads.length),hits,confirmed,conflict,partial:hits-confirmed-conflict,
    changed:count(x=>x.reason==="changedOrRemoved"),written:0};
}
export async function runIndividual({load,store,env,closed,info}){
  if(closed()||Date.now()<start||Date.now()>=cutoff||!env.RAILWAY_VOLUME_MOUNT_PATH||
    env.RAILWAY_SERVICE_ID!=="6698fe26-d4b6-4535-b3a1-ae908005cf70"||
    env.RAILWAY_ENVIRONMENT_ID!=="b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe"||
    env.RAILWAY_PROJECT_ID!=="f8bde49b-2021-4838-9812-bbca7f46d1cf")return;
  const dir=join(env.RAILWAY_VOLUME_MOUNT_PATH,"s-profile");
  const lease=await acquireIndividual(dir,start,cutoff,closed);
  if(!lease)return;
  let aborted=false;
  const stop=()=>aborted||closed()||!lease.valid()||Date.now()>=cutoff-60000;
  const rows=cohort(JSON.parse(await readFile(join(dir,".faculty-four-v1.json"),"utf8")));
  const signature=digest(rows.map(x=>[x.id,x.name,x.school,x.faculty,x.mail,x.scope]));
  const results=lease.state?.results||new Map(),started=lease.state?.started||Date.now();
  if(lease.state&&lease.state.signature!==signature)throw Error("stale");
  const validIds=new Set(rows.map(x=>x.id));
  for(const [id,r] of results)if(!validIds.has(id)||r.id!==id)throw Error("scope");
  const state=await load();
  const ctx=scopeFor(state,store,[],[]);
  // Only use one unambiguous alternative from the same professor's existing,
  // active sources with the same institutional email. Never send that email out.
  const held=new Map(rows.filter(r=>!terms(r)).map(r=>[r.id,r]));
  const aliases=new Map();
  for(const s of state.sources.values()){
    const row=held.get(s.professor);
    if(!row||s.removed||s.unavailable||s.ambiguous||s.invalidEmail||state.files.get(s.file)?.issue)continue;
    const p=ctx.index.get(row.id);
    if(!p?.mailUnique||!p.campusMail||!row.mail||row.mail!==p.mail||row.name!==p.name||row.school!==p.rawSchool||
      row.mail!==String(s.email||"").trim().toLowerCase())continue;
    const alias=terms({name:s.name,school:row.school});
    if(!alias)continue;
    if(!aliases.has(row.id))aliases.set(row.id,new Map());
    aliases.get(row.id).set(alias.name,alias);
  }
  for(const [id,choices] of aliases)if(choices.size===1)ctx.index.get(id).searchAlias=choices.values().next().value;
  discoverMissing(ctx);
  const grouped=new Map();
  let usable=0,forms=0;
  for(const r of rows){
    const p=ctx.index.get(r.id),q=terms(r)||p?.searchAlias;
    if(q&&results.get(r.id)?.reason==="invalidQuery")results.delete(r.id);
    if(q)usable++;
    if(p)p.siteNames=ctx.sites.get(p.domain)?.names;
    if(q&&campusForm(p?.domain,q.name))forms++;
    const group=p?.domain||r.school;
    if(!grouped.has(group))grouped.set(group,[]);
    grouped.get(group).push(r);
  }
  // Rotate institutions and put direct university forms near the front.
  const order=[],groups=[...grouped.values()].sort((a,b)=>b.length-a.length);
  for(let i=0;order.length<rows.length;i++)for(const g of groups)if(g[i])order.push(g[i]);
  const withheld={missing:0,contact:0,placeholder:0,format:0};
  for(const r of held.values()){
    if(ctx.index.get(r.id)?.searchAlias)continue;
    const s=String(r.name||"");
    const why=!s||/姓名待核/.test(s)?"missing":/[@＠]|https?:/i.test(s)?"contact":/不明|未設定|待核|未確認|匿名|教務|事務|研究室|窓口|担当者/.test(s)?"placeholder":"format";
    withheld[why]++;
  }
  const path=join(dir,".individual-v1.json");
  let turn=0,dirty=true,pending=Promise.resolve(),failure;
  async function persist(final=false){
    if(!lease.valid())throw Error("lease");
    const part=Array.from(results.values());
    if(final&&part.length!==rows.length)throw Error("scope");
    const report={started,at:Date.now(),sample:rows.length,excluded:1623,usable,withheld,forms,pass:turn,final,
      ...summary(part)};
    report.complete=report.searched===rows.length;
    const saveReport=final||dirty;
    dirty=false;
    await lease.save({started,signature,results,turn});
    if(saveReport){
      const detail=part.map(x=>{
        const r=byId.get(x.id);
        return {...x,name:r.name,school:r.school,faculty:r.faculty};
      });
      const bytes=JSON.stringify({rows:detail,report});
      await writeFile(path+".tmp",bytes,{mode:0o600});
      if(!lease.valid())throw Error("lease");
      await rename(path+".tmp",path);
      if(final&&await readFile(path,"utf8")!==bytes)throw Error("journal");
      info(final?"individual-finish":!part.length?"individual-start":"individual-progress",report);
    }
  }
  const byId=new Map(rows.map(r=>[r.id,r]));
  const flush=()=>{
    pending=pending.then(()=>persist()).catch(e=>{aborted=true;failure=e});
    return pending;
  };
  await persist();
  const timer=setInterval(flush,45000);
  try{
    const service=sources(stop),client=reader(stop,2500,true);
    let blocked=0;
    for(turn=1;turn<=3&&!stop();turn++){
      const queue=order.filter(r=>{
        const value=results.get(r.id);
        return !value||value.searchFailure&&value.tries<3;
      });
      if(!queue.length)break;
      if(turn>1)await wait(310000);
      let cursor=0;
      const worker=async()=>{
        while(!stop()&&cursor<queue.length){
          if(blocked>=12)throw Error("source");
          const r=queue[cursor++],old=results.get(r.id);
          let value;
          try{value=await examine(r,ctx.index.get(r.id),client,service,stop)}
          catch{
            if(stop())return;
            value={id:r.id,number:r.number,original:r.scope,scope:"error",searchFailure:true,leads:[],attempts:[],reason:"processing"};
          }
          if(stop())return;
          blocked=value.searchFailure?blocked+1:value.queried?0:blocked;
          value.tries=(old?.tries||0)+1;
          if(old?.scope==="matched"&&value.scope!=="matched"){
            value={...old,tries:value.tries,queried:value.queried,searchFailure:value.searchFailure,
              crossref:value.crossref,wikidata:value.wikidata,leads:[...new Set([...old.leads,...value.leads])]};
          }
          results.set(r.id,value);dirty=true;
          if(results.size===1||results.size===5||results.size===20)await flush();
        }
      };
      await Promise.all(Array.from({length:5},worker));
    }
    clearInterval(timer);await pending;
    if(failure)throw failure;
    if(stop())return;
    await persist(true);
    await lease.finish();
  }finally{aborted=true;clearInterval(timer);await pending}
}
