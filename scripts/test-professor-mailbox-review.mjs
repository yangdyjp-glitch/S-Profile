import assert from "node:assert/strict";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStorage } from "../railway/storage.mjs";
import { snapshot,change,rollback } from "../railway/professor-store.mjs";
import { propose,mailboxRequest,auditMailboxes } from "../railway/professor-mailbox-review.mjs";
const tmp=await mkdtempDisposable(join(tmpdir(),"mail-check-"));
const storage=await openStorage(tmp.path);
try{
 const db=storage.DB,store={professorEvidence:()=>[]},actor={role:"admin",id:"qa"};
 const review="pair-review:20261231:37:v1",pairs=Array(27).fill(null),names=Array(27).fill("");
 const values=Array.from({length:5},(_,j)=>[j===4?"-":"new"+j+"@example.ac.jp","https://example.ac.jp/"]);
 await change(db,await snapshot(db),{actor:"qa",action:"seed",reason:"test"},s=>{
   s.files.set("f",{id:"f",catalog:true,version:"v"});
   for(const [j,local] of ["one","lab","jimu","group","user"].entries()){
     const email=local+"@example.ac.jp",school="東京大学",ids=["a"+j,"b"+j];
     const cards=["例田 太郎","例山 花子"].map((name,k)=>{
       const id=ids[k];
       s.people.set(id,{id});
       s.sources.set(id,{id,name,email,school,professor:id,historical:true,catalog:true,file:"f",sheet:"s",modified:"",row:j*2+k});
       return {name,school};
     });
     pairs.push({ids,cards,email});names.push(cards[0].name);
   }
 });
 const state=await snapshot(db);
 for(const [id,data] of [[review,{pairs}],[review+":resolved32",{counts:{names}}]])
   await db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?)").bind(id,Date.now(),JSON.stringify(data)).run();
 await assert.rejects(mailboxRequest(db,store,{role:"staff"},{},true),/权限/);
 await assert.rejects(mailboxRequest(db,store,actor,{list:"invalid"},false),/地址/);
 const before=auditMailboxes(state,store);
 assert.equal(before.stats.groups,5);
 assert.equal(before.counts["教务或对外窗口"].groups,1);
 assert.equal(before.counts["研究室或团队"].groups,2);
 const {people}=propose(state,store,pairs,names,values);
 const result=auditMailboxes({...state,people},store);
 assert.equal(result.stats.groups,0);
 assert.equal(result.stats.invalid,1);
 assert.equal(people.get("b4").edits.status,"待核实");
 assert.equal(people.get("a1"),state.people.get("a1"));
 assert.equal(state.sources.get("b1").email,"lab@example.ac.jp");
 const testValues=values.map(x=>[...x]);testValues[0][0]="lab@example.ac.jp";
 assert.equal(propose(state,store,pairs,names,testValues).corrections[0].conflict,true);
 assert.throws(()=>propose(state,{professorEvidence:()=>[{address:pairs[27].email}]},pairs,names,values),/关联邮件/);
 console.log("Mailbox checks passed");
}finally{storage.close();await tmp.remove()}
