// Explicit call only. No import-time launch or professor writes.
import {join} from "node:path";
import {writeFile,readFile} from "node:fs/promises";
import {campaign,groups,targetSet} from "./university-census.mjs";
import {cohort} from "./university-cohort.mjs";
import {receipts,inspectLibrary} from "./university-proof-sync.mjs";
import {selectPilot} from "./university-pilot-input.mjs";
import {review500,reviewDuration,runPilot} from "./university-pilot.mjs";
import {entryPages} from "./university-route.mjs";
import {directories} from "./university-public-index.mjs";
import {reader} from "./university-http.mjs";
import {publicationAudit} from "./professor-publication.mjs";

export async function reviewBatch500({db,state,env,info,closed,eligible,store,openAt,expireAt}){
  if(closed()||env.RAILWAY_ENVIRONMENT_ID!=="b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe"||
    env.RAILWAY_SERVICE_ID!=="6698fe26-d4b6-4535-b3a1-ae908005cf70"||
    (env.RAILWAY_PROJECT_ID&&env.RAILWAY_PROJECT_ID!=="f8bde49b-2021-4838-9812-bbca7f46d1cf")||
    !env.RAILWAY_VOLUME_MOUNT_PATH||!Number.isSafeInteger(openAt)||!Number.isSafeInteger(expireAt)||
    Date.now()<openAt||Date.now()>=expireAt)return;
  const dir=join(env.RAILWAY_VOLUME_MOUNT_PATH,"s-profile");
  const start=Date.now(),until=start+reviewDuration;
  let finished=false;
  const stop=()=>closed()||finished||Date.now()>=until-30000;
  const path=join(dir,".faculty-500-20261230.once");
  const original=Number(await readFile(join(dir,".faculty-proof-20261230-v1.done"),"utf8"));
  if(!(original>0&&original<start))throw Error("previous");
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
  if(stop()||Date.now()>=expireAt)return;
  try{await writeFile(path,String(start),{flag:"wx",mode:0o600})}
  catch(e){if(e.code==="EEXIST")return;throw e}
  const client=reader(stop,3000);
  info("review500-start",{started:start,until,sample:500,readOnly:true,groups:Object.fromEntries(Object.keys(review500).map(k=>[k,people.filter(p=>p.stratum===k).length]))});
  try{
    const report=await runPilot({people,started:start,read:client.read,entries,closed,plan:review500,
      progress:x=>info("review500-progress",x)});
    info("review500-finish",report);
    return report;
  }finally{finished=true}
}
