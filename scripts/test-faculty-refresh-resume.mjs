// Exercise the original binary checkpoint format on an isolated local volume.
// No external services, database or real records are used.
import assert from "node:assert/strict";
import {join} from "node:path";
import {mkdtempDisposable,mkdir,writeFile,utimes,readFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {digest} from "../railway/professor-ai.mjs";
import {runRefresh} from "../railway/faculty-refresh-run.mjs";
import {acquireRefresh} from "../railway/university-recovery.mjs";
import {paidEnd} from "../railway/faculty-refresh-budget.mjs";
const root=await mkdtempDisposable(join(tmpdir(),"refresh-resume-"));
const dir=join(root.path,"s-profile");
const realNow=Date.now,realFetch=globalThis.fetch;
const start=Date.parse("2027-01-01T09:10:00Z");
Date.now=()=>start+5*3600000;
const env={RAILWAY_VOLUME_MOUNT_PATH:root.path,RAILWAY_SERVICE_ID:"6698fe26-d4b6-4535-b3a1-ae908005cf70",
 RAILWAY_ENVIRONMENT_ID:"b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe",RAILWAY_PROJECT_ID:"f8bde49b-2021-4838-9812-bbca7f46d1cf",
 FACULTY_REFRESH_KEY:"test".repeat(16)};
const logs=[],info=(kind,r)=>logs.push([kind,r]);
const run=()=>runRefresh({env,info,closed:()=>false,busy:()=>false});
try{
  const cost=join(dir,".faculty-refresh-20270101-cost");
  await mkdir(cost,{recursive:true});
  for(let i=0;i<690;i++)await writeFile(join(cost,String(i)),digest(["person","prior-"+i]));
  await writeFile(join(dir,".individual-v1.json"),JSON.stringify({report:{started:1798744922987,sample:11762,spend:{active:false}}}));
  const lease=await acquireRefresh(dir,start,paidEnd,()=>false);
  const data={started:1798795223228,counts:{manual:75},jobs:Array.from({length:22241},(_,i)=>({id:"fixture-"+i,
    signature:"s"+i,ambiguous:true,links:[],gaps:[],name:"山田 太郎",school:"東京大学"})),
    cursor:22239,results:new Map([[22239,{id:"fixture-22239",hits:[]}]]),totals:{searched:22240,paidOk:662},applied:{updated:0,fields:{}}};
  await lease.save({data});
  const expired=new Date(Date.now()-200000);
  await utimes(join(dir,".faculty-refresh-20270101.lock-0"),expired,expired);
  const last=data.jobs.at(-1);
  let requests=0;
  globalThis.fetch=async(url,opts)=>{
    assert.equal(url,"http://faculty-refresh.railway.internal:8787/free");
    requests++;
    const {jobs}=JSON.parse(opts.body);
    if(jobs){assert.deepEqual(jobs,[last]);return Response.json({queued:1})}
    return Response.json({result:{id:last.id,signature:last.signature,named:true,hits:[],manual:true}});
  };
  await run();
  assert.equal(requests,2);
  assert.equal(logs[0][0],"faculty-refresh-resume");
  assert.equal(logs[0][1].processed,22240);
  const summary=JSON.parse(await readFile(join(dir,".faculty-refresh-20270101.json"),"utf8"));
  assert.equal(summary.processed,22241);
  assert.equal(summary.searched,22241);
  assert.equal(summary.workerDone,1);
  assert.equal(summary.paid.reservedUsd,13.8);
  assert.equal(summary.paid.capUsd,45);
  assert.equal(summary.paid.held,false);
  assert.equal(summary.paid.meter.unknown,690);
  await run();
  assert.equal(requests,2);
}finally{
  globalThis.fetch=realFetch;Date.now=realNow;
  await root.remove();
}
console.log("Encrypted prior checkpoint resumes exactly once, preserving holds and per-job results");
