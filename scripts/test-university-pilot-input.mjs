import assert from "node:assert/strict";
import {cohort,wave} from "../railway/university-cohort.mjs";
import {windowKey} from "../railway/university-window.mjs";
import {campaign} from "../railway/university-census.mjs";
import {preparePilot} from "../railway/university-pilot-input.mjs";
import {quotas} from "../railway/university-pilot.mjs";
const people=new Map(),sources=new Map(),manual=[];
for(let i=0;i<15586;i++){
  const id="p"+i;
  if(i<3){people.set(id,{academicReview:{url:"https://example.ac.jp/test"}});continue}
  people.set(id,{id,edits:{}});
  if(i<=203){
    const name="Tester "+(i>=124&&i<=163?"Shared":i);
    sources.set(id,{id,professor:id,catalog:true,school:"Sample University",faculty:"Engineering",
      email:id+"@example.ac.jp",name,reference:i<=83?"https://example.ac.jp/"+id:"",modified:"2026-12-28",sheet:"",file:"a",row:i});
  }
  manual.push([id,i<=43?"insufficient":i<=123?"noMatch":i<=163?"sameName":"restricted",[]]);
}
const state={people,sources,files:new Map()};
const {index}=cohort(state);
const original=Array.from({length:22629},(_,i)=>["p"+i,index.get("p"+i)?.identity??"missing"]);
const finished=original.slice(15586).map(([id])=>[id,"verified"]);
const data=new Map([[wave,original],[windowKey+":complete",{start:1798479199062,until:1798515199062,confirmed:1928,verified:1928,remaining:15586}]]);
const batches=new Map([[wave+":first:%",[{outcome:finished.slice(0,5115)}]],[windowKey+":group:%",[{outcome:finished.slice(5115)}]],[campaign+":manual-20261230:%",Array.from({length:104},(_,i)=>manual.slice(i*150,(i+1)*150))]]);
const db={prepare(sql){
 assert.match(sql,/^SELECT data FROM professor_runs/);
 return {bind:key=>({first:async()=>({data:JSON.stringify(data.get(key))}),all:async()=>({results:(batches.get(key)||[]).map(x=>({data:JSON.stringify(x)}))})})};
}};
const receipt={consistent:true,readback:true,targetPresent:15586,cutoff:1798608816000,finished:1798608132321,targetVerified:3,confirmed:3,remaining:15583};
const now=Date.now;
try{
 Date.now=()=>1798608300000;
 const group=await preparePilot(db,state,receipt,Date.now());
 assert.equal(group.length,100);
 assert.equal(new Set(group.map(p=>p.id)).size,100);
 for(const [k,n] of Object.entries(quotas))assert.equal(group.filter(p=>p.stratum===k).length,n);
 assert.ok(group.every(p=>!["p0","p1","p2"].includes(p.id)));
 people.delete("p4");
 await assert.rejects(preparePilot(db,state,receipt,Date.now()),/missing/);
 console.log("PASS end-to-end preflight, 15586 keys, 104 receipt batches, 3 excluded, 100 sampled, missing guard intact");
}finally{Date.now=now}
