import assert from "node:assert/strict";
import {prepare,runQueue} from "../railway/university-pending8.mjs";

const domain="example.ac.jp",root="https://www."+domain+"/",mail="mock@"+domain;
const people=[
 {id:"one",name:"検証　甲",school:"見本大学",faculty:"工学研究科",email:mail,reference:root+"one"},
 {id:"two",name:"検証　乙",school:"見本大学",faculty:"工学研究科",email:"test@"+domain},
 {id:"three",name:"検証　丙",school:"見本大学",faculty:"工学研究科",email:"three@"+domain},
 {id:"verified",name:"検証　丁",school:"見本大学",academicReview:{url:root+"four",values:{}}},
 {id:"none",name:"検証　戊",school:"未設定"},
 {id:"merged",merged:true}
];
const state={people:new Map(people.map(p=>[p.id,{...p,edits:{...p}}])),sources:new Map(),files:new Map()};
const ctx=prepare(state,null,[root,root+"one",root+"old/",root+"denied"]);
assert.equal(ctx.index.size,4);assert.equal(ctx.verified,1);
const pages=new Map([
 [root,"<title>教員一覧</title><table><tr><td><a href='/one'>検証 甲</a></td><td>工学研究科</td></tr><tr><td><a href='/two'>検証 乙</a></td><td>工学研究科</td></tr></table>"],
 [root+"one","<title>検証 甲</title><main><h1>検証 甲</h1><div>所属</div><p>大学院工学研究科機械専攻</p><p>mock [at] example.ac.jp</p><a href='/lab'>研究室</a></main>"],
 [root+"two","<title>検証 乙</title><main><h1>検証 乙</h1><p>工学研究科</p><p>other@example.ac.jp</p></main>"],
 [root+"lab","<title>言語学研究室</title>"]
]);
const seen=new Set();
async function read(u,d,tr){
  assert.equal(d,domain);assert(!seen.has(u));seen.add(u);
  if(u===root+"denied"){tr.denied=true;return}
  assert(pages.has(u));return {url:u,html:pages.get(u),checkedAt:Date.now()};
}
let final,done=false,checkpoint;
const lease={valid:()=>true,finish:async()=>{done=true},save:async v=>{checkpoint=structuredClone(v)}};
await runQueue(ctx,lease,read,()=>false,async x=>final=x,()=>{});
assert(done);assert.equal(final.report.written,0);assert.equal(final.report.pages,4);
assert.equal(final.report.denied,1);assert.equal(final.report.parseErrors,0);
assert.equal(final.report.graded,2);assert.equal(final.rows[0].grade,"S");
assert.equal(final.rows[0].major,"機械専攻");assert.equal(final.rows[0].field,"语言学");
assert.equal(final.rows[0].titleNote,"absent");assert.equal(final.rows[1].reason,"conflict");
assert.equal(final.rows[2].scope,"indexOnly");assert.equal(final.rows[3].scope,"noRoute");
assert.equal(final.report.remaining,0);
seen.clear();
await runQueue(prepare(state,null,[]),{...lease,state:checkpoint},read,()=>false,async x=>assert.deepEqual(x.report.grades,final.report.grades),()=>{});
await assert.rejects(runQueue(ctx,{...lease,state:{fingerprint:"wrong"}},read,()=>false,async()=>{},()=>{}),/stale/);
console.log("pending review passed");
