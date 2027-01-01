import assert from "node:assert/strict";
import {binding} from "../railway/faculty-identity.mjs";
import {openStorage} from "../railway/storage.mjs";
import {snapshot,change,rollback} from "../railway/professor-store.mjs";
import {formalRequest,auditFormal} from "../railway/formal-dedup.mjs";
import {mkdtempDisposable} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
const tmp=await mkdtempDisposable(join(tmpdir(),"dedup-"));
const storage=await openStorage(tmp.path);
try{
 const db=storage.DB,store={professorEvidence:()=>[]},admin={id:"qa",role:"admin"};
 const call=(input,get=false)=>formalRequest(db,store,admin,input,get);
 await assert.rejects(formalRequest(db,store,{role:"teacher"},{},true),/管理员/);
 await change(db,await snapshot(db),{actor:"qa",action:"seed",reason:"test"},s=>{
   s.files.set("f",{id:"f",catalog:true,version:"v"});
   for(const [id,name,email,school="示例大学",link=""] of [
    ["a","高田　弘 准教授","taka@a.example.ac.jp"],
    ["b","髙田弘 副教授","taka@b.example.ac.jp"],
    ["c","甲山 太郎","office@example.ac.jp","示例大学","faculty/taro.html"],
    ["d","乙山 二郎","office@example.ac.jp","示例大学","faculty/jiro.html"],
    ["e","髙田弘","taka@c.example.ac.jp","其他大学"],
    ["f","髙田弘","lab@example.ac.jp"],
    ["g","髙田弘","hide@example.ac.jp"],
    ["h","Mori Taku","mori@example.ac.jp"],
    ["i","Taku Mori","taku@example.ac.jp"],["j","Mori Taku","extra@example.ac.jp"]
   ]){
     const url="https://www.example.ac.jp/"+(link||(["h","i"].includes(id)?"faculty/testid":"members"));
     s.people.set(id,{id,...(id!=="g"&&id!=="j"&&{academicReview:{url,values:{}}})});
     s.sources.set(id,{id,name,email,school,title:"准教授",faculty:"工学研究科",professor:id,historical:true,catalog:true,file:"f",sheet:"s",modified:"",row:2});
   }
   s.choices.set("service",{ids:["a"]});
 });
 const raw=await snapshot(db);
 const {report,candidates}=auditFormal(raw,store);
 assert.equal(report.counts.formal,7);
 assert.equal(report.counts.schoolGroups,2);
 assert.equal(report.counts.mailGroups,1);
 assert.equal(report.counts.crossSchool,1);
 const c=candidates.find(e=>e.a.p.id==="a"&&e.b.p.id==="b");
 assert(c);assert.equal(c.reason,"");
 await assert.rejects(call({decisions:[{key:c.fingerprint,side:"B"}]}),/受保护/);
 const duo=candidates.find(e=>e.a.p.id==="h"&&e.b.p.id==="i");
 const opt={key:duo.fingerprint,side:"A",proof:"https://www.example.ac.jp/staff/mori",mail:"taku.mori@example.ac.jp",name:"Taku Mori"};
 await assert.rejects(call({decisions:[{...opt,mail:"taka@a.example.ac.jp"}]}),/已占用/);
 await assert.rejects(call({decisions:[{...opt,proof:""}]}),/提供依据|公开资料/);
 const corrected=await call({decisions:[opt]});
 assert.equal(corrected.events[0].mail,opt.mail);
 assert.equal(corrected.events[0].name,opt.name);
 const occupied=await call({decisions:[{...opt,name:"",mail:"extra@example.ac.jp"}]});
 assert.equal(occupied.after.formal,6);
 assert.equal(occupied.events.filter(e=>e.pending).length,1);
 assert.equal(occupied.events.length,2);
 const who={name:"Mori Taku",school:"示例大学",faculty:"工学研究科"};
 await change(db,await snapshot(db),{actor:"qa",action:"conflict",reason:"test"},s=>{
   s.people.set("j",{id:"j",identityCheck:{state:"conflict",basis:"同校同名，需区分档案",binding:binding(who)}});
 });

 const proposal={...opt,name:"",mail:"extra@example.ac.jp"};
 await assert.rejects(call({decisions:[{...proposal,proof:"https://other.invalid/staff/mori"}]}),/占用/);
 const vetted=await call({decisions:[proposal]});
 assert.equal(vetted.events.length,2);
 await change(db,await snapshot(db),{actor:"qa",action:"duplicate",reason:"test"},s=>{
   s.sources.set("j",{...s.sources.get("j"),ambiguous:true,lab:"https://group.example.ac.jp/lab/"});
 });
 const updated=await snapshot(db);
 await assert.rejects(call({decisions:[proposal]}),/名录佐证/);
 await assert.rejects(call({decisions:[{...proposal,labProof:"https://group.example.ac.jp/different/members"}]}),/名录佐证/);
 const accepted=await call({decisions:[{...proposal,labProof:"https://group.example.ac.jp/lab/members"}]});
 assert.equal(accepted.events.length,2);
 const decisions=[{key:c.fingerprint,side:"A"}];
 const preview=await call({decisions});
 assert.equal(preview.after.formal,6);
 await assert.rejects(call({decisions,commit:"stale"}),/重新预览/);
 const committed=await call({decisions,commit:preview.token});
 assert.equal(committed.events.length,1);
 assert.deepEqual(committed,await call({receipt:"2"},true));
 const after=await snapshot(db);
 assert.equal(after.sources.get("b").professor,"a");
 assert.equal(after.people.get("b").merged,"a");
 assert.deepEqual(after.choices,raw.choices);
 await rollback(db,after,"qa","formal-dedup-20270101-v2","test");
 const restored=await snapshot(db);
 for(const key of ["sources","people","choices"])assert.deepEqual(restored[key],updated[key]);
}finally{await storage.close();await tmp.remove()}
