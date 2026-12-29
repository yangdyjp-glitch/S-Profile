import assert from "node:assert/strict";
import {mkdtemp,readFile,rm,utimes} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {claim,context,queue,recoveryLink,scan,start,ends,cutoff} from "../railway/university-compare.mjs";
import {acquire,pack,restore} from "../railway/university-recovery.mjs";

assert.equal(ends[2], Date.parse("2026-12-29T13:33:36Z"));
assert.equal(ends[3], Date.parse("2026-12-29T15:33:36Z"));
assert.equal(cutoff,Date.parse("2026-12-30T05:33:36Z"));
const d="example.ac.jp",root="https://www."+d+"/",deferred="https://rdb."+d+"/search";
const it={id:"fixture123",name:"Sample Name",domain:d,unique:true,school:"sample",mail:"fixture@example.ac.jp",urls:[]};
const pending=Array.from({length:450},(_,i)=>[d,{url:root+"staff/"+i,depth:1,linked:[]}]);
const fresh=()=>context([it],pending,[deferred]);
const dir=await mkdtemp(join(tmpdir(),"read-only-recovery-"));
const prefix=join(dir,".faculty-compare-20261229-recovery");
const end=Date.now()+600000;
const acquireJob=()=>acquire(dir,start,end,()=>false);
try{
  await assert.rejects(acquireJob());
  await claim(dir,start+42);
  const marker=join(dir,".faculty-compare-20261229-v1");
  const old=await readFile(marker);
  // Fixture lifetime is independent of the production deadline.
  const {writeFile}=await import("node:fs/promises");
  await writeFile(marker,JSON.stringify({...JSON.parse(old),cutoff:end}));
  const job=await acquireJob();
  assert.ok(job.valid());
  const s=fresh();
  s.recovery={focus:[d]};
  assert.equal(queue(s,2),11);
  const c=s.plan.sites.get(d);
  assert.ok(!c.todo.has(root+"staff/0")&&c.todo.has(root+"staff/449")&&c.todo.has(deferred));
  for(let n=0;n<500;n++)recoveryLink(s,root+n);
  assert.equal(s.overlap.size,200);
  assert.ok(recoveryLink(s,deferred));
  c.todo.delete(root+"staff/449");s.seen.add(root+"staff/449");s.attempted.add(root+"staff/449");
  s.totalPages=1;
  const a={initial:11,stats:{attempts:1,pages:1,errors:0,possibleRepeatPages:1},sites:new Set([d]),before:0,started:Date.now(),network:{requests:1,denied:0,failed:0}};
  await job.save(pack(s,2,[],a));
  assert.ok(!(await readFile(prefix+".bin")).includes(Buffer.from(d)));
  await utimes(prefix+".lock-0",1,1);
  const resumed=await acquireJob(),next=fresh();
  restore(next,resumed.state);
  next.recovery={active:resumed.state.active,save:resumed.save,summary:[],focus:[d]};
  const hits=[],logs=[];
  const stats={requests:0,denied:0,failed:0};
  const r=await scan(next,2,{stats,read:async url=>{
    hits.push(url);stats.requests++;return {url,html:"<title>Faculty Directory</title>"}
  }},(ev,p)=>logs.push([ev,p]),()=>false,end,true);
  assert.equal(r.pages,11);assert.equal(r.requests,11);assert.equal(r.pagesTotal,11);
  assert.equal(r.deferredHostPages,1);assert.equal(r.possibleRepeatPages,10);
  assert.equal(r.confirmed+r.written+r.updated,0);
  assert.equal(logs[0][0],"followup-resume");
  assert.ok(!JSON.stringify(logs).includes(d));
  assert.equal(hits.length,10);
  assert.ok(!hits.includes(root+"staff/449"));
  await resumed.finish();
  assert.equal(await acquireJob(),undefined);
  await assert.rejects(readFile(prefix+".key"));
  await assert.rejects(readFile(prefix+".bin"));
  console.log("PASS recovery, locked scope, queue cap, encrypted progress, deduplication, lifetime and cleanup");
}finally{await rm(dir,{recursive:true,force:true})}
