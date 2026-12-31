import assert from "node:assert/strict";
import {cohort,summary} from "../railway/university-individual.mjs";
import {terms,examine} from "../railway/university-individual-search.mjs";
import {campusForm,publicURL} from "../railway/university-http.mjs";
const rows=[];
for(const [scope,n] of Object.entries({indexOnly:8931,linked:2254,unreadable:418,noRoute:159,matched:1623}))
  for(let i=0;i<n;i++)rows.push({scope,id:String(rows.length+1)});
const report={started:1798725201210,at:1798728152826,queueDrained:true,final:true,sample:13385,unmatched:11762,hits:1623};
const chosen=cohort({rows,report});
assert.equal(chosen.length,11762);
assert(!chosen.some(p=>p.scope==="matched"));
assert.throws(()=>cohort({rows,report:{...report,final:false}}));
rows[0].id=rows[1].id;assert.throws(()=>cohort({rows,report}));
const row={name:"検証 甲",school:"名古屋大学",faculty:"工学研究科",mail:"abc@nagoya-u.ac.jp",id:"1",scope:"indexOnly",number:1};
const d="nagoya-u.ac.jp",home="https://profs.provost.nagoya-u.ac.jp/html/1234_ja.html";
const p={...row,key:"検証甲",rawSchool:row.school,unique:true,domain:d,mailUnique:true,campusMail:true,urls:[],hits:[]};
p.siteNames=new Map([[p.key,[p]]]);
assert.equal(terms({...row,name:"abc@example.com"}),undefined);
assert.equal(campusForm(d,"xx&mail=not-public"),"");
assert.equal(publicURL(campusForm(d,"検証甲"),d),"");
const client={search:async(d,n)=>({url:campusForm(d,n),checkedAt:1,html:'<a href="'+home+'">検証　甲</a>'}),
  read:async url=>({url,checkedAt:2,html:"<title>研究者詳細 - 検証　甲</title><main><div class='name-gng'>検証　甲</div><p>大学院工学研究科 教授</p><p>abc [at] nagoya-u.ac.jp</p></main>"})};
const api={authors:async q=>{assert(!JSON.stringify(q).includes("@"));return []},identities:async()=>[]};
const review=(base=p,c=client,a=api)=>examine(row,base,c,a,()=>false);
const hit=await review();
assert.equal(hit.grade,"S");
assert.equal(hit.scope,"matched");
assert.equal(hit.bestURL,home);
assert.equal(summary([hit]).confirmed,1);
assert.equal(p.hits.length,0);
for(const patch of [{unique:false},{inferred:true},{mailUnique:false},{mail:"different@nagoya-u.ac.jp"}])
  assert.notEqual((await review({...p,...patch})).grade,"S");
const leads=await review(p,{...client,read:async()=>undefined},{authors:async()=>[{doi:"placeholder",school:true}],identities:async()=>[]});
assert.equal(leads.queried,true);assert.notEqual(leads.grade,"S");assert.equal(leads.scope,"unmatched");
const unavailable=await review(p,{search:async()=>undefined},{authors:async()=>undefined,identities:async()=>undefined});
assert.equal(unavailable.searchFailure,true);assert.equal(summary([unavailable]).searched,0);
console.log("PASS frozen scope, public terms, university-only proof, four checks, failures vs no matches");
