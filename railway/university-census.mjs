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
export async function census(db,saved,env,info){
  if(!env.PROFESSOR_TEN_HOUR_SEEDS||env.PROFESSOR_UNIVERSITY_WAVE!=="20261228-22629"||
     Date.now()>=Date.parse("2026-12-30T16:00:00Z")||await readRun(db,campaign+":census")||!await readRun(db,windowKey+":complete"))return;
  const ids=await targetSet(db),base=cohort(saved);
  const plan=newPlan([...base.index.values()].filter(x=>ids.get(x.id)===x.identity),[]);
  const result=classify(ids,base,plan,await groups(db,wave+":first:"),oldCursor(await readRun(db,windowKey+":cursor")));
  result.started=Date.now();
  result.total=saved.people.size;
  result.verifiedBefore=[...saved.people.values()].filter(p=>!p.merged&&p.academicReview?.url).length;
  const id=campaign+":census",data=JSON.stringify(result);
  await db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,0,?) ON CONFLICT(id) DO NOTHING").bind(id,data).run();
  info("followup-census",JSON.parse(await readRun(db,id)));
}
