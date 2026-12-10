import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { emptyService, emptyWorkspace } from "../lib/profile/model.ts";
import { handlingMonth, performanceStatus, startPerformanceReview } from "../lib/profile/performance.ts";
import { payrollList, payrollRows } from "../lib/profile/payroll-list.ts";
import { profileAccess, profileRoleLabel } from "../lib/profile/account-access.mjs";

const server = await createServer({ configFile: false, appType: "custom", logLevel: "error",
  server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
try {
  const { handlePerformance } = await server.ssrLoadModule("/lib/profile/performance-store.ts");
  const service = (id = "s") => ({ ...structuredClone(emptyService), id, studentId: id, phase: "completed", teacher: "t",
    closures: [], rewards: {} });
  const catalogs = [["teacher", "t"], ["manager", "m"], ["manager", "m2"]].map(([kind, id]) => ({ id, kind, name: id, active: true }));
  const actor = { id: "staff", name: "经办人", role: "user", canConfirmPerformance: true }, dec = "2026-12-01T06:00:00Z", jan = "2026-12-31T15:00:00Z";
  assert.equal(handlingMonth(new Date("2026-12-31T14:59:59Z")), "2026-12");
  assert.equal(handlingMonth(new Date(jan)), "2027-01");
  const include = { decision: "include", recipients: { teacher: "t", manager: "m" } };
  const handle = (s, data, at = jan) => handlePerformance(s, catalogs, data, actor, at);
  const sameMonth = service();
  startPerformanceReview(sameMonth, dec); handle(sameMonth, include, dec);
  assert.equal(sameMonth.rewards.teacher.month, "2026-12");
  const deferred = service("deferred"); startPerformanceReview(deferred, dec);
  assert.deepEqual(deferred.rewards, {});
  assert.equal(performanceStatus(deferred), "pending");
  handle(deferred, include);
  for (const r of Object.values(deferred.rewards)) assert.equal(r.month, "2027-01");
  assert.equal(deferred.performance.endedAt, dec); assert.equal(deferred.performance.handledAt, jan);
  assert.equal(deferred.performance.defaultMonth, "2027-01");
  assert.throws(() => handle(deferred, include));
  const result = structuredClone(deferred);
  startPerformanceReview(deferred, "2027-02-08T00:00:00Z");
  assert.deepEqual(deferred, result);
  const override = service("manual"); startPerformanceReview(override, dec);
  assert.throws(() => handle(override, { ...include, month: "2026-12" }));
  assert.throws(() => handle(override, { ...include, month: "", reason: "核对" }));
  assert.deepEqual(override.rewards, {});
  handle(override, { ...include, month: "2026-12", reason: "上月工资补登" });
  assert.equal(override.performance.defaultMonth, "2027-01"); assert.equal(override.rewards.manager.month, "2026-12");
  const partial = service("partial");
  partial.rewards.teacher = { confirmed: true, month: "2026-09", recipient: "t" };
  partial.rewards.manager = { confirmed: true, month: "", recipient: "m" };
  assert.equal(performanceStatus(partial), "legacy");
  const oldTeacher = structuredClone(partial.rewards.teacher);
  handle(partial, { decision: "include", recipients: { manager: "m2", teacher: "ignored" } });
  assert.deepEqual(partial.rewards.teacher, oldTeacher); assert.equal(partial.rewards.manager.month, "2027-01");
  const partEx = service("partEx"); partEx.rewards.teacher = oldTeacher;
  handle(partEx, { decision: "exclude" }); assert.equal(performanceStatus(partEx), "partial"); assert.deepEqual(partEx.rewards, { teacher: oldTeacher });
  assert.throws(() => handle(partEx, include));
  const single = service(); startPerformanceReview(single, dec);
  assert.throws(() => handle(single, { decision: "include", recipients: { teacher: null, manager: null } }));
  handle(single, { decision: "include", recipients: { teacher: "t", manager: null } });
  assert.equal(performanceStatus(single), "partial"); assert.equal(single.rewards.manager, undefined);
  handle(single, { ...include, reason: "补核学管绩效" }); assert.equal(performanceStatus(single), "included");
  const ex = service("ex"); startPerformanceReview(ex, dec); handle(ex, { decision: "exclude" });
  assert.equal(performanceStatus(ex), "excluded"); assert.deepEqual(ex.rewards, {});
  startPerformanceReview(ex, jan); assert.equal(performanceStatus(ex), "excluded");
  const active = { ...service("open"), phase: "applying" };
  assert.throws(() => handle(active, include)); assert.equal(performanceStatus(active), "ongoing");
  const hist = service("historical"); assert.equal(performanceStatus(hist), "legacy");
  const oldEmpty = service("oldEmpty"); oldEmpty.rewards.teacher = { confirmed: true, month: "", recipient: "t" };
  assert.equal(performanceStatus(oldEmpty), "legacy");
  const correction = { decision: "adjust", reason: "更正学管月份", changes: { manager: { month: "2027-02", recipient: "m" } } };
  handle(deferred, correction);
  assert.deepEqual(deferred.rewards.teacher, result.rewards.teacher);
  assert.equal(deferred.rewards.manager.month, "2027-02");
  assert.equal(deferred.performance.handledAt, jan);
  assert.throws(() => handle(partEx, correction));
  const rows = payrollRows({ ...emptyWorkspace, catalogs, services: [deferred, override, partial, partEx, ex, active, hist, oldEmpty, { ...hist, id: "teach", serviceType: "teaching" }] });
  assert.equal(rows.length, 7);
  const view = payrollList(rows, "", "", "2027-01");
  assert.deepEqual(view.rows.map(r => r.service.id).sort(), ["deferred", "partial"]);
  assert.deepEqual(view.summary.map(g => g.people.map(([id, p]) => [id, p.count])), [[["t", 1]], [["m2", 1]]]);
  const history = payrollList(rows, "", "legacy", "all");
  assert.equal(history.rows.length, 2); assert(!history.statusCounts.has("pending"));
  assert.equal(payrollList(rows, "", "", "2026-12").monthCounts.get("2026-12"), 1);
  assert.deepEqual(hist.rewards, {}); assert.equal(hist.performance, undefined);
  const { PerformanceActions, PerformanceEditor } = await server.ssrLoadModule("/components/profile/performance.tsx");
  const { SiteContext } = await server.ssrLoadModule("/components/profile/ui.tsx");
  const pending = service(); startPerformanceReview(pending, dec);
  const render = (component, s, user) => renderToStaticMarkup(h(SiteContext.Provider,
    { value: { user, w: { ...emptyWorkspace, catalogs } } }, h(component, { s })));
  for (const role of ["user", "academic_supervisor", "admin", "admin_academic_supervisor"]) {
    const viewer = { ...actor, ...profileAccess(role) };
    assert.equal(viewer.canDeleteStudents, role !== "user");
    assert.equal(viewer.canConfirmPerformance, role !== "user");
    assert.equal(profileRoleLabel(viewer), ({user:"普通成员", admin:"管理员", academic_supervisor:"教务主管", admin_academic_supervisor:"管理员 · 教务主管"})[role]);
    if (role === "user") {
      for (const s of [pending, ex, deferred]) {
        const previous = structuredClone(s);
        assert.equal(render(PerformanceActions, s, viewer), "");
        assert(!render(PerformanceEditor, s, viewer).includes('type="submit"'));
        for (const data of [include, { decision: "exclude" }, correction]) {
          assert.throws(() => handlePerformance(s, catalogs, data, viewer, jan), e => e.status === 403);
          assert.deepEqual(s, previous);
        }
      }
      continue;
    }
    assert.match(render(PerformanceActions, pending, viewer), /办理绩效/);
    assert.match(render(PerformanceActions, ex, viewer), /重新核对/);
    assert.match(render(PerformanceActions, deferred, viewer), /更正绩效/);
    const test = structuredClone(pending);
    handlePerformance(test, catalogs, include, viewer, jan);
    handlePerformance(test, catalogs, correction, viewer, jan);
    assert.equal(test.rewards.manager.month, "2027-02");
  }
} finally { await server.close(); }
