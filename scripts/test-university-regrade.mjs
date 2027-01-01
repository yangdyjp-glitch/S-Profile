import assert from "node:assert/strict";
import {mkdtempDisposable} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openStorage} from "../railway/storage.mjs";
import {change,rollback,snapshot,directory} from "../railway/professor-store.mjs";
import {catalogPages} from "../railway/professor-pages.mjs";
import {decide,commitChecks,planChecks} from "../railway/university-regrade.mjs";
const base={school:"東京大学",faculty:"工学研究科",name:"山田 太郎"};
const url="https://www.u-tokyo.ac.jp/people/";
const teaching={kind:"roster",url};
const r={...base,id:"a",number:1,mail:"",discovery:{teaching}};
const expected=(row,state)=>assert.equal(decide(row,base,true,true).state,state);
expected(r,"confirmed");
expected({...r,discovery:{teaching:{url:"https://www.kyoto-u.ac.jp/",kind:"profile"}}},"pending");
expected({...r,discovery:{candidate:teaching}},"pending");
expected({...r,discovery:{teaching,ai:"contradicted"}},"conflict");
expected({...r,discovery:{teaching:{kind:"timetable",page:3,url:url+"list.pdf"}}},"confirmed");
expected({...r,discovery:{},evidence:[{role:"教授",url}]},"basic");
expected({...r,discovery:{},evidence:[{role:"教授",currentUnit:true,url}]},"confirmed");
expected({...r,discovery:{},evidence:[{role:"教授",url},{currentUnit:true,url}]},"basic");
const tmp=await mkdtempDisposable(join(tmpdir(),"faculty-"));
const storage=await openStorage(tmp.path);
try{
  const db=storage.DB,store={professorEvidence:()=>[]};
  const rows=["","office","tanaka","taro","sato","ito","suzuki","other"].map((v,i)=>({
    ...r,name:["山田 太郎","山本 一郎","田中 次郎","井上 太郎","佐藤 一郎","伊藤 太郎","鈴木 浩","鈴木 浩"][i],
    id:String(i),number:i+1,mail:v?v+"@u-tokyo.ac.jp":"",scope:"matched"}));
  rows[2].evidence=[{url,mailConflict:true}];
  rows[3].evidence=[{url,exactMail:true,personal:true}];
  rows[4].discovery={};rows[4].evidence=[{url,role:"教授"}];
  await change(db,await snapshot(db),{actor:"test",action:"fixture",reason:"test"},s=>{
    for(const x of rows)s.people.set(x.id,{id:x.id,edits:{...base,name:x.name,email:x.mail,status:"停止联系"}});
  });
  rows[5].faculty="経済学研究科";
  const state=await snapshot(db);
  const result=planChecks(state,rows,Date.now(),"test");
  assert.deepEqual(result.stats.identity,{confirmed:4,basic:1,changed:1,conflict:2});
  const page=catalogPages(db,store,true),waiting=catalogPages(db,store,"pending");
  assert.equal((await page({page:0})).count,0);
  const apply=()=>commitChecks(db,state,rows,"test",()=>{},()=>false);
  await apply();
  const saved=await snapshot(db);
  await apply();
  assert.equal((await snapshot(db)).seq,saved.seq);
  const all=directory(saved,store).map(x=>x.profile);
  assert(all.every(p=>p.status==="停止联系"));
  assert.equal((await page({page:0,identityState:"confirmed",emailState:"verified"})).count,1);
  for(const emailState of ["office","missing","conflict"]){
    assert.equal((await page({page:0,identityState:"confirmed",emailState})).count,0);
    const held=await waiting({page:0,identityState:"confirmed",emailState});
    assert.equal(held.count,1);
    assert.equal(held.people[0].personalRoute,"missing");
  }
  assert.equal((await waiting({page:0,personalRoute:"missing"})).count,3);
  assert.equal((await waiting({page:0,identityState:"basic"})).count,1);
  assert.equal((await waiting({page:0,identityState:"conflict"})).count,2);
  saved.people.get("3").edits.email="new@u-tokyo.ac.jp";
  assert.equal(directory(saved,store).find(x=>x.profile.id==="3").profile.emailState,"unverified");
  await rollback(db,await snapshot(db),"test","test","undo");
  assert.equal((await page({page:0})).count,0);
  page.close();waiting.close();
}finally{await storage.close();await tmp.remove()}
console.log("Independent identity, contact, idempotency, filters, readback and rollback passed");
