import {createDirectory} from "../railway/professor-directory.mjs";
import assert from "node:assert/strict";
import {displayName} from "../railway/professor-display-name.mjs";
import {formalList,publicationAudit} from "../railway/professor-publication.mjs";
import {catalogPages} from "../railway/professor-pages.mjs";
import {sample,review500,reviewDuration,runPilot} from "../railway/university-pilot.mjs";
import {reviewBatch500} from "../railway/university-review500.mjs";
for(const [name,expected] of [
 ["山田  太郎 先生","山田　太郎"],["山田太郎（やまだ たろう）","山田　太郎"],
 ["佐々木　一郎","佐々木　一郎"],["李明","李　明"],
 ["Prof. Anne-Marie Test","Anne-Marie Test"],["山田 太郎 (Taro Yamada)","山田　太郎"],
 ["Dr. John   Doe, Ph.D.","John Doe"],["教授 山田 太郎","山田　太郎"],
 ["佐藤 花子 サトウ ハナコ","佐藤　花子"],["テスト (John Doe)","John Doe"]
]){
  const v=displayName(name);
  assert.equal(v.value,expected);assert.equal(displayName(v.value).value,v.value);
}
assert.equal(displayName("甲乙丙",[{name:"甲乙 丙"}]).value,"甲乙　丙");
assert.equal(displayName("甲乙丙",[{name:"甲 乙丙"},{name:"甲乙 丙"}]).kind,"review");
assert.equal(displayName("カタカナ").kind,"unsupported");
assert.equal(displayName("甲乙丙").kind,"review");
assert.deepEqual(displayName("三谷太郎"),{value:"三谷\u3000太郎",kind:"split"});
assert.equal(displayName("三谷太郎",[{name:"三谷 太郎"},{name:"三 谷太郎"}]).kind,"review");
const state={people:new Map(),sources:new Map(),files:new Map([["f",{catalog:true}]]),choices:new Map([["s",{ids:["b"]}]])};
for(const id of ["a","b","c","d"]){
  state.people.set(id,{id,merged:id==="c",verified:id==="b",academicReview:["a","c","d"].includes(id)?{url:"https://example.ac.jp/1",values:{},source:{},date:"2026-12-29"}:undefined});
  state.sources.set(id,{id,professor:id,file:"f",catalog:true,historical:true,modified:"2026-12-29",sheet:"test",name:id==="d"?"John Doe":"山田太郎",school:"Sample",email:"test"+id+"@example.ac.jp"});
}
const before=structuredClone(state),store={professorEvidence:()=>[]};
const audit=publicationAudit(state,store);
assert.equal(audit.verified,2);assert.equal(audit.pending,1);assert.equal(audit.merged,1);
assert.deepEqual(formalList(state,store).map(x=>x.profile.id),["a","d"]);
assert.equal(formalList(state,store)[0].profile.name,"山田　太郎");
const rows=map=>[...map].map(([id,entry])=>({id,data:JSON.stringify(entry)}));
const db={prepare:sql=>({bind:()=>({}),first:async()=>({seq:5}),all:async()=>({results:sql.includes("professor_people")?rows(state.people):[]})}),batch:async()=>[{results:[{seq:5}]},...["people","sources","files"].map(k=>({results:rows(state[k])}))]};
const page=catalogPages(db,store,true);
assert.equal((await page({page:0})).total,2);
assert.equal((await page({page:0,q:"testb@"})).count,0);
assert.equal((await page({page:0,q:"山田太郎"})).count,1);
assert.equal((await page.candidates()).length,2);
page.close();
const svc=createDirectory(db,store,null,{}, {scanner:()=>({catalog:true,baseline:async()=>true,close:()=>{}})});
const pending={pool:"pending",action:"list",page:"0"},admin={role:"admin"};
await assert.rejects(svc.handle({role:"staff"},pending,true),/管理员/);
await assert.rejects(svc.handle(admin,pending,false),/只读/);
assert.deepEqual((await svc.handle(admin,pending,true)).people.map(p=>p.id),["b"]);
assert.deepEqual((await svc.handle(admin,{page:"0"},true)).people.map(p=>p.id),["a","d"]);
await assert.rejects(svc.handle(admin,{action:"detail",id:"b"},true),/不存在/);
assert.equal((await svc.handle(admin,{pool:"pending",action:"detail",id:"b"},true)).profile.id,"b");
svc.close();
assert.deepEqual(state,before);
const rows500=[];
for(const [k,p] of Object.entries({candidate:{reason:"insufficient"},profile:{home:"https://example.ac.jp/profile"},mail:{},sameName:{unique:false},difficult:{reason:"restricted"}})){
  for(let i=0;i<220;i++)rows500.push({id:k+i,school:"Test "+i%10,unique:true,mail:"example@example.ac.jp",domain:"example.ac.jp",name:"Test Example",...p});
}
const prior=new Set(sample(rows500).map(p=>p.id));
const people=sample(rows500,review500);
assert.equal(people.length,500);assert.equal(new Set(people.map(p=>p.id)).size,500);
assert.equal(people.filter(p=>prior.has(p.id)).length,0);
for(const [k,n] of Object.entries(review500))assert.equal(people.filter(p=>p.stratum===k).length,n);
const alternate=sample(rows500.filter(x=>!x.home),review500);
assert.equal(new Set(alternate.map(x=>x.id)).size,500);
assert.equal(alternate.filter(x=>prior.has(x.id)).length,0);
const config={people,started:2000,now:()=>2500,plan:review500,read:async url=>({url,html:"<title>Fixture</title>",checkedAt:2200})};
const result=await runPilot(config);
assert.equal(result.counts.done,500);assert.equal(result.written,0);
assert.equal(result.until-result.started,7200000);assert.equal(reviewDuration,7200000);
const ended=await runPilot({...config,now:()=>7202000,read:async()=>assert.fail()});
assert.equal(ended.counts.unexamined,500);
await assert.rejects(runPilot({...config,people:people.slice(0,499)}),/scope/);
await reviewBatch500({env:{},closed:()=>false,info:()=>assert.fail()});
console.log("PASS directory and name projection, provenance and favorites intact, 500 people, quotas, 2h deadline, 0 writes");
