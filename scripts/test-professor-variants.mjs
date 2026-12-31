import assert from "node:assert/strict";
import {mkdtempDisposable} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openStorage} from "../railway/storage.mjs";
import {snapshot,change,rollback} from "../railway/professor-store.mjs";
import {planVariants,verifyVariants,reviewVariants} from "../railway/professor-variants.mjs";
import {commitPlan} from "../railway/professor-consolidate.mjs";
const tmp=await mkdtempDisposable(join(tmpdir(),"variants-"));
const storage=await openStorage(tmp.path);
try{
 const db=storage.DB,store={professorEvidence:()=>[]};
 const entries=[];
 await change(db,await snapshot(db),{actor:"qa",action:"seed",reason:"test"},s=>{
   s.files.set("f",{id:"f",catalog:true,version:"v"});
   for(let n=1;n<=14;n++){
     const email="test"+String(n).padStart(2,"0")+"@example.ac.jp";
     const names=["例田 太郎","Taro Example"];
     entries.push([n,names[0],email,[...names]]);
     if(n===14)names.push("例田 次郎");
     names.forEach((name,k)=>{
       const id=n+"-"+k;
       s.people.set(id,{id,...(k===1&&{academicReview:{url:"https://example.ac.jp/",source:{},values:{}}})});
       s.sources.set(id,{id,name,email,school:"東京大学",professor:id,historical:true,catalog:true,file:"f",sheet:"s",modified:"",row:n*3+k});
     });
   }
   s.choices.set("q",{ids:["14-0","14-2"]});
   s.people.set("past",{id:"past",merged:"14-0"});
 });
 const state=await snapshot(db);
 await assert.rejects(reviewVariants(db,store,{role:"staff"},{},true),/权限/);
 const planned=planVariants(state,store,entries);
 assert.equal(planned.counts.archived,14);
 assert.equal(planned.counts.whole,13);
 assert.equal(planned.after.groups,1);
 assert.equal(planned.work.people.get("14-2"),state.people.get("14-2"));
 assert.equal(planned.work.people.get("past").merged,"14-1");
 assert.deepEqual(planned.work.choices.get("q").ids,["14-1","14-2"]);
 assert.throws(()=>planVariants(state,store,[[1,"Test",entries[0][2],["x","y"]]]),/姓名/);
 await commitPlan(db,state,store,"testing",planned,"qa");
 const actual=await snapshot(db);
 verifyVariants(actual,store,planned.counts);
 await rollback(db,actual,"qa","testing","test");
 assert.equal(actual.people.get("past").merged,"14-0");
 assert.deepEqual(actual.choices.get("q").ids,["14-0","14-2"]);
 console.log("Partial groups, protected peers, redirects, choices, readback and rollback passed");
}finally{storage.close();await tmp.remove()}
