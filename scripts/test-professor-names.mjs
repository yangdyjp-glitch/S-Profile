import assert from "node:assert/strict";
import { reviewNames, schoolKey } from "../railway/professor-names.mjs";
import { reportTotals } from "../railway/professor-scan.mjs";

assert.equal(schoolKey(" 国立大学法人東京大学院 "), schoolKey("东京大学"));
assert.equal(schoolKey("広島大学"), schoolKey("广岛大学"));
assert.notEqual(schoolKey("東京大学"), schoolKey("東京大学院大学"));
assert.notEqual(schoolKey("東京工業大学"), schoolKey("東京科学大学"));
const records = [];
function pair(name, a, b, hints = {}) {
  for (const [i, school] of [a, b].entries())
    records.push({
      name: i ? name : name + " ",
      school,
      row: 3 + i,
      file: "file-" + i,
      lab: hints.lab?.[i] || "",
      email: hints.email?.[i] || "",
      faculty: hints.faculty?.[i] || "",
      note: "敏感备注",
      reply: "私人回信",
    });
}
pair("甲", "东京大学", "東京大学", { faculty: ["工学部", "工學部"] });
pair("乙", "", "大阪大学");
pair("丙", "甲大学", "乙大学", {
  lab: ["https://faculty.abc.ac.jp/profile/9", "https://abc.ac.jp/"],
});
pair("丁", "甲大学", "乙大学", {
  lab: ["https://www.abc.ac.jp/alpha/", "http://abc.ac.jp/alpha"],
});
pair("戊", "甲大学", "乙大学", {
  lab: ["https://sub.one.ac.jp/a", "https://two.ac.jp/b"],
});
pair("己", "甲大学", "乙大学", { email: ["office@ex.jp", "office@ex.jp"] });
pair("庚", "甲大学", "乙大学", { email: ["personal@ex.jp", "personal@ex.jp"] });
pair("辛", "甲大学", "乙大学", { email: ["foo@ex.jp", "bar@ex.jp"] });
pair("壬", "甲大学", "乙大学", {
  lab: ["https://test.ac.jp/group", "https://test.ac.jp/group"],
});
pair("癸", "甲大学", "甲大学", { lab: ["https://test.ac.jp/group", ""] });
pair("先生", "甲大学", "乙大学");
pair("未", "　甲大学", "甲大学");
pair("朱", "甲大学", "乙大学", {
  lab: ["https://one.ac.jp/", "https://one.ac.jp/"],
});
pair("童", "甲大学", "乙大学", {
  lab: ["https://www.abc.ac.jp/second", "https://www.abc.ac.jp/second"],
});
records.push({
  name: "童",
  school: "丙大学",
  row: 5,
  file: "file-1",
  faculty: "",
  email: "",
  lab: "",
});
const files = [
  { id: "file-0", version: "3" },
  { id: "file-1", version: "2" },
];
const previous = {
  mode: "preview",
  done: true,
  files: [
    { id: "file-0", version: "1" },
    { id: "file-9", version: "2" },
  ],
  totals: { sameNameDifferentSchool: 3 },
};
const report = reviewNames(records, files, previous);
const name = (v) => report.groups.find((g) => g.name === v);
const kinds = Object.fromEntries(
  report.groups.map((g) => [g.name, g.category]),
);
assert.equal(
  report.groups.length,
  reportTotals(files, records).sameNameDifferentSchool,
);
assert.equal(report.totals.groups, 12);
assert.equal(report.totals.rows, 25);
assert.equal(report.totals.blankGroups, 1);
assert.equal(report.totals.nonEmptyMultiple, 11);
assert.equal(report.totals.commonLab, 1);
assert.equal(report.totals.commonMail, 1);
assert.equal(report.totals.conflictingMail, 1);
assert.equal(report.baseline.changed, 1);
assert.equal(report.baseline.added, 1);
assert.equal(report.baseline.removed, 1);
assert.equal(kinds.甲, "variant");
assert(name("甲").sameFaculty);
assert.equal(kinds.乙, "missing");
assert.equal(kinds.丁, "linked");
assert.equal(kinds.戊, "distinct");
assert.equal(kinds.庚, "linked");
assert.equal(kinds.先生, "placeholder");
for (const key of ["丙", "己", "辛", "壬", "朱", "童"])
  assert.equal(kinds[key], "unresolved", key);
assert.equal(name("壬").sharedUrl, true);
assert(!/敏感备注|私人回信|@|https?:|\/alpha/.test(JSON.stringify(report)));
console.log(
  "Name review passed: matching, evidence scope, ambiguity, version comparison, redaction.",
);
