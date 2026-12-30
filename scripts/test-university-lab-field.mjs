import assert from "node:assert/strict";
import {labFieldCandidate} from "../railway/university-lab-field.mjs";
const lab="https://www.example.ac.jp/ling/";
const p=Object.freeze({domain:"example.ac.jp",lab,verifiedLabLink:true,major:"総合人間学専攻"});
const page={url:lab,html:"<h2>東北大学大学院文学研究科・文学部</h2><h1>言語学研究室</h1><h2>Department of Linguistics, Tohoku University</h2>"};
assert.deepEqual(labFieldCandidate(p,page),{field:"语言学",labName:"言語学研究室",url:lab,basis:"lab-heading",reviewOnly:true});
assert.equal(p.major,"総合人間学専攻");
for(const props of [{verifiedLabLink:false},{ambiguous:true},{conflict:true},{field:"音声学"},{keywords:"音韻論"},{labName:"心理学研究室"},{lab:lab+"other/"}]){
  assert.equal(labFieldCandidate({...p,...props},page),null);
}
for(const html of ["<h1>総合人間学専攻</h1>","<h2>山田研究室</h2>","<h1>言語学研究室</h1><h2>心理学研究室</h2>","<a><b>言語学研究室</b></a>","<title>研究室一覧</title><b>言語学研究室</b>"]){
  assert.equal(labFieldCandidate(p,{...page,html}),null);
}
console.log("PASS broad field from linked lab, conflicts, major preservation, no overwrites");
