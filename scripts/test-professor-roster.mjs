import assert from "node:assert/strict";
import {planRoster,verifyRoster,rosterRequest} from "../railway/professor-roster-review.mjs";
import {mkdtempDisposable} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openStorage} from "../railway/storage.mjs";
import {snapshot,change,rollback} from "../railway/professor-store.mjs";
const tmp=await mkdtempDisposable(join(tmpdir(),"roster-"));
const storage=await openStorage(tmp.path);
try{
 const db=storage.DB,store={professorEvidence:()=>[]};
 await assert.rejects(rosterRequest(db,store,{role:"staff"},{},true),/权限|管理员/);
 await change(db,await snapshot(db),{actor:"qa",action:"seed",reason:"test"},s=>{
   s.files.set("f",{id:"f",catalog:true,version:"v"});
   for(const [id,who,box] of [["a","甲田 一郎","x"],["b","乙山 二郎","x"],["c","乙山 二郎","y"],["d","甲田 一郎","y"],["z","丙田 太郎","z"]]){
     const email=box+"@example.ac.jp",gap=id==="z";
     s.people.set(id,{id,...(gap&&{edits:{email:"",status:"待核实"},identityReview:{batch:"identity-review-20270101-v1",n:3,kind:"隔离错位邮箱",old:email}})});
     s.sources.set(id,{id,name:who,email,school:"示例大学",professor:id,historical:true,catalog:true,file:"f",sheet:"s",modified:"",row:2});
   }
 });
 const state=await snapshot(db);
 const gap={...state,people:new Map(state.people),sources:new Map(state.sources)};
 gap.people.set("z",{...state.people.get("z"),identityReview:{...state.people.get("z").identityReview,n:142}});
 gap.people.set("peer",{id:"peer"});
 gap.sources.set("z",{...gap.sources.get("z"),faculty:"国际社会科学府"});
 gap.sources.set("peer",{...gap.sources.get("z"),id:"peer",professor:"peer",email:"example-test@ynu.ac.jp",faculty:"国際社会科学府·研究院"});
 gap.sources.set("peer",{...gap.sources.get("peer"),school:"九 州 大 学 九 州 大 学 九 州 大 学"});
 gap.sources.set("z",{...gap.sources.get("z"),school:"九州大学"});
 const linked=planRoster(gap,store,[]);
 assert.equal(linked.report.events[0].school,"九州大学");
 assert.equal(linked.report.retained,1);assert.equal(linked.work.people.get("z").merged,"peer");
 assert.equal(linked.work.people.get("peer").edits.status,"待核实");
 gap.sources.set("peer",{...gap.sources.get("peer"),faculty:"農学部"});
 assert.equal(planRoster(gap,store,[]).report.archived,0);
 const entries=[[1,1,"y@example.ac.jp"],[2,1,"x@example.ac.jp"],[-3,0,"new@example.ac.jp"]];
 const {work,report}=planRoster(state,store,entries);
 assert.equal(report.archived,2);assert.equal(report.remaining,0);assert.equal(report.filled,1);
 assert.equal(work.people.get("d").merged,"a");assert.equal(work.people.get("b").merged,"c");
 assert.equal(work.sources.get("d").professor,"a");assert.equal(work.sources.get("z").email,"z@example.ac.jp");
 state.choices.set("keep",{ids:["d"]});
 assert.equal(planRoster(state,store,entries).report.held.length,1);
 state.choices.clear();
 assert.equal(planRoster(state,store,[[-3,0,"x@example.ac.jp"]]).report.held.length,1);
 await change(db,{...state},{actor:"qa",action:"merge",reason:"test",batch:"test"},s=>Object.assign(s,work));
 const saved=await snapshot(db);verifyRoster(saved,store,report);
 await rollback(db,saved,"qa","test","test");
 assert.equal(saved.people.get("z").edits.email,"");assert.equal(saved.sources.get("d").professor,"d");
 console.log("Displaced address pairs, missing mail, rollback, conflict and choice tests passed");
}finally{await storage.close();await tmp.remove()}
