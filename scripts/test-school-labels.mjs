import { labelOf, catalogOptionLabel, schoolChoices, similarSchool } from "../lib/profile/model.ts";
import { placeholderSchool } from "../railway/professor-store.mjs";
import { universityRows, vocationalRows, schoolLabel, schoolTableLabel, schoolMatches, schoolContains, university } from "../lib/profile/universities.mjs";
import { legacyPage, coverage } from "../railway/professor-pages.mjs";

function check(ok, description) {
  if (!ok) throw Error(description);
}
for (const [ja, zh, ...other] of [...universityRows, ...vocationalRows]) {
  check(!/[ぁ-ヿ]/.test(zh), ja);
  for (const alias of [ja, zh, ...other, zh+"（"+ja+"）", ja+" / "+zh]) {
    check(schoolTableLabel(alias) === zh, "table " + alias);
    check(schoolLabel(alias) === zh+"（"+ja+"）", alias);
  }
}
for (const [alias, ja] of [["新泻大学","新潟大学"],["琦玉大学","埼玉大学"],["京都工芸纎維大学","京都工芸繊維大学"],["文化学院大学","文化学園大学"],["庆英义塾大学","慶應義塾大学"],["关西学园大学","関西学院大学"]]) {
  check(university(alias)?.ja === ja, alias);
}
check(university("芝浦工大")?.ja === "芝浦工業大学" && university("ICU大学")?.ja === "国際基督教大学","initials");
check(university("立 教 大 学 文 学 部","test@dept.rikkyo.ac.jp")?.ja==="立教大学","mixed cell");
check(!university("立教大学/東京大学","test@rikkyo.ac.jp"), "mixed schools");
check(!university("名册待核对","test@rikkyo.ac.jp"), "domain alone");
for (const [name,n] of [["九州大学",3],["立教大学",6]]) {
  check(university([...name.repeat(n)].join("\n"))?.ja === name, "stacked cells");
}
check(!university("京都大学東京大学京都大学"),"mixed repetitions");
check(university("G S I S","example@dept.tohoku.ac.jp")?.ja==="東北大学" &&
  !university("GSIS","example@other.ac.jp"),"program code");
const checkMissing = (attributes = {}, row = {}) =>
  placeholderSchool({email:"test@dept.tohoku.ac.jp",school:"xxxx",...attributes}, {}, [{catalog:true,...row}], new Map());
check(checkMissing().schoolProof === "pending", "a mailbox alone is insufficient");
check(checkMissing({lab:"https://research.tohoku.ac.jp/about"}).schoolDisplay === "東北大学", "official page");
check(checkMissing({}, {sheet:"东北大学 研究科"}).schoolDisplay === "東北大学", "sheet");
check(checkMissing({lab:"https://tohoku.ac.jp.example.com"}).schoolProof === "pending", "not an official source");
check(checkMissing({lab:"https://www.kyoto-u.ac.jp/",reference:"https://www.tohoku.ac.jp/"}).schoolProof === "pending", "conflict");
const rows = ["早稻田大学","早稲田大学","早稻田大学（早稲田大学）","学校法人 早稲田大学大学院",
  "Waseda University","早大","京都大学","京都市立芸術大学","京都芸術大学","東京科学大学","東京理科大学",
  "東京工業大学","横浜市立大学","横滨国立大学","東京都立大学","首都大学東京","大阪大学","大阪公立大学",
  "大阪市立大学","大阪府立大学","奈良先端科学技術大学院大学","未核实校名",""].map((school,i) =>
    ({id:String(i),school,name:"同名",status:i%2?"可联系":"暂停联系"}));
const copy = JSON.stringify(rows);
const list = legacyPage(rows, {schools:"1"}).schools;
check(list.length===13 && list.includes("京都大学（京都大学）"), "unique filters");
for (const school of ["早大","早稻田大学","早稲田大学","早稻田大学（早稲田大学）"]) {
  check(legacyPage(rows,{school,page:0}).count===6, school);
  check(legacyPage(rows,{q:school,page:0}).count===6, "query "+school);
}
check(legacyPage(rows,{q:"学校法人 早稲田大学大学院",page:0}).count===6,"school search");
check(legacyPage(rows,{school:"早大",status:"可联系",page:0}).count===3,"status");
check(legacyPage(rows,{school:"东京都立大学",page:0}).count===2,"renamed");
check(legacyPage(rows,{school:"NAIST",page:0}).count===1,"graduate school");
check(!university("東京大学（京都大学）") && !university("東京大学院大学"),"conflicts");
check(schoolMatches({name:"東京大学"},"东京大学") && !schoolMatches({name:"東京大学"},"東京都立大学"),"match");
check(schoolContains({name:"早稻田大学"},"稲田"),"partial");
check(JSON.stringify(rows)===copy, "originals");
const report = coverage(rows.map(r=>r.school));
check(report.groups===13 && report.variants===4 && report.empty===1 && report.unresolved===1,"coverage");
const merged = ["東京工業大学","東京科学大学","Tokyo Tech","东工大","TiTech",
  "東京科学大学（旧東京工業大学）","东京工业大学（東京工業大学）","东京科学大学（東京科学大学）",
  "国立大学法人東京工業大学大学院","原东京工业大学","Science Tokyo"];
