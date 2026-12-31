import assert from "node:assert/strict";
import {planShared,verifyShared,sharedRequest} from "../railway/professor-shared-review.mjs";
import {mkdtempDisposable} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openStorage} from "../railway/storage.mjs";
import {snapshot,change,rollback} from "../railway/professor-store.mjs";
const tmp=await mkdtempDisposable(join(tmpdir(),"shared-"));
const storage=await openStorage(tmp.path);
try{
 const db=storage.DB,store={professorEvidence:()=>[]};
 await assert.rejects(sharedRequest(db,store,{role:"staff"},{},true),/管理员/);
 const boxes=["dept","other","new","taken"].map(v=>v+"@example.ac.jp");
 await change(db,await snapshot(db),{actor:"qa",action:"seed",reason:"test"},s=>{
   s.files.set("f",{id:"f",catalog:true,version:"v"});
   for(const [id,name,i] of [["a","甲田 一郎",0],["b","乙山 二郎",0],["c","丙田 太郎",0],
    ["d","甲田一郎",1],["e","表頭",1],["f","丁野 三郎",1],["g","甲野 五郎",3]]){
     s.people.set(id,{id,...(id==="e"&&{academicReview:{url:"https://example.org",values:{}}})});
     s.sources.set(id,{id,name,email:boxes[i],school:"示例大学",professor:id,historical:true,catalog:true,file:"f",sheet:"s",modified:"",row:2});
   }
 });
 const s=await snapshot(db),items=[[1,"甲田一郎",2],[2,"表頭"],[2,"丁野三郎",boxes[3]],[1,"*",boxes[2]]];
 const {work,report}=planShared(s,store,boxes,items);
 assert.equal(report.held.length,1);assert.equal(report.archived,1);assert.equal(report.withdrawn,1);
 assert.equal(work.sources.get("d").professor,"a");assert.equal(work.people.get("a").edits.email,boxes[2]);
 assert.equal(work.people.get("b").merged,undefined);assert.equal(work.people.get("c").merged,undefined);
 assert.throws(()=>planShared(s,store,boxes,[[1,"不存在",2]]),/定位/);
 const p={...s,choices:new Map([["k",{ids:["a"]}]])};
 const locked=planShared(p,store,boxes,items);
 assert.equal(locked.report.archived,0);assert.equal(locked.report.held.length,3);
 await change(db,{...s},{actor:"qa",batch:"shared",action:"review",reason:"test"},x=>Object.assign(x,work));
 verifyShared(await snapshot(db),store,report);
 await rollback(db,await snapshot(db),"qa","shared","test");
 const back=await snapshot(db);
 assert.deepEqual(back.people,s.people);assert.deepEqual(back.sources,s.sources);
 console.log("Shared mailbox scope, identity, protected rows, rollback and readback passed");
}finally{await storage.close();await tmp.remove()}
