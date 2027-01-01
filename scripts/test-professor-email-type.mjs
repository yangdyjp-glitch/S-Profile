import assert from "node:assert/strict";
import {mkdtempDisposable} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openStorage} from "../railway/storage.mjs";
import {snapshot,change,directory,rollback} from "../railway/professor-store.mjs";
import {mailbox,annotate,keyOf,rulesFor} from "../railway/professor-email-type.mjs";
import {initMailboxTypes,reviewedType} from "../railway/professor-email-registry.mjs";
import {catalogPages} from "../railway/professor-pages.mjs";
import {planOverlaps} from "../railway/professor-individual-overlap.mjs";
import {planContacts,planIndividuals,contactRequest} from "../railway/professor-contact-review.mjs";
import {identify} from "../railway/professor-records.mjs";
import {queueMatches} from "../railway/professor-queue-match.mjs";
import {matcher} from "../railway/direct-store.mjs";
const addr=local=>local+"@example.ac.jp";
const cases={office:"admissions",lab:"test-lab",pending:"info",personal:"individual"};
assert.equal(keyOf(" Ａ＠example.ac.jp "),addr("a"));
for(const [kind,local] of Object.entries(cases))assert.equal(mailbox(addr(local))[0],kind);
assert.equal(mailbox("bad")[0],"pending");
const counts={};
for(let n=1;n<=83;n++){const [type]=reviewedType(n);counts[type]=(counts[type]||0)+1}
assert.deepEqual(counts,{office:14,pending:23,personal:3,lab:43});
const make=(name,email)=>({school:"示例大学",name,email});
const rows=["甲田 一郎","乙山 二郎"].map(name=>({profile:make(name,addr("unique"))}));
assert(annotate(rows).every(r=>r.profile.emailType==="pending"));
const tmp=await mkdtempDisposable(join(tmpdir(),"contacts-"));
const storage=await openStorage(tmp.path);
try{
 const db=storage.DB,store={professorEvidence:()=>[]};
 await assert.rejects(contactRequest(db,store,{role:"staff"},{},true),/管理员/);
 const old=addr("sharedname"),next=addr("oldname"),prior="shared-review-20270101-v1";
 const event={n:27,id:"a",...make("甲田 一郎",next),old,next,kind:"核正个人邮箱",status:"待核实"};
 const previous={events:[event]};
 await change(db,await snapshot(db),{actor:"qa",action:"seed",reason:"test"},s=>{
   s.files.set("f",{id:"f",catalog:true,version:"v"});
   for(const [id,name,email] of [["a",event.name,old],["b","乙山 二郎",old],["c","丙田 太郎",old],
      ["d","丁野 三郎",addr("office")],["e","戊山 一郎",addr("lab")]]){
     s.people.set(id,{id,...(id==="a"&&{edits:{email:next,status:event.status},sharedReview:{...event,batch:prior}})});
     s.sources.set(id,{id,...make(name,email),professor:id,historical:true,catalog:true,file:"f",sheet:"s",modified:"",row:2});
   }
 });
 const registry={digest:"11cc20824c5f6b6f7acc7d96c172870525964d311414c022f03fa048904f1ac3",entries:[[old,reviewedType(27)],[next,["personal","fixture","a"]]]};
 for(const [id,data] of [[prior,previous],["faculty-contact-types-20270101-v1",registry]])
   await db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,0,?)").bind(id,JSON.stringify(data)).run();
 await initMailboxTypes(db);
 const state=await snapshot(db),profiles=directory(state,store).map(x=>x.profile);
 assert.equal(rulesFor(db).size,2);
 const p=profiles.find(p=>p.id==="b");
 assert.equal(p.emailType,"pending");
 assert(!queueMatches(profiles,()=>true,state.rules).find(p).reuse);
 assert(matcher(state).match({address:old,fields:p}).issue);
 assert(!identify(p,[{...p,professor:p.id}],state.rules).professor);
 const page=catalogPages(db,store);
 for(const [emailType,count] of Object.entries({office:1,lab:1,pending:2,personal:1}))
   assert.equal((await page({page:0,emailType})).count,count);
 const items=[[event.name,addr("new1")],[p.name,addr("new2")],["丙田太郎",addr("new3")]];
 const protectedState={...state,choices:new Map([["s",{ids:["c"]}]])};
 assert.equal(planContacts(protectedState,store,previous,items).report.held.length,1);
 const review=[[27,p.school,p.name,old,addr("new2"),"https://example.org/evidence"],
   [27,p.school,"丙田太郎",old,addr("new3"),"https://example.org/other"]];
 const subset=planIndividuals(protectedState,store,review);
 assert.equal(subset.report.events.length,1);assert.equal(subset.report.held.length,1);
 assert.equal(subset.work.people.get("b").edits.status,"待核实");
 assert.equal(subset.work.people.get("b").facultyContact.url,review[0][5]);
 assert.equal(state.people.get("b").edits,undefined);
 for(const [index,bad] of [[2,"另一个人"],[3,addr("other")],[4,next],[4,addr("office")],[1,"其他大学"]]){
   const invalid=review[0].slice();invalid[index]=bad;
   assert.equal(planIndividuals(state,store,[invalid]).report.events.length,0);
 }
 await assert.rejects(contactRequest(db,store,{role:"admin",id:"qa"},{action:"reviewIndividualAddresses",list:JSON.stringify(review)},false),/清单不符/);
 const dup={...state,people:new Map(state.people),sources:new Map(state.sources)};
 dup.people.set("xx",{id:"xx"});
 const addTarget=n=>dup.sources.set("xx",{...dup.sources.get("b"),id:"xx",professor:"xx",name:n,email:review[0][4]});
 const overlaps=s=>planOverlaps(s,store,review,{held:[[27,p.name,"新邮箱已有归属"]]});
 addTarget("甲甲");
 assert.equal(overlaps(dup).report.events.length,0);
 addTarget(p.name.replace(/\s/g,""));
 assert.equal(overlaps({...dup,choices:new Map([["s",{ids:["b"]}]])}).report.events.length,0);
 const joined=overlaps(dup);
 assert.equal(joined.report.events.length,1);assert.equal(joined.work.people.get("b").merged,"xx");
 assert.equal(joined.work.sources.get("b").professor,"xx");assert.equal(dup.sources.get("b").professor,"b");
 assert.equal(joined.work.people.get("xx").edits.email,review[0][4]);
 const {work,report}=planContacts(state,store,previous,items);
 assert.equal(report.events.length,3);assert.equal(report.remaining,0);
 await change(db,state,{actor:"qa",action:"refresh",reason:"test",batch:"refresh"},s=>Object.assign(s,work));
 assert.equal((await page({page:0,emailType:"personal"})).count,3);
 await rollback(db,await snapshot(db),"qa","refresh","test");
 assert.equal((await page({page:0,emailType:"pending"})).count,2);
 page.close();
}finally{await storage.close();await tmp.remove()}
