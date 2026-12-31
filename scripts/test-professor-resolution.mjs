import assert from "node:assert/strict";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStorage } from "../railway/storage.mjs";
import { snapshot,change,rollback } from "../railway/professor-store.mjs";
import { buildResolution,resolvePairs } from "../railway/professor-resolution.mjs";
import { commitPlan } from "../railway/professor-consolidate.mjs";
import { digest } from "../railway/professor-ai.mjs";

const tmp=await mkdtempDisposable(join(tmpdir(),"pair-resolution-"));
const storage=await openStorage(tmp.path);
try{
 const db=storage.DB,store={professorEvidence:()=>[]};
 const pairs=[],names=[],answers={},actor={id:"qa",role:"admin"};
 const review="pair-review:20261231:37:v1";
 const fixtures=Array.from({length:37},(_,i)=>[i+1,"例田 太郎","例田 太朗","例田 太郎"]);
 await change(db,await snapshot(db),{actor:"qa",action:"seed",reason:"test"},s=>{
   s.files.set("f",{id:"f",catalog:true,version:"v"});
   for(const [num,a,b,n] of fixtures){
     const email="test."+num+"@example.ac.jp",school="東京大学",ids=["a"+num,"b"+num];
     const cards=[a,b].map((name,j)=>{
       const id=ids[j];
       s.people.set(id,{id,...(!j&&{academicReview:{url:"https://example.ac.jp/",values:{},source:{}}})});
       s.sources.set(id,{id,name,email,school,professor:id,historical:true,catalog:true,file:"f",sheet:"s",modified:"",row:num*2+j,
         ...(j&&{restriction:"停止联系"})});
       return {name,school};
     });
     pairs.push({key:"k"+num,ids,cards,email});
     names.push(n);
     answers["k"+num]="same";
   }
   s.people.set("past",{id:"past",merged:"b1",addressArchive:true});
   s.choices.set("list",{ids:["a1","b1","b28"]});
 });
 const state=await snapshot(db);
 await assert.rejects(resolvePairs(db,store,{role:"staff"},{},true),/权限/);
 for(const [id,data] of [[review,{pairs}],[review+":decisions:"+digest(actor.id),answers]])
   await db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?)").bind(id,Date.now(),JSON.stringify(data)).run();
 await assert.rejects(resolvePairs(db,store,actor,{list:"invalid"},false),/名单/);
 assert.throws(()=>buildResolution(state,store,pairs,names,{...answers,k1:"different"}),/确认/);
 const plan=buildResolution(state,store,pairs,names,answers);
 assert.equal(plan.counts.archived,32);
 assert.deepEqual(plan.work.choices.get("list").ids,["a1","b28"]);
 assert.equal(plan.work.people.get("past").merged,"a1");
 for(let j=28;j<=32;j++)for(const id of ["a"+j,"b"+j]){
   assert.equal(plan.work.people.get(id),state.people.get(id));
   assert.equal(plan.work.sources.get(id),state.sources.get(id));
 }
 const batch=review+":resolved32";
 await commitPlan(db,state,store,batch,plan,actor.id);
 const actual=await snapshot(db);
 assert.equal(actual.people.get("b1").merged,"a1");
 assert.equal(actual.sources.get("b1").professor,"a1");
 await rollback(db,actual,"qa",batch,"test");
 assert.equal(actual.sources.get("b1").professor,"b1");
 assert.equal(actual.people.get("past").merged,"b1");
 console.log("Resolution, exclusions, redirects, readback and rollback passed");
}finally{storage.close();await tmp.remove()}
