import { inflateRawSync } from "node:zlib";
import { wave } from "./university-cohort.mjs";
import { remainingIds, windowKey } from "./university-window.mjs";
import { catalogEmail } from "./professor-catalog.mjs";

export const campaign = wave + ":followup-15586-v1";
export const readRun = async (db,id) => (await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(id).first())?.data;
export const groups = async (db,prefix) => (await db.prepare("SELECT data FROM professor_runs WHERE id LIKE ?").bind(prefix+"%").all()).results.map(r=>JSON.parse(r.data));
export const assertScope = ok => { if(!ok)throw Error("scope") };
export function oldCursor(raw) {
  return JSON.parse(inflateRawSync(Buffer.from(raw,"base64"),{maxOutputLength:48000000}).toString());
}
export async function targetSet(db){
  const previous=JSON.parse(await readRun(db,windowKey+":complete")||"null");
  assertScope(previous?.start===1798479199062 && previous.until===1798515199062 && previous.confirmed===1928 && previous.verified===1928 && previous.remaining===15586);
  const ids=await remainingIds(db);
  for(const g of await groups(db,windowKey+":group:")){
    for(const [id,reason] of g.outcome)if(reason==="verified")assertScope(ids.delete(id));
  }
  assertScope(ids.size===15586);
  return ids;
}
export function classify(ids,base,plan,history,progress){
  const prior={},routes={},count=(m,k)=>m[k]=(m[k]||0)+1;
  const reasons=new Map(),read=new Set(progress.read),blocked=new Set(progress.hits.filter(([,h])=>h.blocked).map(([id])=>id));
  for(const g of history)for(const [id,why] of g.outcome){
    if(!ids.has(id))continue;
    assertScope(["ambiguous","unreachable","notConfirmed","noCampus","noDirectoryMatch"].includes(why)&&!reasons.has(id));
    reasons.set(id,why);count(prior,why);
  }
  assertScope(reasons.size===ids.size);
  let withLinks=0,linkedRead=0,ambiguous=0,previousReview=0;
  const byCampus=new Map();
  for(const [id,key]of ids){
    const row=base.index.get(id),item=plan.people.get(id);
    if(!row||key!==row.identity){count(routes,"changedOrExcluded");continue}
    if(row.urls.length)withLinks++;
    if(row.prior)previousReview++;
    if(read.has(id))linkedRead++;
    if(!row.unique)ambiguous++;
    if(item)byCampus.set(item.domain,(byCampus.get(item.domain)||0)+1);
    count(routes,!item?"noRoute":blocked.has(id)?"conflictingLinks":!item.unique?"sameName":read.has(id)?"linkedPageRead":item.urls.length?"linkNeedsReview":"directoryNeeded");
  }
  const top=[...byCampus].filter(([d,n])=>n>=25&&/^[a-z0-9.-]+\.(ac\.jp|jp)$/.test(d)).sort((a,b)=>b[1]-a[1]).slice(0,15);
  return {stage:1,targets:ids.size,prior,routes,withLinks,linkedRead,ambiguous,previousReview,campuses:byCampus.size,top,queuedPages:progress.pending.length};
}
// Prepare the campus order from tasks that are still pending. No network I/O.
export function priority(plan,progress){
  const counts=new Map(),seen=new Set();
  let pending=0;
  for(const [domain,t] of progress.pending){
    const c=plan.sites.get(domain);
    if(!c||!t?.url||seen.has(t.url))continue;
    const eligible=!t.linked?.length||t.linked.some(n=>c.names.has(n));
    if(!eligible)continue;
    seen.add(t.url);pending++;
    counts.set(domain,(counts.get(domain)||0)+1);
  }
  const schools=[...plan.sites.values()].filter(c=>counts.has(c.domain))
    .sort((a,b)=>b.count-a.count||a.domain.localeCompare(b.domain));
  const focus=schools.filter(c=>c.count>=25&&/^[a-z0-9.-]+\.jp$/.test(c.domain)).slice(0,15);
  return {pending,schools:schools.length,focus:focus.map(c=>[c.domain,c.count,counts.get(c.domain)])};
}

// Stage one is sealed. Missing evidence must never trigger a new census or a DB write.
let comparisonChecked=false;
const eligible=s=>!!(s.catalog&&s.school&&s.faculty&&s.email&&catalogEmail(s.email)===s.email&&s.name);
export async function census(db,saved,env,info){
  if(Date.now()>=Date.parse("2026-12-30T05:33:36Z"))return;
  const stored=await readRun(db,campaign+":census");
  if(!stored){
    info("followup-hold",{stage:1,reason:"missing-receipt",readOnly:true});
    return;
  }
  const previous=JSON.parse(stored);
  assertScope(previous.targets===15586&&previous.stage===1);
  info("followup-census",{...previous,replayed:true});
  if(!comparisonChecked&&env.RAILWAY_ENVIRONMENT_ID&&saved){
    comparisonChecked=true;
    let closed=false;
    const stop=()=>{closed=true};
    try{
      const {closeAndPilot}=await import("./university-pilot-handoff.mjs");
      if(process.listenerCount("SIGTERM"))process.once("SIGTERM",stop);
      if(process.listenerCount("SIGINT"))process.once("SIGINT",stop);
      void closeAndPilot(db,saved,env,info,()=>closed,eligible).catch(()=>info("pilot-hold",{reason:"setup"}));
    }catch(e){
      info("followup-proof-hold",{reason:["query","scope","claim","seeds","missing-receipt","checkpoint","readback"].includes(e.message)?e.message:"setup"});
    }
  }
  return previous;
}