const schools = ["東京工業大学","東京医科歯科大学","東京科学大学","東京理科大学","東京医科大学","東京工科大学","東京大学"];
const records = schools.map((school,i)=>({school,name:"同名",id:String(i)}));
for (const alias of merged) {
  check(schoolLabel(alias)==="东京科学大学（東京科学大学）",alias);
  for (const key of ["school","q"]) {
    const result = legacyPage(records,{page:0,[key]:alias});
    check(result.people.map(p=>p.id).join() === "0,2",key+" "+alias);
  }
}
for (const alias of ["東京医科歯科大学","东京医科齿科大学","TMDU","东京医科牙科大学","東京科学大学（旧東京医科歯科大学）","东京医科齿科大学（现东京科学大学）","国立大学法人東京医科歯科大学大学院","Tokyo Medical and Dental University"]) {
  check(schoolLabel(alias)==="东京医科齿科大学（東京医科歯科大学）",alias);
  for (const key of ["school","q"]) {
    const result = legacyPage(records,{page:0,[key]:alias});
    check(result.people.map(p=>p.id).join() === "1",key+" "+alias);
  }
}
check(legacyPage(rows,{school:"大阪府立大学",page:0}).count===3,"Osaka merger");
check(schoolLabel("学習院女子大学")===schoolLabel("学習院大学"),"Gakushuin");
check(schoolLabel("九州芸術工科大学")===schoolLabel("九州大学"),"Kyushu");
check(schoolLabel("大阪大学")!==schoolLabel("大阪公立大学"),"separate universities");
check(schoolLabel("岐阜大学")!==schoolLabel("名古屋大学"),"separate schools with one operator");
check(!university("東京工業大学（東京医科歯科大学）"), "conflicting former affiliations");
check(schoolTableLabel("東京工業大学（東京医科歯科大学）") === "東京工業大学（東京医科歯科大学）", "preserve conflicting names");
check(schoolTableLabel("学校待核实（所属大学未確認）") === "学校待核实", "pending");
check(schoolTableLabel("GSIS", "example@dept.tohoku.ac.jp") === "东北大学", "verified school");
check(schoolTableLabel("未核实校名") === "未核实校名" && schoolTableLabel("") === "", "unverified or empty");
const catalog = records.map(p=>({...p,name:p.school,active:true,kind:"school",aliases:[]}));
check(labelOf(catalog,"0") === "东京科学大学" && labelOf(catalog,"1") === "东京医科齿科大学", "application table");
check(labelOf(catalog,"0","",schoolLabel) === "东京科学大学（東京科学大学）", "bilingual export");
check(catalogOptionLabel(catalog[0]) === "东京科学大学", "picker label");
const grouped = schoolChoices(catalog);
check(grouped.length===6 && grouped[0].id==="2" && schoolContains(grouped[0],"东京工业"), "picker");
check(schoolChoices(catalog,"0")[0].id==="0","preserve existing link");
check(!schoolContains(grouped[0],"TMDU") && !similarSchool({school:"0"},{school:"1"},catalog),"independent medical school");
check(similarSchool({school:"0"},{school:"2"},catalog) &&
  !similarSchool({school:"0",faculty:"医学"},{school:"2",faculty:"工学"},catalog),"applications");
const additions = ["东京MODO学园（专门学校）", "青山ファッションカレッジ", "桃山学园大学"];
const labels = additions.map(name => schoolTableLabel(name));
check(labels.join("|") === "东京MODE学园|青山时装专门学校|桃山学院大学", "catalog display");
const updated = coverage(additions.concat(labels));
check(updated.known === 6 && updated.unresolved === 0 && updated.groups === 3, "catalog aliases");
check(schoolContains({name:"桃山学院大学"}, "桃山学园大学"), "original spelling remains searchable");
check(!schoolMatches({name:"青山学院大学"}, additions[1]), "separate Aoyama schools");
check(!university("大阪モード学園") || university("大阪モード学園") !== university(additions[0]), "Tokyo campus only");
console.log("school checks passed", universityRows.length, "vocational", vocationalRows.length);
