import assert from "node:assert/strict";
import {serialize,deserialize} from "node:v8";
import {scopeFor,evaluate,discoverMissing} from "../railway/university-four.mjs";
import {runQueue} from "../railway/university-pending8.mjs";
import {publicURL} from "../railway/university-http.mjs";
const root="https://www.example.ac.jp/";
const a={id:"alpha",school:"見本大学",name:"検証 甲",faculty:"工学研究科",email:"sample@example.ac.jp",reference:root+"faculty"};
const people=[a,{...a,id:"published",name:"検証 乙",email:"other@example.ac.jp",academicReview:{values:{},url:root+"two"}},
  {id:"merged",merged:true},{id:"absent",name:"検証 丙",school:"未設定"}];
const state={people:new Map(people.map(p=>[p.id,{...p,edits:{...p}}])),sources:new Map(),files:new Map()};
const before=structuredClone(state);
const create=()=>scopeFor(state,null,[root],[{id:"alpha",bestURL:root+"faculty",grade:"S"}]);
const ctx=create();
assert.equal(ctx.index.size,2);
assert.equal(ctx.verified,1);
const alpha=ctx.index.get("alpha");
assert.notEqual(evaluate(alpha).grade,"S");
let checkpoint,report;
const lease={valid:()=>true,finish:async()=>{},save:async data=>{checkpoint=deserialize(serialize({...data,roster:ctx}))}};
const read=async url=>({url,checkedAt:Date.now(),html:url===root?"<title>見本大学</title>":
  "<title>検証 甲 | 見本大学</title><main><h1>検証 甲</h1><p>大学院工学研究科</p><p>sample [at] example.ac.jp</p></main>"});
await runQueue({...ctx,evaluate},lease,read,()=>false,async r=>report=r,()=>{});
assert.equal(report.report.written,0);
assert.equal(report.report.queueDrained,true);
assert.equal(report.rows[0].grade,"S");
assert.equal(report.rows[1].scope,"noRoute");
assert.deepEqual(state,before);
const hit=alpha.hits[0];
for(const change of [{currentUnit:false},{schoolShown:false},{personal:false},{mailConflict:true}])
  assert.notEqual(evaluate({...alpha,hits:[{...hit,...change}]}).grade,"S");
for(const change of [{unique:false},{mailUnique:false},{mail:"office@example.ac.jp"},{inferred:true}])
  assert.notEqual(evaluate({...alpha,...change}).grade,"S");
assert.notEqual(evaluate({...alpha,hits:[{...hit,exactMail:false},{...hit,currentUnit:false}]}).grade,"S");
await runQueue({...checkpoint.roster,evaluate},{...lease,state:checkpoint},read,()=>false,
  async r=>report=r,()=>{});
assert.equal(report.rows[0].grade,"S");
assert.equal(report.report.remaining,0);
for(const extra of ["博士課程修了","事務室","退職","学歴"]){
  const copy=create();
  await runQueue({...copy,evaluate},lease,async url=>{
    const page=await read(url);page.html=page.html.replace("大学院",extra+"大学院");return page;
  },()=>false,async r=>report=r,()=>{});
  assert.notEqual(report.rows[0].grade,"S");
}
assert.equal(publicURL(root+"?choice=officehours_r","example.ac.jp"),"");
console.log("PASS pending-only roster, four checks, false positives, isolated replay, no profile writes");
const missing={...a,id:"misroute",name:"検証 甲",school:"东京工业大学",email:"sample@example.ac.jp"};
const roster=scopeFor({...state,people:new Map([[missing.id,{...missing,edits:missing}]])},null,[],[]);
assert.equal(roster.index.get(missing.id).domain,"");
assert(discoverMissing(roster).length);
assert.equal(roster.index.get(missing.id).domain,"isct.ac.jp");
assert.equal(roster.index.get(missing.id).inferred,true);
assert.equal(roster.index.get(missing.id).mail,missing.email);
assert.deepEqual(discoverMissing(roster),[]);
console.log("PASS campus alias discovery, no forced matches or modified email");