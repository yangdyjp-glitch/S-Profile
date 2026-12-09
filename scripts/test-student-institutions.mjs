import assert from "node:assert/strict";
import { institutionFilterLabel, missingInstitution, missingOrderMonth, studentArchiveData, studentList } from "../lib/profile/student-list.ts";
import { emptyService, emptyStudent } from "../lib/profile/model.ts";

const names = new Map([["a", "甲机构"], ["b", "乙机构"], ["c", "丙机构"]]);
const rows = [
  ["1", "沈同学", "2026-06", ["a", "a", "b"]], ["2", "陈同学", "2026-06", ["a"]],
  ["3", "郑同学", "2026-07", ["b"]], ["4", "张同学", "2025-06", []],
  ["5", "周同学", "", ["a"]], ["6", "史同学", "2025-06", ["c"]],
].map(([id, name, orderMonth, ids]) => ({
  id, name, orderMonth, institutionIds: new Set(ids), institutionName: [...new Set(ids)].map(id => names.get(id)).join("、"),
  language: "", managerName: "", location: "", serviceCount: ids.length,
}));
const list = (period = "", institution = "", term = "", entries = [], sort = null) =>
  studentList(rows, term, new Set(entries), sort, period, institution);
const ids = view => view.rows.map(row => row.id).sort();
const all = list();
assert.equal(all.institutionCounts.get(""), 6);
assert.equal(all.institutionCounts.get("a"), 3);
assert.equal(all.institutionCounts.get("b"), 2);
assert.equal(all.institutionCounts.get(missingInstitution), 1);
assert.deepEqual(ids(list("", missingInstitution)), ["4"]);
assert.deepEqual(ids(list("2026", "a")), ["1", "2"]);
assert.deepEqual(ids(list("2026-06", "b")), ["1"]);
assert.deepEqual(ids(list(missingOrderMonth, "a")), ["5"]);
const combo = list("2026-06", "a");
assert.equal(combo.institutionCounts.get(""), 2);
assert.equal(combo.institutionCounts.get("a"), 2);
assert.equal(combo.institutionCounts.get("b"), 1);
assert.equal(combo.counts.get(""), 3);
assert.equal(combo.counts.get(missingOrderMonth), 1);
const noMatch = list("2026-07", "a");
assert.deepEqual(noMatch.rows, []);
assert.equal(noMatch.institutionCounts.get("b"), 1);
assert.equal(noMatch.counts.get("2026-06"), 2);
const search = list("2026", "a", "沈", ["1", "3", "3"]);
assert.deepEqual(ids(search), ["1"]);
assert.equal(search.institutionCounts.get("b"), 2);
assert.equal(search.counts.get(""), 1);
const byInstitution = direction => list("", "", "", [], { field: "institutionName", direction }).rows;
assert.equal(byInstitution("descending").at(-1).id, "4");
assert.equal(byInstitution("ascending").at(-1).id, "4");
assert.equal(institutionFilterLabel(missingInstitution, names), "机构待补");
assert.equal(institutionFilterLabel("a", names), "甲机构");

const archives = ["x", "y", "z", "t"].map(id => ({ ...emptyStudent, id, name: id, manager: "mgr" }));
const services = [
  ["x", "a", "progress"], ["x", "a", "completed"], ["x", "b", "paused"], ["y", "old", "completed"],
  ["z", "mgr", "progress"], ["z", "missing-id", "progress"], ["x", "", "progress"],
].map(([studentId, channel, phase], i) => ({ ...emptyService, id: "s" + i, studentId, channel, phase, serviceType: i === 2 ? "teaching" : "application" }));
const catalogs = [
  ["a", "channel", "甲机构"], ["b", "channel", "乙机构"], ["unused", "channel", "未使用机构"],
  ["old", "channel", "旧机构", true], ["gone", "channel", "无记录的旧机构", true], ["mgr", "manager", "张老师"],
].map(([id, kind, name, deleted]) => ({ id, kind, name, deleted }));
const data = studentArchiveData(archives, services, catalogs);
assert.deepEqual([...data.students[0].institutionIds], ["a", "b"]);
assert.equal(data.students[0].serviceCount, 4);
assert.equal(data.students[0].managerName, "张老师");
assert.deepEqual(data.students[0].institutionName.split("、").sort(), ["甲机构", "乙机构"].sort());
assert.equal(data.institutionNames.get("old"), "旧机构（已删除）");
assert.equal(data.institutionNames.has("gone"), false);
assert.equal(data.institutionNames.has("unused"), true);
assert.deepEqual(ids(studentList(data.students, "", new Set(), null, "", missingInstitution)), ["t", "z"]);
const provisional = studentArchiveData(archives.map(student => ({...student,pendingInstitution:"unused"})), services, catalogs, "gone");
assert.equal(provisional.students.find(s => s.id === "t").institutionName,"未使用机构");
assert.equal(provisional.students.find(s => s.id === "t").serviceCount,0);
assert.deepEqual([...provisional.students.find(s => s.id === "z").institutionIds],[]);
assert.equal(provisional.institutionNames.get("gone"),"无记录的旧机构（已删除）");
assert.equal(provisional.students.find(s => s.id === "x").services.length,4);
