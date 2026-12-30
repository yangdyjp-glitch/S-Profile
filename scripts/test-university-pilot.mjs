import assert from "node:assert/strict";
import {preparePilot,selectPilot} from "../railway/university-pilot-input.mjs";
import {sample,quotas,extract,classify,runPilot,duration} from "../railway/university-pilot.mjs";

const base={domain:"example.ac.jp",school:"Example",name:"例示　試験",faculty:"工学研究科",mail:"demo@example.ac.jp",unique:true,mailUnique:true,home:"https://example.ac.jp/demo",homeUnique:true};
const people=[];
for(const [stratum,p] of Object.entries({
  candidate:{reason:"insufficient"},profile:{reason:"noMatch"},mail:{home:""},sameName:{unique:false},difficult:{reason:"restricted"}
})){
  for(let i=0;i<40;i++)people.push({...base,...p,id:stratum+"-"+i,school:"Sample"+i%8});
}
people.push({...base,id:"verified",verified:true},{...base,id:"manual",manual:true},people[0]);
const batch=sample(people);
assert.equal(new Set(batch.map(p=>p.id)).size,100);
assert.deepEqual(sample([...people].reverse()).map(p=>p.id),batch.map(p=>p.id));
for(const [k,n] of Object.entries(quotas))assert.equal(batch.filter(p=>p.stratum===k).length,n);
assert.ok(batch.every(p=>!p.verified&&!p.manual));
assert.throws(()=>sample([]),/insufficient/);
const profile={url:base.home,html:"<title>例示 試験</title><main><h1>例示 試験</h1><p>工学研究科</p><p>Associate Professor</p><p>demo [at] example [dot] ac [dot] jp</p></main>",checkedAt:10};
const list={url:"https://example.ac.jp/staff",html:'<title>教員一覧</title><table><tr><td><a href="/demo">例示 試験</a></td><td>Associate Professor</td></tr><tr><td>別人</td><td>demo@example.ac.jp</td></tr></table>',checkedAt:10};
const card=extract(base,profile),roster=extract(base,list);
assert.equal(card.evidence.length,1);
assert.equal(card.evidence[0].exactMail,true);
assert.equal(roster.evidence[0].exactMail,false);
assert.deepEqual(roster.next,[base.home]);
assert.equal(classify(base,card.evidence).grade,"S");
assert.notEqual(classify({...base,mailUnique:false},card.evidence).grade,"S");
assert.notEqual(classify({...base,unique:false},card.evidence).grade,"S");
assert.notEqual(classify({...base,inferred:true},card.evidence).grade,"S");
const varied=[...card.evidence,{...card.evidence[0],role:"講師"}];
assert.equal(classify(base,varied,null,true).reason,"conflict");
assert.equal(classify(base,varied).grade,"S");
assert.equal(extract(base,{...profile,url:"https://other.ac.jp/"}).evidence.length,0);
assert.equal(extract(base,{...profile,html:profile.html.replace("Associate Professor","Former Professor")}).evidence.length,0);
const frozen=JSON.stringify(batch);
let reads=0;
const synthetic={people:batch,started:0,now:()=>100,entries:[list.url],read:async url=>{reads++;return url===base.home?profile:list}};
const result=await runPilot(synthetic);
assert.equal(result.counts.done,100);assert.equal(result.written,0);
assert.equal(result.allProcessed,true);
assert.equal(JSON.stringify(batch),frozen);
assert.equal(Object.values(result.grades).reduce((a,b)=>a+b),100);
assert.equal(Object.values(result.reasons).reduce((a,b)=>a+b),100);
for(const value of [base.name,base.home,base.mail,"candidate-1"])assert.ok(!JSON.stringify(result).includes(value));
assert.equal(duration,1800000);
const n=reads;
const expired=await runPilot({...synthetic,now:()=>duration});
assert.equal(expired.counts.unexamined,100);
assert.equal(reads,n);
let aborted=false;
const hung=await runPilot({...synthetic,now:()=>duration-30015,read:(_u,_d,_t,signal)=>new Promise(()=>{
  signal.addEventListener("abort",()=>{aborted=true},{once:true});
})});
assert.equal(aborted,true);
assert.equal(hung.counts.partial+hung.counts.unexamined,100);
assert.equal(hung.allProcessed,false);
let time=0;
const interrupted=await runPilot({...synthetic,now:()=>time,read:async()=>{time=duration;return profile}});
assert.equal(interrupted.allProcessed,false);
assert.equal(interrupted.counts.unexamined+interrupted.counts.partial,100);
assert.deepEqual(interrupted.grades,{});
const denied=await runPilot({...synthetic,read:async(u,d,t)=>{t.denied=true}});
assert.equal(denied.reasons.restricted,83);
assert.equal(denied.reasons.sameName,17);
await assert.rejects(runPilot({...synthetic,people:batch.slice(1)}),/scope/);
await assert.rejects(runPilot({...synthetic,people:batch.map((p,i)=>i?p:batch[1])}),/scope/);
await assert.rejects(preparePilot(null,null,null,Date.now()),/unfinished/);
await assert.rejects(preparePilot(null,null,null,Date.now()-duration),/deadline/);
const ids=new Map(),manual=[],index=new Map(),sources=[];
for(const p of people.slice(0,200)){
  const identity="key-"+p.id,mail=p.id.toLowerCase()+"@example.ac.jp";
  ids.set(p.id,identity);
  manual.push([p.id,p.reason||"noMatch",[]]);
  index.set(p.id,{...p,mail,identity,urls:p.home?[p.home]:[]});
  sources.push({catalog:true,professor:p.id,reference:p.home,email:mail});
}
ids.set("previously-verified","old");
const verified=new Set(["previously-verified"]);
const picked=selectPilot(ids,manual,index,sources,verified);
assert.equal(picked.length,100);
assert.ok(picked.every(p=>p.mailUnique&&!p.homeUnique&&!verified.has(p.id)));
assert.throws(()=>selectPilot(ids,manual.slice(1),index,sources,verified),/incomplete/);
assert.throws(()=>selectPilot(ids,[manual[1],...manual.slice(1)],index,sources,verified),/scope/);
console.log("PASS synthetic pilot: 100 unique, quotas, school spread, English title, separated rows, ambiguity, conflicts, no write, denial, redaction, deadline");
