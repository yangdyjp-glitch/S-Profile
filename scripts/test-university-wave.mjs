import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {publicURL,policy,routable} from "../railway/university-http.mjs";
import {parseUniversity} from "../railway/university-parse.mjs";
import {launchUniversity} from "../railway/university-worker.mjs";
import {localDay} from "../railway/university-save.mjs";
import {wave,cohort} from "../railway/university-cohort.mjs";
import {change,rollback,snapshot} from "../railway/professor-store.mjs";
import {openStorage} from "../railway/storage.mjs";
import {summarize} from "../railway/professor-records.mjs";
const domain="sample.ac.jp";
for (const v of ["https://127.0.0.1/","https://me@sample.ac.jp/","https://other.ac.jp","https://sample.ac.jp:3000","https://sample.ac.jp/logout","https://sample.ac.jp/path?token=test","http://sample.ac.jp/%61dmin","https://sample.ac.jp/?next=unsafe"])
  assert.equal(publicURL(v,domain),"");
assert(!routable("127.0.0.1")&&!routable("169.254.169.254")&&!routable("192.168.1.1")&&routable("133.0.0.1"));
assert(!policy("User-agent: *\nDisallow: /staff","/staff/a").allowed);
assert(policy("User-agent: *\nDisallow: /staff\nAllow: /staff/a","/staff/a").allowed);
assert.equal(localDay(Date.parse("2026-12-28T15:59:59Z")),"2026-12-28");
assert.equal(localDay(Date.parse("2026-12-28T16:00:00Z")),"2026-12-29");
const url="https://sample.ac.jp/staff/s";
const page={url,checkedAt:Date.now(),html:"<title>大学 | 見本 太郎</title><h1>見本 太郎</h1><dl><dt>所属専攻</dt><dd>教育学専攻</dd><dt>研究分野</dt><dd>理論物理学</dd></dl>"};
const names=new Map([["見本太郎",[{id:"a",unique:true}]],["別人一郎",[{id:"b",unique:true}]]]);
assert.equal(parseUniversity(page,domain,names).evidence[0][1].values.major,"教育学専攻");
assert.equal(parseUniversity({...page,html:"<title>受賞</title><h1>見本太郎</h1>"},domain,names).evidence.length,0);
assert.equal(parseUniversity({...page,html:"<title>大学</title><article>見本太郎氏の講演</article>"},domain,names).evidence.length,0);
const {lookup}=await import("../railway/university-supplement.mjs");
const listing={name:"見本太郎",domain,url,values:{reference:url},method:"directory",checkedAt:Date.now()};
const profile={key:"school|見本太郎",name:"見本太郎",urls:[],unique:true,domain};
const pairs=new Map([[profile.key,[listing]]]);
assert(lookup(profile,pairs)?.evidence.url===url);
assert(!lookup({...profile,unique:false},pairs));
assert(!lookup({...profile,domain:"other.ac.jp"},pairs));
assert(!lookup(profile,new Map([[profile.key,[listing,{...listing,values:{major:"教育学専攻"}}]]])));
assert(!lookup(profile,new Map([[profile.key,[listing,{...listing,values:{reference:url+"2"}}]]])));
const dir=await mkdtemp(join(tmpdir(),"uni-audit-"));
const storage=await openStorage(dir),db=storage.DB;
try{
 const state=await snapshot(db);
 await change(db,state,{actor:"test",action:"insert",reason:"test"},s=>{
  s.files.set("f",{id:"f"});
  for(let i=0;i<245;i++){
    const id="t"+i;
    const person={id,edits:{status:"停止联系",note:"备注",title:"講師"}};
    if(!i)person.academicReview={date:"2026-12-27",values:{labName:"原研究室"},source:{labName:["old","major"]},web:{},url:""};
    if(i===244)person.academicReview={date:"2026-12-27",values:{},url:"https://sample.ac.jp/old",source:{}};
    s.people.set(id,person);
    s.sources.set(id,{id,professor:id,file:"f",name:!i?"見本 太郎":"別人"+i,school:"見本大学",email:"x"+i+"@sample.ac.jp",catalog:true,reference:url,modified:"",sheet:"sample",row:i+1});
  }
 });
 const {index}=cohort(state);
 assert.equal(index.size,244);
 const ids=[...index].map(([id,v])=>[id,v.identity]);
 await db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,0,?)").bind(wave,JSON.stringify(ids)).run();
 const logs=[],info=(k,v)=>logs.push([k,v]);
 const adapter={stats:{},read:async h=>h===url?page:undefined};
 const task=await launchUniversity(db,state,info,()=>false,adapter);
 await task.run();
 const s=await snapshot(db),p=summarize(s.people.get("t0"),[s.sources.get("t0")],new Map()).profile;
 assert.equal(p.labName,"原研究室");assert.equal(p.note,"备注");assert.equal(p.title,"講師");assert.equal(p.status,"停止联系");
 assert.equal(p.field,"理論物理学");assert.equal(p.reviewDate,localDay(page.checkedAt));
 assert.equal(p.reviewUrl,url);assert(!s.people.get("t1").academicReview);
 assert.equal(logs.at(-1)[1].confirmed,1);assert.equal(logs.at(-1)[1].processed,244);
 assert.equal(await launchUniversity(db,s,info,()=>false,adapter),undefined);
 await rollback(db,s,"test",logs.find(([k,r])=>k==="university-saved"&&r.verified)[1].batch,"test");
 assert.deepEqual((await snapshot(db)).people,state.people);
 console.log("PASS university verification, 244 records, protected attributes, per-page dates, restart and rollback");
}finally{await storage.close();await rm(dir,{recursive:true,force:true})}
