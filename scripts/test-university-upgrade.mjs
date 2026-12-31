import assert from "node:assert/strict";
import {sample,gate} from "../railway/university-benchmark.mjs";
import {publicURL} from "../railway/university-http.mjs";
import {cachedDirectories,collectDirectories,parseCampus,inspect,explorer} from "../railway/university-teaching.mjs";
import {cleanLink,discovery,limits} from "../railway/university-web.mjs";
import {summary} from "../railway/university-individual.mjs";
const roster=Array.from({length:40},(_,id)=>({id,scope:"indexOnly",number:id+1}));
assert.throws(()=>sample(roster));
const checks=new Map(roster.slice(0,36).map(p=>[p.id,{teaching:{kind:"roster"}}]));
assert.equal(gate(roster,checks).passed,false);
for(const r of roster.slice(36))checks.set(r.id,{});
assert.equal(gate(roster,checks).recovered,34);
assert.equal(gate(roster,checks).passed,false);
checks.set(36,{teaching:{kind:"timetable"}});
assert.equal(gate(roster,checks).passed,true);
assert.equal(gate(roster,checks).written,0);
assert.equal(summary([{scope:"unmatched",leads:[],discovery:checks.get(0)}]).confirmed,0);
const d="kait.jp",base="https://www.kait.jp/",pdf=base+"timetable.pdf";
assert.equal(cleanLink(base+"faculty?utm_source=chatgpt.com"),base+"faculty");
assert(!publicURL(cleanLink(base+"faculty?utm_source=chatgpt.com&token=1"),d));
assert.equal(publicURL(pdf,d),"");
assert.equal(publicURL(pdf,d,undefined,true),pdf);
for(const u of ["https://kait.jp.example.org/file.pdf","https://127.0.0.1/file.pdf",base+"admin/a.pdf",base+"f.pdf?token=1",base+"x.exe.pdf"])
  assert.equal(publicURL(u,d,undefined,true),"");
const publicPage="https://www.shonan-it.ac.jp/teachers/graduate-machine/";
const fixture=await collectDirectories({document:async url=>({url,checkedAt:10,
  html:"<title>大学院工学研究科 教員紹介</title><main><p>検証 太郎 教授</p></main>"})},[publicPage]);
assert.equal(cachedDirectories(fixture,11).size,1);
assert.equal(cachedDirectories(fixture,86400011).size,0);
assert.equal(cachedDirectories("bad data").size,0);
const fromCache=await explorer({document:async()=>undefined},()=>false,null,null,cachedDirectories(fixture,11))(
  {name:"検証太郎",school:"湘南工科大学",faculty:"工学研究科"},null,true);
assert.equal(fromCache.teaching.cached,true);
assert.equal(fromCache.teaching.at,10);
const q={name:"検証太郎",school:"神奈川工科大学"},dep="工学研究科";
const page=(html,url=base)=>parseCampus({url,html,checkedAt:42},d);
const read=doc=>inspect(doc,q.name,dep);
const body="<title>工学研究科 教員紹介</title><main><p>検証 太郎 准教授</p></main>";
assert.equal(read(page(body)).kind,"roster");
for(const text of ["退職","名誉教授","卒業生","学歴","助手","学生","太郎教授"])
  assert.equal(read(page(body.replace("准教授",text))),undefined);
assert(!read(page(body.replace("工学","文学"))));
assert(!read(page(body,base+"archive/old/")));
const json={name:q.name,jobTitle:"教授",affiliation:{name:dep}};
assert.equal(read(page('<script type="application/ld+json">'+JSON.stringify(json)+'</script>')).kind,"embedded");
assert(!read(page('<script>document.body.innerText="検証太郎 教授 工学研究科"</script>')));
assert(!read(page('<script type="application/json">'+JSON.stringify([{...json,jobTitle:"学生"},{...json,name:"別人"}])+'</script>')));
const timetable=year=>read({url:pdf,pages:[dep+" "+year+"年度 時間割 担当教員\n演習 2 検証 太郎 1"]});
assert.equal(timetable(2026).kind,"timetable");
assert(!timetable(2023));
let calls=0;
const api=discovery("test",{},()=>false,async(url,init)=>{
  const b=JSON.parse(init.body);
  assert(!b.input.includes("@"));assert.equal(b.store,false);calls++;
  return Response.json({output:[{type:"web_search_call",status:"completed",action:{sources:[
    {url:base+"staff"},{url:"https://other.ac.jp/staff"},{url:"https://jglobal.jst.go.jp/detail?JGLOBAL_ID=123456789012345678"}]}}]});
});
const lookup=explorer({document:async url=>url===base+"staff"?{url,html:body}:undefined},()=>false,api.search,async()=>"contradicted");
const result=await lookup({...q,faculty:dep,mail:"private@example.test"},null,true);
assert(!result.teaching);assert(result.candidate);assert.equal(result.webLinks,1);assert.equal(result.jglobal.length,1);
await api.search(q,dep,d,true);
await api.search({...q,name:"a@example.test"},dep,d,true);
await api.judge(q,dep,"staff@example.test");
assert.equal(calls,1);
const off=discovery("test",{usage:{...limits}},()=>false,()=>assert.fail());
assert.equal(await off.search(q,dep,d,true),undefined);
console.log("PASS sample threshold, controls, directory, PDF, dynamic pages, negative evidence, AI conflicts, query privacy and limits");
