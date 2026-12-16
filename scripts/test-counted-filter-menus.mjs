import assert from "node:assert/strict";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";
import { columnFilterKeys, defaultFilters, workbenchGroups } from "../lib/profile/list.ts";
import { emptyWorkspace } from "../lib/profile/model.ts";

const server = await createServer({ configFile: false, appType: "custom", logLevel: "error",
  server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true, include: [] } });
try {
  const { columnFilterOptions, CountedOptions, OrderPeriodPicker, InstitutionPicker } =
    await server.ssrLoadModule("/components/profile/workbench-filters.tsx");
  const menu = (component, props) => renderToStaticMarkup(h(component, { change() {}, ...props }));
  const visible = html => [...html.matchAll(/<option\b([^>]*)>([^<]*)<\/option>/g)]
    .filter(([, attrs]) => !attrs.includes("hidden")).map(([, , label]) => label);
  const ids = { status: "延期", intake: "2027-04", project: "p", teacher: "t", manager: "m", progress: "发邮件中",
    channel: "c", risk: "语言风险", location: "中国", closure: "refund" };
  const catalogs = ["project", "teacher", "manager", "channel"].flatMap(kind => [
    { kind, id: ids[kind], name: "在用" }, { kind, id: kind + "-unused", name: "闲置" },
  ]);
  const counts = Object.fromEntries(columnFilterKeys.map(k => [k, { total: 2, byValue: new Map([[ids[k], 2]]) }]));
  const selected = { ...defaultFilters, intake: "2024-04" };
  const options = columnFilterOptions(catalogs, selected, counts);
  for (const field of columnFilterKeys) {
    const html = menu(CountedOptions, { field, options: options[field], selected: selected[field] });
    const labels = visible(html);
    assert.equal(labels.length, 2, field);
    assert.equal(labels[0], "全部（2）");
    assert.match(labels[1], /（2）$/);
    assert(!html.includes("闲置") && !html.includes("（0）"));
    if (field === "intake") {
      assert.deepEqual(labels, ["全部（2）", "2027-04（2）"]);
      assert.match(html, /<option value="2024-04"[^>]*hidden[^>]*disabled/);
    }
  }
  const periods = menu(OrderPeriodPicker, { value: "2024-04", years: ["2026"],
    counts: new Map([["", 3], ["none", 1], ["2026", 2], ["2026-06", 2]]) });
  assert.deepEqual(visible(periods), ["全部（3人）", "签单年月待补（1人）", "2026年全年（2人）", "2026年6月（2人）"]);
  assert(!periods.includes("2026年7月") && !periods.includes("2024年 · 按月"));
  const names = new Map([["a", "甲"], ["b", "乙"], ["c", "丙"]]);
  assert.deepEqual(visible(menu(InstitutionPicker, { value: "b", names, counts: new Map([["", 1], ["a", 1]]) })),
    ["全部（1人）", "甲（1人）"]);
  const empty = menu(InstitutionPicker, { value: "b", names, counts: new Map() });
  assert.deepEqual(visible(empty), ["全部"]);
  assert(!empty.includes("<optgroup"));
  assert.match(empty, /<option value="b"[^>]*hidden[^>]*disabled[^>]*selected/);
  const { Workbench } = await server.ssrLoadModule("/components/profile/workbench.tsx");
  const { SiteContext } = await server.ssrLoadModule("/components/profile/ui.tsx");
  for (const phase of Object.keys(workbenchGroups)) {
    const html = renderToStaticMarkup(h(SiteContext.Provider, { value: { w: emptyWorkspace } },
      h(Workbench, { filters: { ...defaultFilters, phase, q: "查找", sort: "progress" }, setFilters() {},
        scrollPositionRef: { current: { top: 0, left: 0 } }, restoringScroll: false })));
    assert.equal(html.match(/<h1 id="service-list-heading">([\s\S]*?)<\/h1>/)?.[1], workbenchGroups[phase] + "服务");
    const cards = [...html.matchAll(/<button class="phase-card ([^"]+)" aria-pressed="(true|false)"[^>]*>([\s\S]*?)<\/button>/g)];
    assert.equal(cards.length, 5, "Keep every phase available even when the count is zero");
    assert.deepEqual(cards.map(([, classes, pressed, body]) => [
      classes.split(" ")[0], pressed, body.match(/class="phase-label">([^<]+)/)?.[1],
      body.includes("<strong>0</strong>"), body.includes('class="phase-icon"'),
    ]), Object.entries(workbenchGroups).map(([id, label]) => [id, String(phase === id), label, true, true]));
    assert(!html.includes('aria-label="服务排序"'));
    assert(html.includes('title="按姓名升序排列"'));
    const heading = html.match(/<div class="status-target-sort">([\s\S]*?)<\/div>/)?.[1];
    assert.ok(heading, phase);
    const caption = heading.replace(/<select\b[\s\S]*?<\/select>/g, "").replace(/<[^>]+>/g, "").trim();
    assert.equal(caption, "状态/目标期", phase);
    assert(heading.includes('title="按目标时间升序排列"'));
    assert(heading.includes('aria-label="筛选目标时间"'));
    const hasStudentStatus = phase !== "admitted" && phase !== "completed";
    const resultHeaders = Array.from(html.matchAll(/<th scope="col" class="(?:closure|performance|tail)-col">([^<]+)<\/th>/g), match => match[1]);
    assert.deepEqual(resultHeaders, hasStudentStatus ? [] : [
      phase === "admitted" ? "合格学校" : "结单情况", "工资计入情况", "尾款",
    ]);
    assert.equal(heading.includes('title="按学生状况升序排列"'), hasStudentStatus);
    assert.equal(heading.includes('aria-label="筛选学生状况"'), hasStudentStatus);
    assert.equal(html.includes('aria-label="筛选申请进度"'), phase === "progress" || phase === "paused");
  }
} finally {
  await server.close();
}
