import assert from "node:assert/strict";
import {address,personKey,inspect,classify} from "../railway/professor-address.mjs";

const school="東京工業大学",email="sample.person@example.ac.jp";
const sample=(name,options={})=>({profile:{school,email,name,...options},sources:[]});
assert.equal(address("  Ｓample.Person＠EXAMPLE.AC.JP "),email);
assert.notEqual(address(email),address("sampleperson@example.ac.jp"));
assert.notEqual(address(email),address("sample.person+tag@example.ac.jp"));
assert.equal(address("sample person@example.ac.jp"),"");
assert.equal(personKey("佐藤 太郎（さとう たろう）"),personKey("佐藤太郎"));
assert.equal(personKey("渡辺　太郎 准教授"),personKey("渡边太郎副教授"));
assert.equal(personKey("ﾔﾏﾀﾞ ﾀﾛｳ"),personKey("やまだ たろう"));
assert.equal(classify([sample("山田 太郎"),sample("山田太郎", {school:"东京科学大学"})]),"same");
assert.equal(classify([sample("山田 太郎"),sample("山田太郎", {school:"东京医科齿科大学"})]),"school");
assert.equal(classify([sample("山田太郎"),sample("山田次郎")]),"different");
assert.equal(classify([sample("山田太郎",{email:"info@example.ac.jp"}),sample("山田太郎",{email:"info@example.ac.jp"})]),"shared");
assert.equal(classify([sample("山田太郎"),sample("ヤマダ タロウ")]),"crossScript");
assert.equal(classify([sample("Taro Yamada"),sample("YAMADA Taro")]),"order");
const state={seq:0,people:new Map(),sources:new Map(),files:new Map(),choices:new Map()};
const store={professorEvidence:()=>[]};
for(const [id,name,mail] of [["a","渡辺 太郎",email],["b","渡边太郎副教授",email.toUpperCase()],["c","渡边太郎","second@example.ac.jp"]]){
  state.people.set(id,{id});
  state.sources.set(id,{id,professor:id,school,email:mail,name,historical:true});
}
assert.equal(inspect(state,store).stats.reasons.same.extra,1);
assert.equal(inspect(state,store).stats.groups,1);
console.log("Address grouping and conflict checks passed");

import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStorage } from "../railway/storage.mjs";
import { plan,commitPlan } from "../railway/professor-consolidate.mjs";
import { snapshot,change,rollback,directory } from "../railway/professor-store.mjs";
const temp=await mkdtempDisposable(join(tmpdir(),"faculty-email-"));
const storage=await openStorage(temp.path);
try{
  const db=storage.DB;
  const initial=await snapshot(db);
  await change(db,initial,{actor:"test",action:"seed",reason:"test"},s=>{
    s.files.set("f",{id:"f",catalog:true,version:"v"});
    for(const [id,row] of state.sources){
      s.sources.set(id,{...row,catalog:true,file:"f",sheet:"s",version:"v",modified:"",row:id.charCodeAt(0),hash:id,faculty:"工学"});
      s.people.set(id,{id});
    }
    s.people.set("a",{id:"a",edits:{status:"停止联系",note:"keep"},academicReview:{url:"https://example.ac.jp/",values:{},source:{}},
      mailEvents:[{key:"event",msg:7,student:"student",kind:"reply",at:1}]});
    s.choices.set("list",{ids:["b","c","a"],student:"student"});
  });
  const before=await snapshot(db),planned=plan(before,store);
  assert.equal(planned.counts.archived,1);
  assert.equal(planned.counts.formalRemoved,0);
  assert.equal(planned.counts.choices,1);
  assert.equal(planned.counts.sources,1);
  const result=await commitPlan(db,before,store,"test-address",planned);
  assert.equal(result.active,2);
  assert.equal(result.remaining,0);
  const read=await snapshot(db);
  assert.equal(read.people.get("b").merged,"a");
  assert.deepEqual(read.choices.get("list").ids,["a","c"]);
  assert.equal(read.sources.get("b").professor,"a");
  const p=directory(read,store).find(x=>x.profile.id==="a").profile;
  assert.equal(p.status,"停止联系");
  assert.equal(p.note,"keep");
  assert.equal(p.replyCount,1);
  assert.equal(p.sourceCount,2);
  assert.equal(plan(read,store).counts.archived,0);
  await rollback(db,read,"test","test-address","test");
  const restored=await snapshot(db);
  for(const k of ["people","sources","choices","files"])assert.deepEqual(restored[k],initial[k]);
  restored.people.set("b",{id:"b",edits:{note:"keep too"}});
  assert.equal(plan(restored,store).counts.archived,0);
  console.log("Transactional merge, readback, rerun, manual protection and rollback passed");
} finally {
  storage.close();
  await temp.remove();
}

import { assemble } from "../railway/catalog-sync.mjs";
import { queueMatches } from "../railway/professor-queue-match.mjs";
const makeRow=(name,i,mail=email)=>({name,catalog:true,file:"f",sheet:"s",version:"v",modified:"",row:i,hash:String(i),school,email:mail,faculty:"工学"});
const books=[{id:"f",version:"v"}];
const empty={people:new Map(),sources:new Map(),files:new Map(),choices:new Map()};
const original=[makeRow("渡辺 太郎",1),makeRow("渡边太郎 副教授",2),makeRow("渡边次郎",3),makeRow("渡辺太郎",4,"other@example.ac.jp")];
const fresh=assemble(empty,books,original,[]);
assert.equal(fresh.people.size,3);
assert.equal(assemble(fresh,books,original,[]).people.size,3);
const one=assemble(empty,books,original.slice(0,1),[]);
const first=[...one.people.keys()][0];
assert(assemble(one,books,[original[1]],[]).people.has(first));
assert.equal(assemble(empty,books,[makeRow("渡辺太郎",1,"lab@example.ac.jp"),makeRow("渡边太郎",2,"lab@example.ac.jp")],[]).people.size,2);
const lookup=queueMatches([{id:"p",...original[0]}],()=>true);
assert.equal(lookup.find(original[1]).reuse.id,"p");
assert(!lookup.find(original[2]).reuse);
assert.equal(classify([sample("山田太郎（やまだたろう）"),sample("ヤマダ タロウ")]),"reading");
console.log("Reimport, shared mailboxes, queue and explicit kana passed");

const mixed=structuredClone(state);
mixed.files.set("f",books[0]={...books[0],catalog:true});
for(const [id,row] of mixed.sources)Object.assign(row,makeRow(id==="c"?"渡辺次郎":row.name,id.charCodeAt(0)));
assert.equal(plan(mixed,store).counts.archived,1);
assert.equal(plan(mixed,store).after.groups,1);
assert(!plan(mixed,store).redirect.has("c"));
console.log("No bridging between distinct names in a mixed group");
