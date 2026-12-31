import assert from "node:assert/strict";
import { verifyLinks, address, inspect, personName } from "../railway/professor-address-audit.mjs";

const example={name:"髙橋 太郎",school:"東京工業大学",faculty:"理学部",email:"sample@EXAMPLE.AC.JP",title:"准教授"};
function run(first={},second={},change=()=>{}){
  const state={seq:1,people:new Map(),sources:new Map(),files:new Map([["file",{catalog:true}]]),choices:new Map()};
  const inputs=[{...example,...first},{...example,name:"高桥太郎（タカハシ タロウ）",title:"副教授",school:"东京科学大学",...second}];
  for(const [i,item] of inputs.entries()){
    const id=String(i);
    state.people.set(id,{id});
    state.sources.set(id,{...item,file:"file",sheet:"s",row:i,modified:"",catalog:true,historical:true,professor:id,id});
  }
  change(state);
  const before=structuredClone(state);
  const report=inspect(state,{professorEvidence:()=>[]},inputs.map((p,i)=>({...p,id:String(i),number:[817,13918][i],mail:address(p.email)})));
  assert.deepEqual(state,before);
  return report;
}
assert.equal(address(" Ａ＠ｘ.ＡＣ.ＪＰ "), "A@x.ac.jp");
assert.equal(personName("やまだ たろう"),personName("ヤマダタロウ"));
assert.equal(run().candidates.length,1);
assert.equal(run().stats.priority[0],"eligible");
assert.equal(run({},{school:"東京医科歯科大学"}).stats.holds.school,1);
assert.equal(run({},{name:"佐藤 一郎"}).stats.holds.name,1);
assert.equal(run({},{email:"Sample@example.ac.jp"}).stats.groups,0);
assert.equal(run({},{email:"nsample@example.ac.jp"}).stats.multipleAddresses,1);
assert.equal(run({email:"office@example.ac.jp"},{email:"office@example.ac.jp"}).stats.holds.shared,1);
assert.equal(run({},{restriction:"停止联系"}).stats.holds.restriction,1);
assert.equal(run({},{},s=>s.choices.set("c",{ids:["0"]})).stats.holds.linked,1);
assert.equal(run({},{},s=>s.people.get("0").edits={name:"高橋 太郎"}).stats.holds.linked,1);
assert.equal(run({},{},s=>s.people.get("1").academicReview={url:"https://example.ac.jp/person",values:{}}).candidates[0].keep,"1");
assert.equal(run({},{},s=>s.sources.get("0").copies=[["x","file","s",3]]).stats.sourceRows,3);

const linked=run({},{},s=>{
  s.people.set("0",{id:"0",merged:"1",addressArchive:true});
  s.sources.get("0").professor="1";
});
assert.equal(linked.stats.archived,1);
assert.equal(linked.stats.dangling,0);
assert.equal(linked.stats.priority[0],"linked");
assert.equal(linked.stats.mergedWithDifferentAddresses,0);
assert.equal(linked.stats.mergedByScope.pending,1);
const moved=s=>{
  s.people.set("0",{id:"0",merged:"1",addressArchive:true});
  s.sources.get("0").professor="1";
};
assert.equal(run({},{email:"Sample@example.ac.jp"},moved).stats.caseOnly,1);
assert.equal(run({},{email:"sample2@example.ac.jp"},moved).stats.otherDifferences,1);
const links={people:new Map([["a",{merged:"b"}]]),sources:new Map([["s",{professor:"b"}]])};
const event=[{k:"sources",id:"s",old:{professor:"a",copies:[["s2"]]},row:{professor:"b",copies:[["s2"]]}},
  {k:"choices",old:{ids:["a","b"]},row:{ids:["b"]}}];
assert.deepEqual(verifyLinks(links,JSON.stringify(event)),{links:2,changedContent:0,missingLinks:0,choiceChanges:1,choiceMismatch:0,mailChanges:0});
links.people.set("a",{merged:"c"});
links.people.set("b",{merged:"c"});
assert.equal(verifyLinks(links,JSON.stringify(event)).missingLinks,1);
links.sources.set("s",{professor:"c"});
assert.equal(verifyLinks(links,JSON.stringify(event)).missingLinks,0);
assert.equal(verifyLinks(links,JSON.stringify(event)).choiceMismatch,0);
event[0].row.copies=[];
assert.equal(verifyLinks(links,JSON.stringify(event)).changedContent,1);
console.log("Private address review and journal checks passed");
