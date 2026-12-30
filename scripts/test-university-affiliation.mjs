import assert from "node:assert/strict";
import {currentAffiliation,profileAffiliation} from "../railway/university-affiliation.mjs";
import {extract,classify} from "../railway/university-pilot.mjs";

const expected={school:"京都大学",faculty:"エネルギー科学研究科",major:"エネルギー変換科学専攻"};
const line="京都大学 大学院エネルギー科学研究科 エネルギー変換科学専攻 教授";
const person={name:"Sample Person",school:expected.school,faculty:expected.faculty,domain:"example.ac.jp",unique:true};
assert.deepEqual(currentAffiliation(line,person),expected);
assert.deepEqual(profileAffiliation(["所属","京都大学","大学院エネルギー科学研究科","エネルギー変換科学専攻","教授"],person),expected);
assert.deepEqual(profileAffiliation(["所属："+line],person),expected);
for(const lines of [["学歴","所属",line],["研究分野",line],["所属学会",line],["所属",line,"所属",line],["所属",line+" 退職"],["所属",line.replace("教授","別専攻 教授")],["学位",line],["所属","大学院工学研究科 機械専攻 教授"],["所属","別大学 大学院エネルギー科学研究科 エネルギー変換科学専攻 教授"]]){
  assert.equal(profileAffiliation(lines,person),null);
}
const page={url:"https://example.ac.jp/profile",html:"<title>Sample Person</title><main><h1>Sample Person</h1><dl><dt>所属</dt><dd><a>京都大学</a> 大学院エネルギー科学研究科 エネルギー変換科学専攻 教授</dd></dl></main>"};
const hits=extract(person,page).evidence;
assert.deepEqual(hits[0]?.affiliationCandidate,expected);
assert.deepEqual(classify(person,hits),classify(person,hits.map(({affiliationCandidate,...rest})=>rest)));
assert.equal(extract({...person,unique:false},page).evidence[0]?.affiliationCandidate,undefined);
assert.equal(extract(person,{...page,url:"https://researchmap.jp/example"}).evidence.length,0);
console.log("PASS current affiliation, history, conflicting data, identity, host restrictions and score isolation");
