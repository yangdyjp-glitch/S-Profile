// Explicit call only. No import-time launch or professor writes.
import {join} from "node:path";
import {writeFile,readFile} from "node:fs/promises";
import {campaign,groups,targetSet} from "./university-census.mjs";
import {cohort} from "./university-cohort.mjs";
import {receipts,inspectLibrary} from "./university-proof-sync.mjs";
import {selectPilot} from "./university-pilot-input.mjs";
import {review500,reviewDuration} from "./university-pilot.mjs";
import {entryPages} from "./university-route.mjs";
import {directories} from "./university-public-index.mjs";
import {reader} from "./university-http.mjs";
import {acquireDetails} from "./university-recovery.mjs";
import {checkDetails,saveDetails,readDetails} from "./university-review-detail.mjs";
import {publicationAudit} from "./professor-publication.mjs";

export async function reviewBatch500({db,state,env,info,closed,eligible,store,openAt,expireAt}){
  if(closed()||env.RAILWAY_ENVIRONMENT_ID!=="b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe"||
    env.RAILWAY_SERVICE_ID!=="6698fe26-d4b6-4535-b3a1-ae908005cf70"||
    (env.RAILWAY_PROJECT_ID&&env.RAILWAY_PROJECT_ID!=="f8bde49b-2021-4838-9812-bbca7f46d1cf")||
    !env.RAILWAY_VOLUME_MOUNT_PATH||!Number.isSafeInteger(openAt)||!Number.isSafeInteger(expireAt)||
    Date.now()<openAt||Date.now()>=expireAt+reviewDuration)return;
  const dir=join(env.RAILWAY_VOLUME_MOUNT_PATH,"s-profile");
  const path=join(dir,".faculty-check-v2-20261230.once");
  const previous=Number(await readFile(join(dir,".faculty-500-20261230.once"),"utf8"));
  if(previous!==1798628411794||previous>=Date.now())throw Error("previous");
  const original=Number(await readFile(join(dir,".faculty-proof-20261230-v1.done"),"utf8"));
  if(!(original>0&&original<previous))throw Error("previous");
  let start;
  try{start=Number(await readFile(path,"utf8"))}
  catch(e){
    if(e.code!=="ENOENT")throw e;
    start=Date.now();if(start>=expireAt)return;
    try{await writeFile(path,String(start),{flag:"wx",mode:0o600})}
    catch(err){if(err.code==="EEXIST")return;throw err}
  }
  if(!Number.isSafeInteger(start)||start<openAt||start>=expireAt)throw Error("scope");
  const until=start+reviewDuration;
  if(Date.now()>=until-30000||closed())return;
  const lease=await acquireDetails(dir,start,until,closed);
  if(!lease||closed())return;
  const restored=await readDetails(dir);
  if(restored?.report.final)return;
  let finished=false;
  const halted=()=>closed()||finished||!lease.valid();
  const stop=()=>halted()||Date.now()>=until-30000;
  const ids=await targetSet(db);
  const audit=inspectLibrary(state,ids,eligible);
  const proof=await receipts(db,ids,state);
  if(!audit.consistent||proof.done.size!==audit.targetVerified||ids.size!==15586)throw Error("readback");
  const published=publicationAudit(state,store);
  if(published.verified!==audit.verifiedInLibrary)throw Error("publication");
  info("formal-readback",{...published,keywords:audit.keywords,invalidSources:audit.invalidSources});
  const manual=(await groups(db,campaign+":manual-20261230:")).flat();
  const people=selectPilot(ids,manual,cohort(state).index,state.sources.values(),proof.done,review500);
  if(people.length!==500||people.some(p=>state.people.get(p.id)?.academicReview?.url))throw Error("sample");
  const entries=[...new Set([...directories,...entryPages(env.PROFESSOR_TEN_HOUR_SEEDS)])];
  if(stop())return;
  const ordered=people.map(p=>p.id);
  const ensureOrder=lease.state?.ordered;
  if(ensureOrder&&JSON.stringify(ensureOrder)!==JSON.stringify(ordered))throw Error("stale");
  let heartbeat=Promise.resolve();
  const renew=()=>heartbeat=heartbeat.then(()=>lease.save({ordered}));
  await renew();
  const timer=setInterval(()=>void renew().catch(()=>{finished=true}),30000);
  const client=reader(stop,3000,true);
  info(restored?"check500-resume":"check500-start",{started:start,until,sample:500,readOnly:true,
    restored:restored?.rows.length||0,groups:Object.fromEntries(Object.keys(review500).map(k=>[k,people.filter(p=>p.stratum===k).length]))});
  try{
    const report=await checkDetails({people,started:start,read:client.read,entries,closed:halted,restored,
      save:data=>{if(halted())throw Error("lease");return saveDetails(dir,data)},
      progress:x=>info("check500-progress",x)});
    clearInterval(timer);await heartbeat;
    await lease.finish();
    info("check500-finish",report);
    return report;
  }finally{clearInterval(timer);finished=true}
}
