import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { defaultFilters } from "../lib/profile/list.ts";
import { emptyService, emptyStudent, emptyWorkspace } from "../lib/profile/model.ts";
import { studentArchiveData, studentList } from "../lib/profile/student-list.ts";

const students = [
  ["a", "安同学", "2025-12-25T18:00:00Z"],
  ["b", "白同学", "2026-12-31T16:00:00Z"],
  ["c", "陈同学", "2025-12-31T14:59:00Z"],
  ["d", "杜同学", ""],
].map(([id, name, updatedAt]) => ({ ...emptyStudent, id, name, updatedAt }));
const services = [
  ["s1", "a", "application", "2027-01-01T00:30:00+09:00"],
  ["s2", "a", "teaching", "2026-12-31T15:45:00Z"],
  ["s3", "b", "application", "2026-12-01T00:00:00Z"],
  ["s4", "d", "application", "invalid"],
].map(([id, studentId, serviceType, updatedAt]) => ({ ...emptyService, phase: "progress", id, studentId, serviceType, updatedAt }));
const w = { ...emptyWorkspace, students, services };
const archives = studentArchiveData(students, services, []).students;
const ordered = sort => studentList(archives, "", new Set(), sort).rows.map(s => s.id);
assert.deepEqual(ordered({ field: "updatedAt", direction: "descending" }), ["b", "a", "c", "d"]);
assert.deepEqual(ordered({ field: "updatedAt", direction: "ascending" }), ["c", "a", "b", "d"]);
assert.deepEqual(ordered(null), ["a", "b", "c", "d"]);
assert.equal(archives[0].updatedAt, "2026-12-31T15:45:00.000Z");

const server = await createServer({ configFile: false, appType: "custom", logLevel: "error",
  server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
try {
  const { Students, Workbench } = await server.ssrLoadModule("/components/profile/workbench.tsx");
  const { SiteContext } = await server.ssrLoadModule("/components/profile/ui.tsx");
  const render = (component, props) => renderToStaticMarkup(h(SiteContext.Provider, { value: { w } }, h(component, props)));
  const archive = render(Students, { q: "", page: 1, sort: null, orderPeriod: "", institution: "" });
  const active = render(Workbench, { filters: defaultFilters, scrollPositionRef: { current: { top: 0, left: 0 } }, restoringScroll: false });
  const dateCells = html => [...html.matchAll(/<td class="updated-col tabular"[^>]*>([\s\S]*?)<\/td>/g)]
    .map(([, cell]) => cell.replace(/<[^>]+>/g, ""));
  assert.match(archive, /title="按更新时间降序排列">更新</);
  assert.deepEqual(dateCells(archive), ["01/01", "01/01", "12/31", "待核"]);
  assert.deepEqual(dateCells(active), ["01/01", "12/01", "待核"]);
  w.services[0].updatedAt = "2026-12-12T00:00:00+09:00";
  const followUp = (id, serviceId, date, updatedAt, extra = {}) =>
    ({ id, serviceId, date, body: id, recorded: date + "T01:00:00Z", kind: "progress", updatedAt, ...extra });
  w.entries = [
    followUp("初次面谈", "s1", "2026-12-10", "2026-12-10T10:00:00Z"),
    followUp("当天跟进", "s3", "2026-12-20", "2026-12-20T10:00:00Z"),
    followUp("补录旧记录", "s1", "2026-11-01", "2026-12-22T10:00:00Z"),
    followUp("已作废", "s1", "2026-12-21", "2026-12-22T10:00:00Z", { voided: true }),
    followUp("出愿跟进内容", "s1", "2026-12-22", "2026-12-22T10:00:00Z", { kind: "application" }),
  ];
  const board = filters => render(Workbench, { filters: { ...defaultFilters, ...filters }, scrollPositionRef: { current: {} } });
  assert.deepEqual(dateCells(board()), ["12/20", "12/12", "待核"]);
  // Only the entry changed. Its business date and the service's timestamp stayed put.
  w.entries[0] = { ...w.entries[0], body: "会后补充", updatedAt: "2026-12-23T15:01:00Z" };
  const edited = board();
  assert.deepEqual(dateCells(edited), ["12/24", "12/20", "待核"]);
  assert(edited.indexOf("会后补充") < edited.indexOf("当天跟进"));
  assert.deepEqual(dateCells(board({ sortDirection: "ascending" })), ["12/20", "12/24", "待核"]);
  // A later service edit moves the row without replacing the follow-up text.
  w.services[2].updatedAt = "2026-12-25T00:01:00+09:00";
  assert.deepEqual(dateCells(board()), ["12/25", "12/24", "待核"]);
  assert.match(board(), /当天跟进/);
  w.entries.push(followUp("有效跟进", "s4", "2026-12-20", "2026-12-24T14:59:00Z"));
  assert.deepEqual(dateCells(board()), ["12/25", "12/24", "12/24"]);
  assert(board().indexOf("有效跟进") < board().indexOf("会后补充"));
  w.services[0].phase = "applying";
  assert.deepEqual(dateCells(board({ phase: "applying" })), ["12/22"]);
  assert.match(board({ phase: "applying" }), /出愿跟进内容/);
} finally {
  await server.close();
}
