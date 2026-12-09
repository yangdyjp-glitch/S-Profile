import assert from "node:assert/strict";
import { missingOrderMonth, orderPeriodLabel, studentList } from "../lib/profile/student-list.ts";

const students = [
  ["a", "林安", "2026-06", 4], ["b", "陈林", "2026-06", 0], ["c", "路平", "2026-12", 3],
  ["d", "路晨", "2025-06", 1], ["e", "张元", "", 2], ["f", "邱同", "2026-13", 0],
].map(([id, name, orderMonth, serviceCount]) => ({ id, name, orderMonth, serviceCount,
  institutionIds: new Set(), institutionName: "", location: "", language: "", managerName: "" }));
const list = (period = "", term = "", entries = [], sort = null) => studentList(students, term, new Set(entries), sort, period);
const ids = view => view.rows.map(row => row.id).sort();
const group = list("2026");
assert.deepEqual(group.years, ["2026", "2025"]);
assert.deepEqual(ids(group), ["a", "b", "c"]);
assert.equal(group.counts.get(""), 6);
assert.equal(group.counts.get("2026"), 3);
assert.equal(group.counts.get("2026-06"), 2);
assert.equal(group.counts.get("2025-06"), 1);
assert.equal(group.counts.get(missingOrderMonth), 2);
assert.deepEqual(ids(list("2026-06")), ["a", "b"]);
assert.deepEqual(ids(list("2025-06")), ["d"]);
assert.deepEqual(ids(list(missingOrderMonth)), ["e", "f"]);
assert.deepEqual(list("2026-07").rows, []);
assert.deepEqual(list("2026-07").counts, group.counts);
const searched = list("2026-06", "林", ["a", "c", "c", "d"]);
assert.deepEqual(ids(searched), ["a", "b"]);
assert.equal(searched.counts.get(""), 4);
assert.equal(searched.counts.get("2026"), 3);
assert.equal(searched.counts.get("2025"), 1);
assert.deepEqual(list("2025-06", "林").years, group.years);
assert.deepEqual(ids(list("2026", "无匹配")), []);
assert.deepEqual(list("2026-06", "", [], {field: "serviceCount", direction: "ascending"}).rows.map(s => s.id), ["b", "a"]);
assert.deepEqual(studentList([], "", new Set(), null, "2024-11").years, ["2024"]);
assert.equal(orderPeriodLabel("2026"), "2026年全年");
assert.equal(orderPeriodLabel("2026-06"), "2026年6月");
assert.equal(orderPeriodLabel(missingOrderMonth), "签单年月待补");
