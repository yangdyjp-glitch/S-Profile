import assert from "node:assert/strict";
import {classify} from "../railway/university-pilot.mjs";
import {matchPrevious} from "../railway/university-pilot-input.mjs";
import {checkDetails,reviewPage,saveDetails,readDetails} from "../railway/university-review-detail.mjs";
import {join} from "node:path";
import {mkdtemp,mkdir,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
const p={domain:"example.ac.jp",mail:"test@example.ac.jp",mailUnique:true,unique:true,school:"例大学",name:"Test Person",faculty:"文学研究科"};
const h={kind:"profile",url:"https://www.example.ac.jp/person",department:true,exactMail:true,role:""};
const roster={kind:"directory",url:"https://www.example.ac.jp/list",ref:h.url,role:"講師"};
const d={};
assert.equal(classify(p,[h,roster],d).grade,"S");assert.deepEqual(d.points,[20,20,40,10,0,10]);
for(const role of ["","教授","准教授"]){
 const hits=[{...h,role},roster];
 assert.equal(classify(p,hits).grade,"S");
 assert.equal(classify({...p,unique:false},hits).reason,"sameName");
 assert.equal(classify(p,[...hits,{...roster,mailConflict:true}]).reason,"conflict");
 assert.notEqual(classify(p,[{...h,role,exactMail:false},roster]).grade,"S");
 assert.notEqual(classify(p,[{...h,role,department:false},roster]).grade,"S");
}
const records=Array.from({length:500},(_,i)=>({...p,id:"t"+i,home:h.url,homeUnique:true}));
const prev={report:{started:1798631626247,until:1798638826247,final:true,allProcessed:true,detailRows:500},rows:records.map((x,i)=>({id:x.id,number:i+1,grade:"B",best:80})).reverse()};
const people=matchPrevious([...records].reverse(),prev);
assert.deepEqual(people.map(r=>r.id),records.map(r=>r.id));
assert.throws(()=>matchPrevious(records.slice(1).concat([{id:"substitute"}]),prev),/stale/);
assert.throws(()=>matchPrevious(records,{...prev,rows:prev.rows.map(r=>({...r,id:"dup"}))}),/baseline/);
let last;
const report=await checkDetails({people,started:2000,now:()=>2500,entries:[],read:async url=>({url,html:url===h.url?"<h1>Test Person</h1><p>文学研究科 test@example.ac.jp</p>":"<p>Home</p>"}),closed:()=>false,save:async s=>{last=s},progress:()=>{}});
assert.equal(report.comparison.paired,500);assert.equal(report.comparison.byTitle,500);
assert.equal(report.comparison.previousGrades.B_S,500);assert.equal(report.comparison.byTitleGrades.B_S,500);
assert.equal(report.written,0);assert.equal(report.comparison.titleMissing,500);
const root=await mkdtemp(join(tmpdir(),"comparison-test-"));
try{
 const dir=join(root,"s-profile"),env={RAILWAY_VOLUME_MOUNT_PATH:root};await mkdir(dir);
 await writeFile(join(dir,".faculty-check-v2-20261230.json"),JSON.stringify(prev));
 await saveDetails(dir,last);
 assert.deepEqual(await readDetails(dir,true),prev);
 assert.equal((await reviewPage(env,{run:"previous"})).rows[0].grade,"B");
 assert.equal((await reviewPage(env,{run:"current",delta:"title"})).rows[0].grade,"S");
}finally{await rm(root,{recursive:true,force:true})}
console.log("PASS exact 500 IDs, no substitutions, preserved baseline, same-evidence comparison, role-neutral scores and identity guards");
