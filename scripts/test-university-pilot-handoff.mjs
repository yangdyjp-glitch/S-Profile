import assert from "node:assert/strict";
import {mkdtemp,writeFile,utimes,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {acquireProof} from "../railway/university-recovery.mjs";
import {sealPrevious,closeAndPilot} from "../railway/university-pilot-handoff.mjs";
const real=Date.now,from=Date.parse("2026-12-29T20:04:00Z"),cutoff=Date.parse("2026-12-30T05:33:36Z");
const dir=await mkdtemp(join(tmpdir(),"test-faculty-close-"));
try{
  Date.now=()=>cutoff-180000;
  await closeAndPilot(null,null,{},()=>assert.fail(),()=>false,()=>true);
  const ids=new Map(),people=new Map(),journal=new Map();
  for(let i=0;i<25220;i++){
    const id="synthetic-"+i;
    if(i<15586)ids.set(id,"identity");
    people.set(id,i>=15586&&i<25217?{academicReview:{url:"https://example.ac.jp/"}}:{});
  }
  const db={
    prepare(sql){
      assert.match(sql,/^(INSERT INTO professor_runs|SELECT data FROM professor_runs)/);
      return {bind:(key,started,data)=>({key,data,all:async()=>({results:[]})})};
    },
    batch:async parts=>parts.map(({key,data})=>{
      assert.ok(key.includes(":manual-20261230:"));
      if(data)journal.set(key,data);
      return {results:[{data:journal.get(key)}]};
    })
  };
  const state={people,sources:new Map(),files:new Map()};
  const log=[];
  const args={dir,ids,db,state,eligible:()=>true,closed:()=>false,info:(event,body)=>log.push([event,body])};
  await writeFile(join(dir,".faculty-compare-20261229-recovery.done"),String(from-1000));
  const lease=await acquireProof(dir,from,cutoff,()=>false);
  const work={started:1798575263951,pages:47100,sites:new Set(["example.ac.jp"]),hits:new Map(),checked:new Map()};
  await lease.save({work,queue:[1,2,3],known:new Set()});
  const old=new Date(Date.now()-121000);
  for(const suffix of [".lock-0",".bin"])await utimes(join(dir,".faculty-proof-20261230-v1"+suffix),old,old);
  const result=await sealPrevious(args);
  assert.equal(result.readback,true);
  assert.equal(result.remaining,15586);
  assert.equal(result.remainingPages,3);
  assert.equal(result.exhausted,false);
  assert.equal(journal.size,104);
  assert.equal(log[0][1].unresolved,15586);
  assert.deepEqual(log.map(x=>x[0]),["followup-proof-manual","followup-proof-complete"]);
  assert.equal((await sealPrevious(args)).remaining,15586);
  assert.equal(log.length,2);
  assert.equal(await acquireProof(dir,from,cutoff,()=>false),undefined);
  console.log("PASS early close from checkpoint, manual batch readback, no profile writes, no restart");
}finally{
  Date.now=real;
  await rm(dir,{recursive:true,force:true});
}
