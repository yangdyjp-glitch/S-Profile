import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import {cellLabel,parseCatalog,columns} from "../railway/professor-catalog.mjs";
const rich={richText:[{text:"示例 "},{text:"教师"}]};
assert.equal(cellLabel({hyperlink:"https://example.invalid",text:rich}),"示例 教师");
assert.equal(cellLabel({formula:"test",result:{text:rich}}),"示例 教师");
assert.equal(cellLabel({unknown:true}),"");
const wb=new ExcelJS.Workbook(), sheet=wb.addWorksheet("Cases");
sheet.addRow(columns);
for(const n of ["[object Object]",rich,"老师[object Object]"])sheet.addRow(["示例大学","示例学部","","demo@example.invalid",n]);
const parsed=await parseCatalog(await wb.xlsx.writeBuffer());
assert.deepEqual(parsed.records.map(r=>r.name),["示例 教师"]);
assert.equal(parsed.rejected.length,2);
console.log("Cell tests passed");
import {planReview,verifyReview} from "../railway/professor-identity-review.mjs";
import {digest} from "../railway/professor-ai.mjs";
const state={seq:1,people:new Map(),choices:new Map([["a",{ids:["bad","ok"]}]]),sources:new Map(),files:new Map([["file",{catalog:true}]])};
const email="p@example.ac.jp",school="示例大学",name="例田 太郎";
for(const id of ["bad","ok"]){
  state.people.set(id,{id});
  state.sources.set(id,{id,professor:id,file:"file",sheet:"s",row:2,modified:"",historical:true,catalog:true,email,school,name:id==="ok"?name:"[object Object]"});
}
const store={professorEvidence:()=>[]};
const evidence={seq:1,fingerprint:digest([Array.from(state.sources.values(),s=>[s.id,s.name,school,email])]),
  repairs:new Map([["bad",{target:"ok",name}]]),notes:new Map()};
const plan=planReview(state,store,evidence,[]);
assert.equal(plan.summary.archived,1);
assert.equal(verifyReview(plan.work,store,plan.summary),0);
assert.deepEqual(plan.work.choices.get("a").ids,["ok"]);
assert.equal(plan.work.sources.get("bad").professor,"ok");
assert.equal(state.sources.get("bad").professor,"bad");
assert.throws(()=>planReview(state,store,{...evidence,seq:2},[]),/档案/);
state.people.set("bad",{id:"bad",manual:{name:"[object Object]",email,school}});
assert.equal(planReview(state,store,evidence,[]).summary.archived,0);
console.log("Identity guards passed");
import {catalogName} from "../railway/professor-catalog.mjs";
assert.equal(catalogName("例田 太郎\n\n生物学\n科学史"),"例田 太郎");
assert.equal(catalogName("例田 太郎\n\n例田 次郎"),"例田 太郎\n\n例田 次郎");
