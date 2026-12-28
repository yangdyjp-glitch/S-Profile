import assert from "node:assert/strict";
import {keywordsOf, keywordStats} from "../railway/professor-keywords.mjs";
import {summarize} from "../railway/professor-records.mjs";
const passage="時系列分析、構造的計量経済モデルの識別ならびに推定、有限混合モデルの識別ならびに推定を研究課題としている。　時系列分析に関しては、長期記憶性パラメータのセミパラメトリック推定、長期記憶性を持つ時系列データにおける共和分解析などを研究してきた。　構造的計量経済モデルに関しては、動学的離散選択モデルのノンパラメトリック識別可能性、ブートストラップ法の構造的計量経済モデルへの応用、動学的離散選択モデルの逐次的推定法などを研究してきた。";
const out=keywordsOf(passage);
assert(out.includes("時系列分析")&&out.includes("動学的離散選択モデル")&&!out.includes("してきた"));
assert.equal(keywordsOf("𠮷".repeat(100)),"𠮷".repeat(100));
for(const s of [passage,"𠮷".repeat(101),"長".repeat(1200),"分析、材料、".repeat(40),"αβ γδ ".repeat(45)]){
  assert(Array.from(keywordsOf(s)).length<=100);
  assert.equal(keywordsOf(keywordsOf(s)),keywordsOf(s));
}
const src={keywords:out,originalKeywords:passage,professor:"id"},person={id:"id"};
const state={sources:new Map([["s",src]]),people:new Map([["id",person]])};
assert.deepEqual(keywordStats(state),{people:1,shortened:1,over:0,max:Array.from(out).length,storedOver:0});
for (const p of [{...person,edits:{keywords:passage}},{...person,academicReview:{values:{keywords:passage}}}]){
  const got=summarize(p,[],new Map()).profile;
  assert.equal(got.keywords,out);assert.equal(got.reviewDate,undefined);
}
console.log("PASS keywords",out,Array.from(out).length);
