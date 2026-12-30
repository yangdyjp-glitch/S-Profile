// Early close for the December campaign, followed by a single read-only pilot.
// This entry point never launches a previous crawler or commits a professor record.
import {join} from "node:path";
import {readFile,writeFile,stat} from "node:fs/promises";
import {cohort} from "./university-cohort.mjs";
import {newPlan} from "./university-route.mjs";
import {targetSet,assertScope} from "./university-census.mjs";
import {inspectLibrary,receipts,manualReview} from "./university-proof-sync.mjs";
import {acquireProof} from "./university-recovery.mjs";
import {pilotOnce} from "./university-pilot-input.mjs";

const start=Date.parse("2026-12-29T20:04:00Z");
const cutoff=Date.parse("2026-12-30T05:33:36Z");
const permitted=env=>env.RAILWAY_ENVIRONMENT_ID==="b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe"&&
  env.RAILWAY_SERVICE_ID==="6698fe26-d4b6-4535-b3a1-ae908005cf70"&&
  (!env.RAILWAY_PROJECT_ID||env.RAILWAY_PROJECT_ID==="f8bde49b-2021-4838-9812-bbca7f46d1cf")&&
  !!env.RAILWAY_VOLUME_MOUNT_PATH;
const safe=e=>/^(scope|shutdown|stale|unfinished|missing|deadline|lease|readback|checkpoint|missing-receipt|seeds|incomplete|insufficient-[A-Za-z]+)$/.test(e?.message)?e.message:"processing";

export async function sealPrevious({dir,db,state,ids,closed,eligible,info}){
  const audit=inspectLibrary(state,ids,eligible);
  const proof=await receipts(db,ids,state);
  assertScope(ids.size===15586&&audit.consistent&&audit.targetVerified===proof.done.size&&audit.verifiedInLibrary>=9631);
  const totals={...audit,confirmed:proof.done.size,updated:proof.updated,fields:proof.fields,cutoff,readback:true};
  const marker=join(dir,".faculty-proof-20261230-v1");
  let finished;
  try{finished=Number(await readFile(marker+".done","utf8"))}
  catch(e){if(e.code!=="ENOENT")throw e}
  if(finished){
    assertScope(finished>=start&&finished<=Date.now());
    return {...totals,finished};
  }
  const checkpointAt=Math.trunc((await stat(marker+".bin")).mtimeMs);
  assertScope(checkpointAt>=start&&checkpointAt<=Date.now()+1000);
  const lease=await acquireProof(dir,start,cutoff,closed);
  if(!lease?.state||closed()||!lease.valid())throw Error("checkpoint");
  const {work,queue}=lease.state;
  assertScope(work.started===1798575263951&&work.pages>=46898&&work.sites instanceof Set&&
    work.hits instanceof Map&&work.checked instanceof Map&&Array.isArray(queue));
  const index=cohort(state).index;
  const plan=newPlan([...index.values()].filter(p=>ids.get(p.id)===p.identity),[]);
  // Only the original job's review receipts are finalized. No outstanding search or save is resumed.
  const manual=await manualReview(db,ids,state,plan,work,()=>!closed()&&lease.valid());
  if(manual.unresolved!==audit.remaining||Object.values(manual.counts).reduce((a,b)=>a+b,0)!==audit.remaining)throw Error("readback");
  const report={...totals,started:work.started,checkpointAt,at:checkpointAt,
    attempts:work.attempts,pages:work.pages,requests:work.requests,denied:work.denied,
    failed:work.failed,errors:work.errors,duplicates:work.duplicates,sites:work.sites.size,
    remainingPages:queue.length,candidates:work.hits.size,earlyClose:true,exhausted:queue.length===0};
  if(closed()||!lease.valid())throw Error("shutdown");
  await lease.finish();
  report.finished=Date.now();
  info("followup-proof-manual",manual);
  info("followup-proof-complete",report);
  return report;
}

export async function closeAndPilot(db,state,env,info,closed,eligible){
  if(!permitted(env)||closed()||Date.now()<Date.parse("2026-12-30T05:16:00Z")||Date.now()>=cutoff)return;
  const dir=join(env.RAILWAY_VOLUME_MOUNT_PATH,"s-profile");
  let stage="followup-proof";
  try{
    // Only the preflight which stopped before the first network request may be corrected.
    stage="pilot";
    const previous=Number(await readFile(join(dir,".faculty-pilot-100-20261230.once"),"utf8"));
    const sealed=Number(await readFile(join(dir,".faculty-proof-20261230-v1.done"),"utf8"));
    assertScope(previous>=1798608132200&&previous<=1798608132410&&sealed<=previous&&sealed>=1798608130000);
    const ids=await targetSet(db);
    const receipt=await sealPrevious({dir,db,state,ids,closed,eligible,info});
    if(closed()||Date.now()>=cutoff)throw Error("shutdown");
    try{await writeFile(join(dir,".faculty-pilot-100-20261230.ready"),String(Date.now()),{flag:"wx",mode:0o600})}
    catch(e){if(e.code==="EEXIST")return;throw e}
    await pilotOnce({db,state,receipt,seeds:env.PROFESSOR_TEN_HOUR_SEEDS,closed,info});
  }catch(e){info(stage+"-hold",{reason:safe(e),at:Date.now()})}
}
