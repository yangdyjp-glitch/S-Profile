import { inflateRawSync } from "node:zlib";
import { cohort, wave } from "./university-cohort.mjs";
import { remainingIds, windowKey } from "./university-window.mjs";
import { newPlan } from "./university-route.mjs";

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
export async function census(db,saved,env,info){
  if(Date.now()>=Date.parse("2026-12-30T16:00:00Z"))return;
  const id=campaign+":census",stored=await readRun(db,id);
  if(stored){
    const previous=JSON.parse(stored);
    assertScope(previous.targets===15586&&previous.stage===1);
    info("followup-census",{...previous,replayed:true});
    return previous;
  }
  if(!await readRun(db,windowKey+":complete")){
    info("followup-hold",{stage:1,reason:"missing-receipt"});
    return;
  }
  const started=Date.now();
  info("followup-start",{stage:1,started});
  const ids=await targetSet(db),base=cohort(saved);
  const plan=newPlan([...base.index.values()].filter(x=>ids.get(x.id)===x.identity),[]);
  const cursor=oldCursor(await readRun(db,windowKey+":cursor"));
  const result=classify(ids,base,plan,await groups(db,wave+":first:"),cursor);
  result.priority=priority(plan,cursor);
  result.started=started;
  result.total=saved.people.size;
  result.verifiedBefore=[...saved.people.values()].filter(p=>!p.merged&&p.academicReview?.url).length;
  assertScope(Object.values(result.routes).reduce((a,b)=>a+b,0)===15586);
  result.finished=Date.now();
  const data=JSON.stringify(result);
  await db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,0,?) ON CONFLICT(id) DO NOTHING").bind(id,data).run();
  const receipt=JSON.parse(await readRun(db,id));
  info("followup-census",receipt);
  return receipt;
}
