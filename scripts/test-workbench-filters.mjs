import assert from "node:assert/strict";
import { emptyService, emptyStudent, emptyWorkspace } from "../lib/profile/model.ts";
import { columnFilterKeys, defaultFilters, serviceRows, workbenchList } from "../lib/profile/list.ts";

const student = (id, manager) => ({ ...emptyStudent, id, name: id, manager, location: "日本" });
const service = (id, studentId, fields = {}) => ({
  ...emptyService, id, studentId, phase: "progress", updatedAt: "2026-12-01", closures: [], ...fields,
});
const w = {
  ...emptyWorkspace,
  students: [student("甲", "m1"), { ...student("乙", "m2"), location: "中国" }, { ...student("丙", ""), location: "" }],
  services: [
    service("a", "甲", { teacher: "t1", channel: "x", status: "当期申请", progress: "发邮件中",
      projects: ["p1", "p2", "p1"], targets: ["2027-04", "2027-10", "2027-04"] }),
    service("b", "甲", { teacher: "t1", channel: "x", status: "延期", projects: ["p2"], targets: ["2027-10"], risk: "时间风险" }),
    service("c", "乙", { teacher: "t2", channel: "y", status: "当期申请", progress: "发邮件中", projects: ["p1"], targets: ["2027-04"] }),
    service("d", "丙"), service("paused", "甲", { phase: "paused", targets: ["2024-04"] }), service("admitted", "甲"),
    service("closed", "甲", { phase: "completed", closures: [{ kind: "closed_other", undone: true }, { kind: "refund" }] }),
    service("unspecified", "丙", { phase: "completed" }),
    service("teaching", "甲", { serviceType: "teaching" }),
  ],
  applications: [{ serviceId: "admitted", admitted: true, voided: false }, { serviceId: "d", admitted: true, voided: true }],
  entries: [{ serviceId: "b", body: "面谈安排", voided: false }, { serviceId: "a", body: "面谈安排", voided: true }],
};
const run = (filters = {}) => workbenchList(w, { ...defaultFilters, ...filters });
const base = run();
assert.equal(base.rows.length, 4);
assert.deepEqual(Object.fromEntries(base.counts.project.byValue), { p1: 2, p2: 2, none: 1 });
assert.deepEqual(Object.fromEntries(base.counts.intake.byValue), { "2027-04": 2, "2027-10": 2, none: 1 });
assert.deepEqual(Object.fromEntries(base.counts.manager.byValue), { m1: 2, m2: 1, none: 1 });
const combo = run({ teacher: "t1", project: "p1" });
assert.deepEqual(combo.rows.map(s => s.id), ["a"]);
assert.equal(combo.counts.project.total, 2);
assert.equal(combo.counts.project.byValue.get("p2"), 2);
assert.equal(combo.counts.teacher.byValue.get("t2"), 1);
assert.equal(combo.counts.intake.total, 1);
const empty = run({ teacher: "t2", manager: "m1" });
assert.equal(empty.rows.length, 0);
assert.equal(empty.counts.manager.byValue.get("m2"), 1);
assert.equal(empty.counts.teacher.byValue.get("t1"), 2);
assert.equal(empty.counts.project.total, 0);
const missingInProgress = { status: ["d"], intake: ["d"], project: ["d"], teacher: ["d"], manager: ["d"],
  progress: ["b", "d"], channel: ["d"], risk: ["a", "c", "d"], location: ["d"] };
for (const [key, expected] of Object.entries(missingInProgress)) {
  assert.deepEqual(run({ [key]: "none" }).rows.map(s => s.id).sort(), expected);
}
assert.deepEqual(Object.fromEntries(run({ phase: "completed" }).counts.closure.byValue), { refund: 1, none: 1 });
assert.deepEqual(run({ phase: "completed", closure: "none" }).rows.map(s => s.id), ["unspecified"]);
assert.equal(base.counts.intake.byValue.has("2024-04"), false);
assert.deepEqual([...run({ teacher: "t2" }).counts.intake.byValue.keys()], ["2027-04"]);
for (const filters of [{}, { channel: "x", location: "日本" }, { teacher: "t2", risk: "时间风险" },
  { q: "面谈安排" }, { phase: "paused" }, { phase: "completed", closure: "refund" }]) {
  for (const key of columnFilterKeys) {
    const counts = run(filters).counts[key];
    assert.equal(counts.total, run({ ...filters, [key]: "" }).rows.length, key);
    for (const [value, n] of counts.byValue) {
      assert(n > 0);
      assert.equal(n, run({ ...filters, [key]: value }).rows.length, key + "/" + value);
    }
  }
}
assert.equal(run({ q: "面谈安排", risk: "时间风险" }).counts.manager.total, 1);
assert.equal(run({ q: "面谈安排", teacher: "t2" }).counts.teacher.byValue.get("t1"), 1);
assert.deepEqual(run({ phase: "admitted", status: "none", progress: "发邮件中" }).rows.map(s => s.id), ["admitted"]);
assert.equal(run({ phase: "paused" }).counts.project.total, 1);
assert.deepEqual(serviceRows(w, { ...defaultFilters, intake: "none" }).map(s => s.id), ["d"]);
