import assert from "node:assert/strict";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import ExcelJS from "exceljs";
import { Miniflare } from "miniflare";
import { mergeWorkspace } from "../lib/profile/sync.ts";
import { languageStatus, timeLabel, upcomingIntakes } from "../lib/profile/model.ts";
import { findStudentServices, studentList } from "../lib/profile/student-list.ts";
import "./test-statistics.mjs";
import "./test-workbench-filters.mjs";
import "./test-counted-filter-menus.mjs";
import "./test-student-signing-period.mjs";
import "./test-student-institutions.mjs";
import { checkInstitutionEditing } from "./test-institution-editing.mjs";
import { checkStudentRecycling } from "./test-student-recycle.mjs";
import "./test-tail-payment.mjs";
import { cleanStoredEntry, withoutRepeatedEntryDate } from "../lib/profile/entry-text.mjs";

await import("./test-student-updates.mjs");
await import("./test-performance.mjs");

async function createSitesRuntime() {
  const root = resolve("dist/server");
  const files = (await readdir(root, { recursive: true })).filter(
    (f) => f.endsWith(".js") && f !== "index.js",
  );
  const mf = new Miniflare({
    modulesRoot: root,
    modules: await Promise.all(
      ["index.js", ...files].map(async (f) => ({
        type: "ESModule",
        path: join(root, f),
        contents: await readFile(join(root, f), "utf8"),
      })),
    ),
    compatibilityDate: "2026-05-15",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    r2Buckets: ["BUCKET"],
    bindings: {
      BETTER_AUTH_SECRET: randomBytes(48).toString("base64url"),
      LOCAL_SETUP: "loopback",
    },
  });
  const db = await mf.getD1Database("DB");
  for (const file of (await readdir("drizzle")).filter((s) => s.endsWith(".sql")).sort()) {
    const sql = await readFile("drizzle/" + file, "utf8");
    for (const stmt of sql.split("--> statement-breakpoint").map((s) => s.trim()).filter(Boolean)) {
      await db.prepare(stmt).run();
    }
  }
  return mf;
}
assert.deepEqual(upcomingIntakes(new Date("2026-11-28T00:00:00+09:00")), [
  "2027-04", "2027-10", "2028-04", "2028-10", "2029-04", "2029-10", "2030-04", "2030-10",
]);
assert.equal(upcomingIntakes(new Date("2026-03-31T14:59:59Z"))[0], "2026-04");
assert.equal(upcomingIntakes(new Date("2026-03-31T15:00:00Z"))[0], "2026-10");
assert.equal(upcomingIntakes(new Date("2026-09-30T15:00:00Z"))[0], "2027-04");
{
  const students = [
    { id: "c", name: "周同学", orderMonth: "2026-02", location: "日本", language: languageStatus({ toefl: "100" }, ""), managerName: "张老师", serviceCount: 10 },
    { id: "a", name: "安同学", orderMonth: "2025-10", location: "中国", language: languageStatus({ toefl: "9" }, ""), managerName: "安老师", serviceCount: 2 },
    { id: "b", name: "白同学", orderMonth: "", location: "", language: languageStatus({}, ""), managerName: "", serviceCount: 0 },
  ].map(row => ({ ...row, institutionIds: new Set(), institutionName: "" }));
  const ids = (rows) => rows.map((row) => row.id).join("");
  const sort = (field, direction, term = "") =>
    ids(studentList(students, term, new Set(["a"]), { field, direction }).rows);
  for (const [field, ascending, descending] of [
    ["name", "abc", "cba"], ["orderMonth", "acb", "cab"], ["location", "cab", "acb"],
    ["language", "acb", "cab"], ["managerName", "acb", "cab"], ["serviceCount", "bac", "cab"],
  ]) {
    assert.equal(sort(field, "ascending"), ascending, field);
    assert.equal(sort(field, "descending"), descending, field);
  }
  assert.equal(ids(studentList(students, "周", new Set(["a"]), null).rows), "ca");
  assert.equal(sort("orderMonth", "ascending", "周"), "ac");
  const tied = [{ ...students[0], id: "d" }, students[0], { ...students[1], serviceCount: 10 }];
  assert.equal(ids(studentList(tied, "", new Set(), { field: "serviceCount", direction: "descending" }).rows), "acd");
  assert.equal(ids(students), "cab");
}
{
  const students = [
    { id: "archive", name: "林安安" }, { id: "lin", name: "⭐林 安" }, { id: "other", name: "陈林安" },
    { id: "english", name: "Ａｌｅｘ Lee" },
  ];
  const services = [
    { id: "finished", studentId: "lin", phase: "completed", updatedAt: "2025-02" },
    { id: "teaching", studentId: "lin", serviceType: "teaching", phase: "progress", updatedAt: "2026-09" },
    { id: "paused", studentId: "other", phase: "paused", updatedAt: "2026-11" },
  ];
  const hits = query => findStudentServices(students, services, query).map(r => r.service?.id ?? r.student.id);
  assert.deepEqual(hits("林 安"), ["teaching", "finished", "archive", "paused"]);
  assert.deepEqual(hits("alex"), ["english"]);
  assert.deepEqual(hits("不存在"), []);
  assert.deepEqual(hits(" ⭐️ "), []);
}
const railway = process.argv.includes("--railway");
const runtime = railway
  ? await (await import("./test-railway-runtime.mjs")).createRailwayTestRuntime()
  : await createSitesRuntime();
const clientDirectory = railway ? "dist/railway/client" : "dist/client";
const origin = "http://127.0.0.1",
  pass = randomInt(100000, 1000000).toString();
let cookie = "",
  checks = 0;
async function call(path, method = "GET", data, opts = {}) {
  const headers = {
    origin,
    "Idempotency-Key": opts.key || randomUUID(),
    cookie: opts.cookie ?? cookie,
    ...opts.headers,
  };
  if (data !== undefined && !opts.raw)
    headers["content-type"] = "application/json";
  const res = await runtime.dispatchFetch(origin + "/api/" + path, {
    method,
    headers,
    body: opts.raw
      ? data
      : data === undefined
        ? undefined
        : JSON.stringify(data),
  });
  if (opts.binary) return res;
  const value = await res.json();
  assert.equal(
    res.status,
    opts.status ?? 200,
    method + " " + path + " · " + (value.message || "unexpected response"),
  );
  checks++;
  if (opts.login)
    cookie = res.headers
      .getSetCookie()
      .map((s) => s.split(";")[0])
      .join("; ");
  return value;
}
async function run() {
  assert.equal(languageStatus({ declaration: "", jlpt: "暂无日语成绩" }), "暂无语言成绩");
  assert.equal(languageStatus({ declaration: "已有成绩", missing: ["scores"] }), "暂无语言成绩");
  assert.equal(languageStatus({ jlpt: "N2合格" }), "无英语成绩，JLPT N2合格");
  assert.equal(languageStatus({ jlpt: "暂无日语成绩", ielts: "6.5" }), "无日语成绩，雅思 6.5");
  assert.equal(languageStatus({ toefl: "0", toeic: "820" }), "无日语成绩，托福 0，托业 820");
  assert.equal(languageStatus({ jlpt: "N1合格", toefl: "90", ielts: "7", toeic: "910" }),
    "JLPT N1合格，托福 90，雅思 7，托业 910");
  for (const label of ["09.29：", "9/29 ", "９．２９：", "2026年9月29日：", "09.29. "]) {
    assert.equal(withoutRepeatedEntryDate(label + "约在10.03跟进（程）", "2026-09-29"), "约在10.03跟进（程）");
  }
  for (const body of ["09.29至10.03放假", "09.29 至 10.03 放假", "09.29 是截止日", "2025.09.29：原文", "09.28：待确认"]) {
    assert.equal(withoutRepeatedEntryDate(body, "2026-09-29"), body);
  }
  assert.equal(withoutRepeatedEntryDate("09.29：待确认", ""), "09.29：待确认");
  assert.equal(withoutRepeatedEntryDate("09.29：待确认", "2026-09"), "09.29：待确认");
  assert.equal(withoutRepeatedEntryDate("2026年9月：约在10月", "2026-09"), "约在10月");
  assert.equal(withoutRepeatedEntryDate("09.29：", "2026-09-29"), "");
  assert.deepEqual(cleanStoredEntry({ date: "2026-09-29", body: "09.29：手动记录", author: "旧作者" }),
    { date: "2026-09-29", body: "09.29：手动记录" });
  const undated = { source: "出愿中!N3", date: "", rawDate: "年份待核" };
  const multiline = "08.05：已联系\r\n　０８２６：等9月3日回复（程）\n09.09: 约在10.01见面";
  const cleaned = cleanStoredEntry({ ...undated, body: multiline });
  assert.deepEqual(cleaned, { ...undated, body: "已联系\r\n等9月3日回复（程）\n约在10.01见面" });
  assert.strictEqual(cleanStoredEntry(cleaned), cleaned);
  for (const body of ["09.29 前递交", "09.29 至 10.03 放假", "2.5 分", "2026：年度计划", "0230：编号", "2025.02.29：日期不详"]) {
    assert.equal(cleanStoredEntry({ ...undated, body }).body, body);
  }
  assert.equal(cleanStoredEntry({ ...undated, body: "02.29：待补" }).body, "待补");
  assert.equal(cleanStoredEntry({ ...undated, source: "", body: multiline }).body, multiline);
  const setup = railway ? { headers: { "X-S-Profile-Setup": runtime.key } } : {};
  if (railway) {
    const { checkTyaiClock } = await import("./test-tyai-clock.mjs");
    await checkTyaiClock(runtime, origin);
    const page = await runtime.dispatchFetch(origin + "/");
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("cache-control"), "no-cache");
    const html = await page.text();
    assert.match(html, /S-Profile · 学生服务管理/);
    const entries = Array.from(html.matchAll(/(?:src|href)="((?:\.\/|\/)?assets\/[^"]+)"/g), match => match[1]);
    assert.ok(entries.some(entry => entry.endsWith(".js")), "The Railway HTML must reference its JavaScript bundle");
    assert.ok(entries.some(entry => entry.endsWith(".css")), "The Railway HTML must reference its stylesheet");
    for (const entry of entries) {
      const path = new URL(entry, origin + "/").pathname;
      assert.equal(new URL(entry, origin + "/s-profile/").pathname, "/s-profile" + path);
      const asset = await runtime.dispatchFetch(origin + path, { headers: { "Accept-Encoding": "br" } });
      assert.equal(asset.status, 200);
      assert.match(asset.headers.get("cache-control"), /immutable/);
      assert.equal(asset.headers.get("content-encoding"), "br");
      assert.deepEqual(Buffer.from(await asset.arrayBuffer()), await readFile(join(clientDirectory, path)));
    }
    assert.equal((await call("access")).canSetup, false);
    await call("setup/ticket", "POST", {}, { status: 403 });
    assert.equal((await call("access", "GET", undefined, setup)).canSetup, true);
  }
  await call("workspace", "GET", undefined, { status: 401 });
  await call("tail-payments", "GET", undefined, { status: 401 });
  assert.equal((await call("access?workspace=1")).workspace, undefined);
  assert.equal((await call("access?since=0")).workspace, undefined);
  await call("workspace?since=0", "GET", undefined, { status: 401 });
  await call("exports", "POST", { scope: "full" }, { status: 401 });
  await call("imports/example/original", "GET", undefined, { status: 401 });
  await call("auth/sign-up/email", "POST", {}, { status: 404 });
  const { ticket } = await call("setup/ticket", "POST", {}, setup);
  const owner = {
    ticket,
    name: "验收管理员",
    username: "qa.owner",
    password: pass,
  };
  const tooShort = pass.slice(1);
  await call("setup/complete", "POST", { ...owner, password: tooShort }, { ...setup, status: 422 });
  await call("setup/complete", "POST", owner, setup);
  await call("setup/ticket", "POST", {}, { ...setup, status: 403 });
  await call(
    "auth/sign-in/username",
    "POST",
    { username: "qa.owner", password: pass },
    { login: true },
  );
  assert.ok(cookie);
  const adminCookie = cookie;
  let w = await call("workspace");
  assert.equal(w.catalogs.length, 34);
  const cat = (kind, n = 0) => w.catalogs.filter((c) => c.kind === kind)[n].id;
  const memberAccount = {
    username: "qa.member",
    name: "验收成员",
    password: pass,
    role: "user",
  };
  for (const password of [tooShort, "x".repeat(129)]) {
    await call("admin/users", "POST", { ...memberAccount, password }, { status: 422 });
  }
  const staff = await call("admin/users", "POST", memberAccount);
  await call(
    "auth/sign-in/username",
    "POST",
    { username: "qa.member", password: pass },
    { login: true },
  );
  await call("admin/users", "GET", undefined, { status: 403 });
  const memberCookie = cookie;
  assert.deepEqual(await call("tail-payments"), { states: {} });
  const sessionWorkspace = await call("access?workspace=1");
  assert.equal(sessionWorkspace.user.id, staff.id);
  assert.equal(sessionWorkspace.user.canConfirmPerformance, false);
  assert.equal(sessionWorkspace.canManageAccounts, false);
  assert.equal((await call("access","GET",undefined,{cookie:adminCookie})).canManageAccounts, true);
  const ownerAccess = (await call("access", "GET", undefined, { cookie: adminCookie })).user;
  assert.equal(ownerAccess.canConfirmPerformance, true);
  assert.equal(ownerAccess.canDeleteStudents, true);
  assert.equal(ownerAccess.isAcademicSupervisor, false);
  const supervise = (uid, enabled) => call("admin/users/" + uid, "PATCH", { action: "academicSupervisor", enabled }, { cookie: adminCookie });
  await call("admin/users/" + staff.id, "PATCH", { action: "academicSupervisor", enabled: true }, { status: 403 });
  assert.equal(sessionWorkspace.canViewCrmOrders, false);
  assert.equal(sessionWorkspace.canImportCrmOrders, false);
  for (const local of [memberCookie, adminCookie]) {
    const denied = { cookie: local, status: 403 };
    await call("crm-orders", "GET", undefined, denied);
    await call("crm-orders?available=application", "GET", undefined, denied);
    await call("crm-orders?available=teaching", "GET", undefined, denied);
    await call("crm-orders/DD000001", "GET", undefined, denied);
    await call("crm-orders/DD000001/teaching-service", "POST", { service: { serviceType: "teaching" } }, denied);
    await call("crm-orders/DD000001/application-service", "POST", { service: { serviceType: "application" } }, denied);
    await call("crm-orders/DD000001/link", "POST", { serviceId: "sample" }, denied);
    await call("services", "POST", { crmOrderNo: "DD000001" }, denied);
  }
  const initial = sessionWorkspace.workspace;
  assert.equal(initial.full, true);
  const resumed = await call("access?since=" + initial.cursor);
  assert.deepEqual(resumed.workspace, await call("workspace?since=" + initial.cursor));
  assert.equal(resumed.user.canConfirmPerformance, false);
  assert.equal((await call("access")).workspace, undefined);
  await call("access?since=-1", "GET", undefined, { status: 422 });
  assert.equal(initial.data.catalogs.length, 34);
  const syncHeaders = (cursor) => ({ "X-Workspace-Since": String(cursor) });
  await call("workspace?since=-1", "GET", undefined, { status: 422 });
  assert.equal((await call("workspace?since=9007199254740991")).full, true);
  const student = {
    name: "验收⭐️ 学生",
    orderMonth: "2025-11",
    manager: cat("manager"),
    location: "中国",
  };
  const service = {
    channel: cat("channel"),
    teacher: cat("teacher"),
    projects: [cat("project"), cat("project", 1)],
    major: "信息工程",
    original: ["2027-04", "2027-10"],
    status: "未开始",
    collection: "收集中",
    production: "制作中",
    progress: "研究计划",
    risk: "暂无风险",
    publication: "未发布",
  };
  const key = randomUUID(),
    payload = { student, service };
  const unassignedStudent = { ...student, manager: "" };
  const unassignedService = { ...service, teacher: "" };
  assert.equal((await call("students", "POST", student, { status: 403 })).field, "manager");
  for (const draft of [unassignedService, { serviceType: "teaching", totalUnits: 1 }]) {
    const assigned = { ...draft, teacher: service.teacher };
    assert.equal((await call("services", "POST", { student, service: draft }, { status: 403 })).field, "manager");
    assert.equal((await call("services", "POST", { student: unassignedStudent, service: assigned }, { status: 403 })).field, "teacher");
  }
  const createOpts = { key, cookie: adminCookie };
  const created = await call("services", "POST", payload, createOpts);
  assert.deepEqual(await call("services", "POST", payload, createOpts), created);
  const replay = await call("services", "POST", payload, { ...createOpts, headers: syncHeaders(initial.cursor) });
  assert.equal(replay.workspace.full, false);
  assert.equal(replay.workspace.data.students[0].id, created.studentId);
  assert.equal(replay.workspace.data.students[0].declaration, "暂无语言成绩");
  assert.equal(replay.workspace.data.services[0].id, created.serviceId);
  assert.equal(replay.workspace.data.students[0].manager, student.manager);
  assert.equal(replay.workspace.data.services[0].teacher, service.teacher);
  await call("services", "POST", { ...payload, reason: "变更请求" }, { ...createOpts, status: 409 });
  const sid = created.studentId,
    vid = created.id;
  await call(
    "students",
    "POST",
    { ...unassignedStudent, name: "验收学生" },
    { status: 409 },
  );
  const svc = () => call("services/" + vid),
    act = async (action, data = {}, status = 200) =>
      call(
        "services/" + vid + "/actions/" + action,
        "POST",
        { expectedVersion: (await svc()).version, ...data },
        { status },
      );
  await call(
    "services/" + vid,
    "PATCH",
    { expectedVersion: 1, progress: "发邮件中" },
    { status: 422 },
  );
  const editService = async (fields, status = 200) =>
    call("services/" + vid, "PATCH", { expectedVersion: (await svc()).version, ...fields }, { status });
  const manualTail = async (state, status = 200) => call("services/" + vid + "/tail-payment", "PATCH",
    { expectedVersion: (await svc()).version, state }, { status });
  assert.equal((await manualTail("bad-state", 422)).field, "tailPayment");
  await manualTail("pending");
  assert.equal((await svc()).tailPayment, "pending");
  await editService({ tailPayment: "received" });
  assert.equal((await svc()).tailPayment, "pending");
  await manualTail("received");
  assert.equal((await call("workspace")).services.find(s => s.id === vid).tailPayment, "received");
  assert.match((await call("history/services/" + vid))[0].action, /尾款已回收/);
  await manualTail("");
  assert.equal((await svc()).tailPayment, undefined);
  assert.deepEqual((await svc()).targets, service.original);
  await editService({ targets: ["2027-10"] });
  assert.equal((await svc()).status, "未开始");
  await editService({ status: "当期申请" });
  for (const progress of ["出愿中", "完成申请", "确定退款"]) {
    assert.equal((await editService({ progress }, 422)).field, "progress");
    const rejected = await call("students/" + sid + "/services", "POST", {
      service: { ...unassignedService, status: "当期申请", progress },
    }, { status: 422 });
    assert.equal(rejected.field, "progress");
  }
  assert.deepEqual((await svc()).targets, ["2027-10"]);
  await editService({ targets: ["2028-10", "2028-04"] });
  await editService({ notes: "已核对目标" });
  const editedService = await svc();
  assert.equal(editedService.status, "当期申请");
  assert.deepEqual(editedService.targets, ["2028-04", "2028-10"]);
  assert.deepEqual(editedService.original, service.original);
  await editService({ targets: ["2028-06"] }, 422);
  await editService({ original: ["2028-05"] }, 422);
  assert.equal((await svc()).version, editedService.version);
  await editService({ original: ["2027-10"] });
  const corrected = await svc();
  assert.deepEqual(corrected.original, ["2027-10"]);
  assert.deepEqual(corrected.targets, editedService.targets);
  const correction = (await call("history/services/" + vid))[0];
  assert.deepEqual(JSON.parse(correction.before).original, service.original);
  assert.deepEqual(JSON.parse(correction.after).original, corrected.original);
  await act("close", { kind: "admission" }, 422);
  await act("pause", { reason: "等待补件" });
  await act("resume", { status: "延期", targets: ["2027-04"] }, 422);
  await act("resume", {
    phase: "applying",
    status: "延期",
    targets: ["2028-04"],
  });
  assert.equal((await svc()).phase, "applying");
  const applyingList = await call("exports", "POST", { scope: "filtered", filters: {
    phase: "applying", progress: "未开始", sort: "progress", sortDirection: "ascending",
  } });
  assert.deepEqual(applyingList.services.map((s) => s.id), [vid]);
  assert.equal(applyingList.filters.sort, "updated");
  assert.equal(applyingList.filters.sortDirection, "descending");
  await act("return");
  const returned = await svc();
  assert.equal(returned.phase, "progress");
  assert.equal(returned.progress, service.progress);
  assert.equal(returned.risk, service.risk);
  await act("apply");
  await act("pause", {}, 422);
  const S = await call("catalogs/school", "POST", {
    name: "合成大学",
    aliases: ["合大"],
  });
  const add = async (name) =>
    call("services/" + vid + "/applications", "POST", {
      expectedVersion: (await svc()).version,
      school: S.id,
      project: cat("project"),
      program: name,
      intake: "2027-04",
      admitted: true,
      received: "2025-11-12",
      final: true,
      needsOffer: true,
      offer: "2025-06",
    });
  const a1 = await add("研究科甲");
  assert.equal(a1.tailEvent, "admitted");
  assert.equal(a1.performancePending, undefined);
  assert.equal((await svc()).performance, undefined);
  assert.equal(a1.serviceId, vid);
  assert.equal((await add("研究科乙")).tailEvent, undefined);
  const groupIds = async (phase) => {
    const list = await call("exports", "POST", { scope: "filtered", filters: { phase } });
    return list.services.map((s) => s.id);
  };
  assert.deepEqual(await groupIds("admitted"), [vid]);
  assert.deepEqual(await groupIds("applying"), []);
  await call(
    "applications/" + a1.id,
    "PATCH",
    { expectedVersion: 1, serviceVersion: (await svc()).version, offer: "" },
    { status: 422 },
  );
  const before = await svc();
  await call("services/" + vid + "/rewards/teacher", "PUT", {
    recipient: before.teacher,
    month: "",
    expectedVersion: before.version,
  }, { status: 422 });
  const perfPath = "services/" + vid + "/performance";
  const recipients = { teacher: before.teacher, manager: cat("manager") };
  await call(perfPath, "PUT", { decision: "include", recipients, expectedVersion: before.version }, { status: 403 });
  const reassign = {expectedVersion: (await svc()).version, teacher: cat("teacher", 1)};
  await call("services/" + vid, "PATCH", reassign, {status:403});
  assert.equal((await svc()).teacher, before.teacher);
  await call("services/" + vid, "PATCH", reassign, {cookie:adminCookie});
  assert.equal((await svc()).rewards.teacher, undefined);
  const version = (await svc()).version,
    updates = await Promise.all(
      ["甲", "乙"].map((notes) =>
        runtime.dispatchFetch(origin + "/api/services/" + vid, {
          method: "PATCH",
          headers: {
            origin,
            cookie,
            "Content-Type": "application/json",
            "Idempotency-Key": randomUUID(),
            ...syncHeaders(replay.workspace.cursor),
          },
          body: JSON.stringify({ notes, expectedVersion: version }),
        }),
      ),
    );
  assert.deepEqual(updates.map((x) => x.status).sort(), [200, 409]);
  const saved = await updates.find((r) => r.ok).json();
  await updates.find((r) => !r.ok).arrayBuffer();
  assert.equal(saved.workspace.data.services.length, 1);
  assert.equal(saved.workspace.data.services[0].version, version + 1);
  assert.equal(saved.workspace.data.applications.length, 2);
  const unchanged = await call("workspace?since=" + saved.workspace.cursor);
  assert.equal(unchanged.full, false);
  assert.ok(Object.values(unchanged.data).every((records) => records.length === 0));
  const beforeClosure = await svc();
  assert.equal(beforeClosure.version, version + 1);
  const closed = await act("close", { kind: "admission" });
  assert.equal(closed.tailEvent, "closed");
  assert.equal(closed.performancePending, true);
  const pendingPay = await svc();
  assert.equal(pendingPay.performance.status, "pending");
  assert.equal(pendingPay.performance.endedAt, pendingPay.closures.at(-1).at);
  const include = { decision: "include", recipients, expectedVersion: pendingPay.version };
  for (const decision of ["include", "exclude", "adjust", "settleUndated"]) {
    const denied = await call(perfPath, "PUT", { ...include, decision }, { cookie: memberCookie, status: 403 });
    assert.equal(denied.field, "academicSupervisor");
  }
  assert.deepEqual(await svc(), pendingPay);
  await supervise(staff.id, true);
  assert.equal((await call("access")).user.canConfirmPerformance, true);
  await call("admin/users", "GET", undefined, { status: 403 });
  if (railway) {
    const { profileIdentity } = await import("../railway/tyai-users.mjs");
    await runtime.withTestDatabase(async db => {
      for (const [role, base, granted] of [["user", "user", false], ["academic_supervisor", "user", true],
        ["admin_academic_supervisor", "admin", true], ["admin", "admin", true]]) {
        const member = await profileIdentity(db, { kind: "user", local: staff.id, role });
        assert.equal(member.role, base);
        assert.equal(member.canConfirmPerformance, granted);
        assert.equal(member.canDeleteStudents, granted);
        assert.equal(member.isAcademicSupervisor, role.includes("academic_supervisor"));
      }
      await assert.rejects(profileIdentity(db, { kind: "user", local: staff.id, role: "unknown" }), { status: 403 });
      const binding = {kind:"provision",phase:"apply",sub:randomUUID(),role:"user",login:"qa.teacher",name:"qa.teacher"};
      const {id}=await profileIdentity(db,binding);
      await profileIdentity(db,{...binding,local:id,name:"授课老师甲"});
      const teacher=await profileIdentity(db,{kind:"user",role:"user",local:id});
      assert.equal(teacher.username,binding.login);
      assert.equal(teacher.name,"授课老师甲");
    });
  }
  await call(perfPath, "PUT", { ...include, recipients: { teacher: before.teacher } }, { status: 422 });
  assert.deepEqual((await svc()).rewards, {});
  const payKey = randomUUID();
  await call(perfPath, "PUT", include, { key: payKey });
  await call(perfPath, "PUT", include, { key: payKey });
  await supervise(staff.id, false);
  await call(perfPath, "PUT", include, { key: payKey, status: 403 });
  assert.equal((await call("access")).user.canConfirmPerformance, false);
  await supervise(staff.id, true);
  const registered = await svc();
  assert.equal(registered.version, pendingPay.version + 1);
  assert.equal(registered.performance.status, "included");
  assert.equal(registered.rewards.teacher.recipient, before.teacher);
  assert.equal(registered.rewards.teacher.month, registered.performance.defaultMonth);
  assert.equal(registered.rewards.manager.month, registered.rewards.teacher.month);
  await call(perfPath, "PUT", { ...include, expectedVersion: registered.version }, { status: 422 });
  const change = { decision: "adjust", changes: { manager: { recipient: cat("manager"), month: "2025-09" } }, expectedVersion: registered.version };
  await call(perfPath, "PUT", change, { status: 422 });
  await call(perfPath, "PUT", { ...change, reason: "验收跨月更正" }, { cookie: adminCookie });
  const adjusted = await svc();
  assert.deepEqual(adjusted.rewards.teacher, registered.rewards.teacher);
  assert.equal(adjusted.rewards.manager.month, "2025-09");
  assert.equal(adjusted.performance.adjustment.reason, "验收跨月更正");
  const editLog = (await call("history/services/" + vid)).find(r => r.action.includes("验收跨月更正"));
  assert.equal(JSON.parse(editLog.before).rewards.manager.month, registered.rewards.manager.month);
  assert.equal(JSON.parse(editLog.after).rewards.manager.month, "2025-09");
  assert.deepEqual(await groupIds("admitted"), [vid]);
  assert.deepEqual(await groupIds("completed"), []);
  await editService({ targets: ["2029-04"] });
  assert.deepEqual((await svc()).closures.at(-1).targets, ["2028-04"]);
  await call("students/" + sid, "PATCH", {
    expectedVersion: 1,
    name: "验收新姓名",
    location: "日本",
  });
  const second = await call("students/" + sid + "/services", "POST", {
    service: { ...service, status: "当期申请", progress: "拿到内诺", targets: ["2027-10"] },
  });
  assert.notEqual(second.id, vid);
  assert.deepEqual((await call("services/" + second.id)).targets, ["2027-10"]);
  const secondPath = "services/" + second.id;
  const secondVersion = async () => (await call(secondPath)).version;
  const nextApplication = await call(secondPath + "/applications", "POST", {
    expectedVersion: await secondVersion(), school: S.id, project: cat("project"),
  });
  assert.equal(second.tailEvent, undefined);
  assert.equal(nextApplication.tailEvent, undefined);
  assert.deepEqual(await groupIds("progress"), [second.id]);
  const acceptedSecond = await call("applications/" + nextApplication.id, "PATCH", {
    expectedVersion: 1, serviceVersion: await secondVersion(), admitted: true, received: "2026-11-10",
  });
  assert.equal(acceptedSecond.tailEvent, "admitted");
  assert.equal(acceptedSecond.serviceId, second.id);
  assert.deepEqual(new Set(await groupIds("admitted")), new Set([vid, second.id]));
  await call("applications/" + nextApplication.id + "/void", "POST", {
    expectedVersion: 2, serviceVersion: await secondVersion(),
  });
  const closedSecond = await call(secondPath + "/actions/close", "POST", {
    expectedVersion: await secondVersion(), kind: "refund", note: "已退清", confirmed: true,
  });
  assert.equal(closedSecond.tailEvent, "closed");
  assert.equal(closedSecond.performancePending, true);
  assert.equal(closedSecond.serviceId, second.id);
  assert.deepEqual(await groupIds("completed"), [second.id]);
  assert.deepEqual(await groupIds("admitted"), [vid]);
  await call(secondPath + "/actions/reopen", "POST", { expectedVersion: await secondVersion() });
  assert.equal((await call(secondPath)).performance, undefined);
  await act("reopen");
  assert.equal((await svc()).phase, "applying");
  assert.equal((await call("students/" + sid)).name, "验收新姓名");
  await act(
    "close",
    { kind: "refund", note: "退款完成", confirmed: false },
    422,
  );
  assert.equal((await act("close", { kind: "refund", note: "已全部退清", confirmed: true })).performancePending, undefined);
  assert.deepEqual((await svc()).rewards, adjusted.rewards);
  assert.deepEqual(await groupIds("admitted"), [vid]);
  assert.deepEqual(await groupIds("completed"), []);
  await act("reopen");
  await act("close", { kind: "abandoned", confirmed: true });
  await act("reopen");
  await act("close", { kind: "closed_other", note: "全部交付" });
  await act("reopen");
  await act("return");
  const afterClosure = await svc();
  assert.equal(afterClosure.phase, "progress");
  assert.equal(afterClosure.progress, beforeClosure.progress);
  assert.equal(afterClosure.risk, beforeClosure.risk);
  await act("pause");
  await act("close", { kind: "closed_other" });
  await act("reopen");
  assert.equal((await svc()).status, "暂停中");
  await act("resume", { status: "当期申请" });
  assert.deepEqual((await svc()).targets, ["2029-04"]);
  const catalogId = (kind, name) => w.catalogs.find((c) => c.kind === kind && c.name === name).id;
  const createSortExample = (suffix, manager, details) => call("services", "POST", {
    student: { ...student, name: "排序样本" + suffix, manager: manager ? catalogId("manager", manager) : "" },
    service: { ...service, ...details },
  });
  const { id: early, studentId: earlyStudent } = await createSortExample("周", "刘靓", {
    teacher: catalogId("teacher", "吴怡丹"), projects: [catalogId("project", "修士"), catalogId("project", "博士")],
    targets: ["2027-10", "2027-04"], status: "未开始", progress: "研究计划",
  });
  const { id: late, studentId: lateStudent } = await createSortExample("安", "崔佳", {
    teacher: catalogId("teacher", "朱俊杰"), projects: [catalogId("project", "博士")],
    targets: ["2028-04"], status: "当期申请", progress: "发邮件中",
  });
  const sortedExamples = async (sort, sortDirection) => {
    const data = await call("exports", "POST", { scope: "filtered", filters: { phase: "progress", q: "排序样本", sort, sortDirection } });
    return data.services;
  };
  const serviceIds = (rows) => rows.map((s) => s.id);
  for (const [field, order] of [
    ["status", [early, late]], ["target", [early, late]], ["project", [late, early]],
    ["teacher", [early, late]], ["manager", [late, early]], ["progress", [late, early]],
    ["name", [late, early]],
  ]) {
    assert.deepEqual(serviceIds(await sortedExamples(field, "ascending")), order, field);
    assert.deepEqual(serviceIds(await sortedExamples(field, "descending")), [...order].reverse(), field);
  }
  const meeting = await call("students/" + earlyStudent + "/entries", "POST", {
    serviceId: early, kind: "progress", date: "2025-03-01", body: "会前记录",
  });
  await call("students/" + lateStudent + "/entries", "POST", {
    serviceId: late, kind: "progress", date: "2025-03-02", body: "另一名学生的跟进",
  });
  assert.deepEqual(serviceIds(await sortedExamples("updated")), [late, early]);
  await call("entries/" + meeting.id, "PATCH", { expectedVersion: 1, body: "会后更新" });
  assert.deepEqual(serviceIds(await sortedExamples("updated")), [early, late]);
  assert.deepEqual(serviceIds(await sortedExamples("updated", "ascending")), [late, early]);
  const laterService = (await sortedExamples("updated")).find(s => s.id === late);
  await call("services/" + late, "PATCH", { expectedVersion: laterService.version, major: "信息工程（修订）" });
  assert.deepEqual(serviceIds(await sortedExamples("updated")), [late, early]);
  assert.deepEqual(serviceIds(await sortedExamples("updated", "ascending")), [early, late]);
  assert.deepEqual(serviceIds(await sortedExamples("target")), [early, late]);
  const unassigned = await createSortExample("白", "", { teacher: "" });
  for (const field of ["teacher", "manager"]) {
    for (const direction of ["ascending", "descending"]) {
      assert.equal((await sortedExamples(field, direction)).at(-1).id, unassigned.id);
    }
  }
  const long = "=原样公式文本 " + "文字🌿".repeat(10000) + "\n".repeat(280);
  const first = await call("students/" + sid + "/entries", "POST", {
    serviceId: vid,
    kind: "progress",
    date: "2024-04-15",
    body: long + "末尾",
  });
  await call("students/" + sid + "/entries", "POST", {
    serviceId: vid,
    kind: "progress",
    date: "2025-04-15",
    body: "年度记录",
  });
  await call("students/" + sid + "/entries", "POST", {
    serviceId: second.id, kind: "progress", date: "2025-04-15", body: "另一份服务的单独跟进",
  });
  const log = await call("students/" + sid + "/entries", "POST", {
    serviceId: vid,
    kind: "application",
    date: "2025-04-16",
    body: "原文待核",
  });
  await call("entries/" + log.id, "PATCH", {
    expectedVersion: 1,
    body: "现文",
  });
  await call("entries/" + log.id + "/void", "POST", { expectedVersion: 2 });
  assert.ok(
    (await call("history/students/" + sid)).some((r) =>
      r.before?.includes("原文待核"),
    ),
  );
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet("进行中");
  sheet.getCell("A1").value = "学生姓名";
  sheet.dataValidations.add("Q2:Q1048576", {
    type: "list",
    allowBlank: true,
    formulae: ['"选项一,选项二"'],
  });
  sheet.getCell("C1").value = "签单时间";
  sheet.getCell("G1").value = "掌握语言";
  sheet.getCell("R1").value = "2024-04";
  sheet.getCell("S1").value = "4月";
  sheet.getCell("A2").value = "独立历史档案";
  sheet.getCell("C2").value = "2024-04";
  sheet.getCell("G2").value = "无日无英";
  sheet.getCell("R2").value = "04.15：早期进度（程）\n第二行补充\n04.16: 5月底前补材料";
  sheet.getCell("A3").value = "跨表同名";
  sheet.getCell("P1").value = "申请进度";
  sheet.getCell("P3").value = "出愿中";
  sheet.getCell("G3").value = "日英都有";
  sheet.getCell("S3").value = "04.18：缺年份\n04.19：仍待确认";
  sheet.getCell("R3").value = "05.18：与列头月份冲突";
  sheet.getRow(3).hidden = true;
  const pause = wb.addWorksheet("暂停中");
  pause.getCell("A1").value = "姓名";
  pause.getCell("A2").value = "跨表同名";
  pause.getCell("L2").value = "人员待核";
  pause.mergeCells("Q2:Q3");
  pause.getCell("Q2").value = "合并文字";
  pause.mergeCells("M2:N2");
  const applying = wb.addWorksheet("出愿中（学生管理）");
  applying.getCell("A1").value = "姓名";
  applying.getCell("A2").value = "学校候选";
  applying.getCell("P2").value = "仅内诺";
  applying.getCell("A3").value = "出愿跟进示例";
  applying.getCell("N3").value = "2026.09.29：10.03前交材料";
  const finished = wb.addWorksheet("已完成");
  finished.state = "hidden";
  finished.getCell("C1").value = "学生姓名";
  finished.getCell("C2").value = "旧结案";
  finished.getCell("L2").value = "已结单";
  finished.getCell("A2").value = "2023年4月";
  const bytes = await wb.xlsx.writeBuffer(),
    uploadOpts = {
      raw: true,
      headers: { "x-file-name": encodeURIComponent("合成验收.xlsx") },
    };
  await call("imports", "GET", undefined, { status: 403 });
  await call("imports", "POST", bytes, { ...uploadOpts, status: 403 });
  cookie = adminCookie;
  const batch = await call("imports", "POST", bytes, uploadOpts);
  assert.deepEqual(await call("imports", "POST", bytes, uploadOpts), batch);
  assert.ok((await call("imports")).some((b) => b.id === batch.id));
  await call("imports/" + batch.id + "/prepare", "POST", {});
  await call("imports/" + batch.id + "/advance", "POST", {});
  const pending = await call("imports/" + batch.id + "/review"),
    linked = await call("imports/" + batch.id + "/review?state=linked");
  assert.ok(linked.rows.some((r) => r.name === "独立历史档案"));
  assert.ok(pending.rows.filter((r) => r.name === "跨表同名").length === 2);
  const raw = await call(
    "imports/" +
      batch.id +
      "/review/" +
      pending.rows.find((r) => r.name === "跨表同名" && r.sheet === "进行中")
        .id,
  );
  assert.ok(raw.raw.hidden);
  assert.equal(raw.proposal.declaration, "");
  assert.ok(raw.issues.some((issue) => issue.includes("语言成绩")));
  assert.equal(raw.proposal.progress, "");
  assert.ok(raw.issues.some((issue) => issue.includes("原申请进度「出愿中」已停用")));
  assert.ok(raw.raw.cells.some((cell) => cell.a === "P3" && cell.text === "出愿中"));
  assert.equal(raw.proposal.entries[0].precision, "unknown");
  assert.deepEqual(raw.proposal.entries.map(({ date, body }) => [date, body]),
    [["", "05.18：与列头月份冲突"], ["", "04.18：缺年份\n04.19：仍待确认"]]);
  const rewardImport = { mode: "new", rowId: raw.id, proposal: { rewards: { teacher: { name: "测试教务", month: "2026-15" } } } };
  assert.equal((await call("imports/" + batch.id + "/resolve", "POST", rewardImport, { status: 422 })).field, "month");
  assert.equal((await call("imports/" + batch.id + "/review/" + raw.id)).state, "pending");
  const confirm = await call("imports/" + batch.id + "/resolve", "POST", {
    mode: "new",
    rowId: raw.id,
    proposal: { declaration: "已有成绩" },
  });
  assert.ok(confirm.studentId);
  const languagePath = "students/" + confirm.studentId;
  const reported = await call(languagePath);
  assert.equal(reported.declaration, "暂无语言成绩");
  assert.ok(!reported.missing.includes("scores"));
  const revisit = await call("imports/" + batch.id + "/review/" + raw.id);
  assert.equal(revisit.state, "linked");

  cookie = memberCookie;
  for (const action of ["review", "review/" + raw.id, "original"]) {
    await call("imports/" + batch.id + "/" + action, "GET", undefined, { status: 403 });
  }
  for (const action of ["prepare", "advance", "resolve"]) {
    await call("imports/" + batch.id + "/" + action, "POST", {}, { status: 403 });
  }
  const catalogSnapshot = (await call("workspace")).catalogs;
  const deletedItems = [
    service.channel, before.teacher, student.manager, service.projects[0], S.id,
  ].map((id) => catalogSnapshot.find((c) => c.id === id));
  await call("catalogs/teacher/" + S.id, "DELETE", { expectedVersion: 1 }, { status: 404 });
  await call("catalogs/school", "DELETE", {}, { status: 404 });
  await call("catalogs/school/" + S.id, "DELETE", { expectedVersion: 0 }, { status: 409 });
  await call("catalogs/school/" + S.id, "DELETE", { expectedVersion: 1 }, { cookie: "", status: 401 });
  for (const item of deletedItems) {
    const path = "catalogs/" + item.kind, removeKey = randomUUID();
    const remove = () => call(path + "/" + item.id, "DELETE",
      { expectedVersion: item.version }, { key: removeKey });
    assert.deepEqual(await remove(), { id: item.id });
    assert.deepEqual(await remove(), { id: item.id });
    assert.ok(!(await call(path)).some((c) => c.id === item.id));
    await call(path + "/" + item.id, "GET", undefined, { status: 404 });
    const history = await call("history/catalogs/" + item.id);
    assert.equal(history.filter((r) => JSON.parse(r.after).deleted).length, 1);
  }
  await call("catalogs/school/" + S.id, "PATCH", { active: true, expectedVersion: 2 }, { status: 404 });
  const replacement = await call("catalogs/school", "POST", { name: "合成大学", aliases: ["合大"] });
  assert.notEqual(replacement.id, S.id);
  await call("services/" + vid + "/applications", "POST", {
    expectedVersion: (await svc()).version, school: S.id, project: service.projects[1],
  }, { status: 422 });
  await call("applications/" + a1.id, "PATCH", {
    expectedVersion: 1, serviceVersion: (await svc()).version, program: "保留历史校名",
  });
  assert.equal((await svc()).rewards.teacher.recipient, before.teacher);

  const remaining = pending.rows.find((r) => r.name === "跨表同名" && r.sheet === "暂停中");
  const liveProject = catalogSnapshot.find((c) => c.id === service.projects[1]);
  const imported = await call("imports/" + batch.id + "/resolve", "POST", {
    rowId: remaining.id,
    mode: "existing",
    studentId: confirm.studentId,
    fillMissing: true,
    proposal: { ielts: "6.5", schools: [{ name: "合大", project: liveProject.name, submitted: true }] },
  }, { cookie: adminCookie });
  const englishOnly = await call(languagePath);
  assert.equal(englishOnly.declaration, "已有成绩");
  assert.equal(languageStatus(englishOnly), "无日语成绩，雅思 6.5");
  assert.equal((await call("services/" + imported.serviceId + "/applications"))[0].school, replacement.id);
  const later = await call("workspace?since=" + replay.workspace.cursor);
  const merged = mergeWorkspace(mergeWorkspace(initial.data, replay.workspace), later);
  const current = await call("workspace");
  const april = current.entries.filter((e) => e.source.startsWith("进行中!R2 ")).sort((a, b) => a.date.localeCompare(b.date));
  assert.deepEqual(april.map(({ date, body }) => [date, body]),
    [["2024-04-15", "早期进度（程）\n第二行补充"], ["2024-04-16", "5月底前补材料"]]);
  const yearMissing = current.entries.find((e) => e.source.startsWith("进行中!S3 "));
  assert.equal(yearMissing.date, "");
  assert.equal(yearMissing.rawDate, "4月");
  assert.equal(yearMissing.body, "缺年份\n仍待确认");
  assert.ok(current.entries.some((e) => e.kind === "application" && e.date === "2026-09-29" && e.body === "10.03前交材料"));
  assert.ok(current.entries.every((e) => !Object.hasOwn(e, "author")));
  for (const table of Object.keys(current)) {
    const byId = (rows) => [...rows].sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(byId(merged[table]), byId(current[table]), "synchronized " + table);
  }
  assert.deepEqual(mergeWorkspace(merged, replay.workspace), merged, "overlapping changes cannot roll back data");
  if (railway) {
    for (const [entry, originalBody] of [[yearMissing, sheet.getCell("S3").text], [april[0], "04.15：" + april[0].body]]) {
      const seq = await runtime.restartWithLegacyEntry(entry.id, originalBody);
      const delta = await call("workspace?since=" + (seq - 1));
      assert.equal(delta.full, false);
      assert.deepEqual(delta.data.entries.find((e) => e.id === entry.id), entry);
    }
  }
  const original = await call(
    "imports/" + batch.id + "/original",
    "GET",
    undefined,
    { binary: true, cookie: adminCookie },
  );
  assert.deepEqual(
    Buffer.from(await original.arrayBuffer()),
    Buffer.from(bytes),
  );
  const exportCourse = await call("services", "POST", { student: { name: "课时导出验收" },
    service: { serviceType: "teaching", totalUnits: 2.5, openingUnits: 0.25 } });
  await call("services/" + exportCourse.id + "/lessons", "POST", { date: "2026-01-01", units: 0.75, body: "导出课次", expectedVersion: 1 });
  const historicalCourse = await call("services", "POST", { student: { name: "历史课次导出验收" },
    service: { serviceType: "teaching", totalUnits: 125, openingUnits: 22 } });
  const historicalLessons = "services/" + historicalCourse.id + "/lessons";
  await call(historicalLessons, "POST", { date: "2026-01-01", minutes: 80, body: "历史课次", expectedVersion: 1 });
  await call(historicalLessons, "POST", { date: "2026-01-02", minutes: 120, body: "整课时课次", expectedVersion: 2 });
  const exp = await call("exports", "POST", { scope: "full" });
  assert.equal(exp.entries.filter((e) => e.id === first.id).length, 1);
  assert.ok(!("users" in exp));
  assert.equal(exp.imports.length, 1);
  const filtered = await call("exports", "POST", {
    scope: "filtered",
    filters: { phase: "progress", q: "另一份服务的单独跟进", sort: "target", sortDirection: "descending" },
  });
  assert.deepEqual(filtered.services.map((s) => s.id), [second.id]);
  const admittedList = await call("exports", "POST", {
    scope: "filtered", filters: { phase: "admitted", q: "年度记录", closure: "refund", status: "暂停中", sort: "status" },
  });
  assert.deepEqual(admittedList.services.map((s) => s.id), [vid]);
  assert.equal(admittedList.filters.closure, "");
  assert.equal(admittedList.filters.status, "");
  assert.equal(admittedList.filters.sort, "updated");
  const frontendFiles = await readdir(clientDirectory, { recursive: true }),
    workerName = frontendFiles.find((x) => /export\.worker-.*\.js$/.test(x));
  assert.ok(workerName);
  const worker = new Worker(
    `const {parentPort}=require("node:worker_threads");globalThis.self=globalThis;globalThis.postMessage=(value)=>parentPort.postMessage(value);import(${JSON.stringify(pathToFileURL(resolve(clientDirectory, workerName)).href)}).then(()=>parentPort.on("message",data=>self.onmessage({data})));`,
    { eval: true },
  );
  try {
    async function renderReport(data) {
      const response = await new Promise((res, rej) => {
        worker.once("error", rej);
        worker.once("message", (result) => {
          worker.off("error", rej);
          res(result);
        });
        worker.postMessage(data);
      });
      assert.equal(response.ok, true);
      const book = new ExcelJS.Workbook();
      await book.xlsx.load(response.buffer);
      for (const sheet of book.worksheets) {
        assert.ok(!sheet.getRow(1).values.includes("学生编号"));
        sheet.eachRow((row) => row.eachCell((cell) => {
          assert.doesNotMatch(cell.text, /ST-[0-9a-f]{8}-[0-9a-f-]{27}/i);
        }));
      }
      return book;
    }
    const output = await renderReport(exp);
    const withPlans=await renderReport({...exp,plans:[
      {id:"PL-qa",serviceId:vid,state:"active",school:S.id,materials:"未开始"},
      {id:"PL-qa2",serviceId:vid,state:"active",school:S.id,stage:"processing"},
    ]});
    assert.equal(withPlans.getWorksheet("拟出愿").getCell("A2").text,"PL-qa");
    assert.equal(withPlans.getWorksheet("拟出愿").getCell("S2").text, "拟出愿");
    assert.equal(withPlans.getWorksheet("拟出愿").getCell("S3").text, "出愿中");
    assert.equal(withPlans.getWorksheet("学校申请").getCell("P1").text, "出愿完成时间");
    assert.ok(!withPlans.getWorksheet("学校申请").getSheetValues().some(r=>r?.[1]==="PL-qa"));
    assert.equal(withPlans.getWorksheet("学校申请").getSheetValues().find(r=>r?.[1]===a1.id)[16],"日期未知");
    const courseSheet = output.getWorksheet("授课服务").getSheetValues(), lessonSheet = output.getWorksheet("授课总结").getSheetValues();
    assert.deepEqual(courseSheet[1].slice(-3), ["总课时", "已授课时", "剩余课时"]);
    assert.deepEqual(courseSheet.find(row => row?.[1] === exportCourse.id).slice(-3), [2.5, 1.5, 1]);
    const unitsColumn = lessonSheet[1].indexOf("本次课时");
    assert.equal(lessonSheet.find(row => row?.[1] === exportCourse.id)[unitsColumn], 1);
    assert.deepEqual(courseSheet.find(row => row?.[1] === historicalCourse.id).slice(-3), [125, 25.5, 99.5]);
    assert.deepEqual(lessonSheet.filter(row => row?.[1] === historicalCourse.id).map(row => row[unitsColumn]).sort(), [1.5, 2]);
    const archives = output.getWorksheet("学生档案").getSheetValues();
    const languageCol = archives[1].indexOf("语言声明");
    assert.equal(archives.find((row) => row?.[1] === "跨表同名")[languageCol], "无日语成绩，雅思 6.5");
    assert.equal(archives.find((row) => row?.[1] === "独立历史档案")[languageCol], "暂无语言成绩");
    const filteredReport = await renderReport(filtered);
    assert.equal(filteredReport.getWorksheet("当前筛选").getCell("B2").text, "验收新姓名");
    assert.equal(filteredReport.getWorksheet("当前筛选").getCell("A2").text, second.id);
    const selected = filteredReport.getWorksheet("当前筛选");
    const entry = filtered.entries.find(e => e.serviceId === second.id && e.body === "另一份服务的单独跟进");
    const updateColumn = selected.getRow(1).values.indexOf("更新时间");
    assert.equal(selected.getRow(2).getCell(updateColumn).text, timeLabel(entry.updatedAt));
    const changed = structuredClone(filtered);
    changed.services[0].updatedAt = "2099-01-01T15:01:00Z";
    const revised = (await renderReport(changed)).getWorksheet("当前筛选");
    assert.equal(revised.getRow(2).getCell(updateColumn).text, timeLabel(changed.services[0].updatedAt));
    const filterSummary = new Map(filteredReport.getWorksheet("筛选条件").getSheetValues().slice(2).map((row) => row.slice(1)));
    assert.equal(filterSummary.get("排序"), "目标时间");
    assert.equal(filterSummary.get("排序方向"), "降序");
    const missingTargets = await call("exports", "POST", { scope: "filtered", filters: { intake: "none" } });
    assert.ok(missingTargets.services.every(s => !s.targets.length));
    const missingReport = await renderReport(missingTargets);
    const missingSummary = new Map(missingReport.getWorksheet("筛选条件").getSheetValues().slice(2).map(row => row.slice(1)));
    assert.equal(missingSummary.get("入学目标"), "目标待补");
    const admittedReport = await renderReport(admittedList);
    assert.equal(admittedReport.getWorksheet("当前筛选").getCell("C2").text, "已合格");
    const paySheet = admittedReport.getWorksheet("当前筛选"), payHeaders = paySheet.getRow(1).values;
    for (const [label, value] of [["教务工资年月", registered.rewards.teacher.month], ["学管工资年月", "2025-09"],
      ["办理时默认工资月", registered.performance.defaultMonth], ["最近更正原因", "验收跨月更正"]]) {
      assert.equal(paySheet.getRow(2).getCell(payHeaders.indexOf(label)).text, value);
    }
    const groupFilter = admittedReport.getWorksheet("筛选条件").getSheetValues().find((row) => row?.[1] === "工作台分类");
    assert.equal(groupFilter[2], "已合格");
    const roster = output.getWorksheet("业务名册").getSheetValues();
    assert.ok(deletedItems.every((item) => !roster.some((r) => r?.[1] === item.id)));
    assert.ok(roster.some((r) => r?.[1] === replacement.id));
    const schoolRow = output.getWorksheet("学校申请").getSheetValues().find((r) => r?.[1] === a1.id);
    assert.equal(schoolRow[3], "合成大学");
    assert.equal(schoolRow[4], deletedItems.find((c) => c.kind === "project").name);
    const logs = output.getWorksheet("常规进度");
    const headers = logs.getRow(1).values;
    assert.ok(
      headers.includes("2024-04") &&
        headers.includes("2025-04") &&
        headers.includes("日期待确认"),
    );
    let text = "";
    logs.eachRow((row, n) => {
      if (n > 1 && row.getCell(1).text === "验收新姓名") {
        const c = row.getCell(headers.indexOf("2024-04"));
        text += c.text;
        assert.notEqual(c.type, ExcelJS.ValueType.Formula);
        assert.ok(c.text.length <= 32767);
      }
    });
    assert.ok(text.includes(long + "末尾"));
    const details = output.getWorksheet("记录明细");
    const columns = details.getRow(1).values;
    assert.ok(!columns.includes("原录入人"));
    assert.ok(!columns.includes("原日期文字"));
    const detail = details.getSheetValues().find((r) => r?.[1] === april[0].id);
    assert.equal(detail[columns.indexOf("学生姓名")], "独立历史档案");
    assert.equal(detail[columns.indexOf("正文")], april[0].body);
    assert.equal(detail[columns.indexOf("业务日期")], april[0].date);
    assert.equal(detail[columns.indexOf("来源")], april[0].source);
    const pendingDetail = details.getSheetValues().find((r) => r?.[1] === yearMissing.id);
    assert.equal(pendingDetail[columns.indexOf("正文")], yearMissing.body);
    const monthlyRows = logs.getSheetValues();
    const pendingName = pendingDetail[columns.indexOf("学生姓名")];
    const undatedColumn = headers.indexOf("日期待确认");
    assert.ok(monthlyRows.some((r) => r?.[1] === pendingName &&
      r[undatedColumn]?.split("\n\n").includes(yearMissing.body + "  " + yearMissing.source)));
    const monthly = monthlyRows.find((r) => r?.[1] === "独立历史档案")[headers.indexOf("2024-04")];
    assert.match(monthly, /2024-04-15  早期进度（程）/u);
    assert.doesNotMatch(monthly, /作者未知|04\.15：/u);
    assert.ok(output.getWorksheet("来源单元格").rowCount > 10);
    const revisions = output.getWorksheet("历史变更");
    assert.ok(revisions.rowCount > 10);
    assert.ok(!revisions.getRow(1).values.includes("版本"));
  } finally {
    await worker.terminate();
  }
  await call(languagePath, "PATCH", { expectedVersion: englishOnly.version, jlpt: "N2合格" });
  const bilingual = await call(languagePath);
  assert.equal(languageStatus(bilingual), "JLPT N2合格，雅思 6.5");
  await call(languagePath, "PATCH", { expectedVersion: englishOnly.version, ielts: "" }, { status: 409 });
  await call(languagePath, "PATCH", { expectedVersion: bilingual.version, ielts: "" });
  const japaneseOnly = await call(languagePath);
  assert.equal(languageStatus(japaneseOnly), "无英语成绩，JLPT N2合格");
  await call(languagePath, "PATCH", { expectedVersion: japaneseOnly.version, jlpt: "" });
  const noScores = await call(languagePath);
  assert.equal(languageStatus(noScores), "暂无语言成绩");
  assert.equal(noScores.declaration, "暂无语言成绩");
  assert.ok(!noScores.missing.includes("scores"));
  await call(languagePath, "PATCH", { expectedVersion: noScores.version, declaration: "已有成绩" }, { status: 422 });
  const studentPath = "students/" + sid, servicePath = "services/" + vid;
  const [priorStudent, priorService] = await Promise.all([call(studentPath), svc()]);
  const jointEdit = {
    expectedVersion: priorService.version,
    notes: "已核对服务进度",
    student: { expectedVersion: priorStudent.version, name: "验收联合编辑" },
  };
  for (const [fields, status] of [
    [{ expectedVersion: priorService.version - 1 }, 409],
    [{ student: { ...jointEdit.student, expectedVersion: priorStudent.version - 1 } }, 409],
    [{ risk: "无效选项" }, 422],
    [{ student: { ...jointEdit.student, name: "" } }, 422],
    [{ student: { ...jointEdit.student, name: "跨表同名" } }, 409],
  ]) {
    await call(servicePath, "PATCH", { ...jointEdit, ...fields }, { status });
  }
  assert.deepEqual(await call(studentPath), priorStudent);
  assert.deepEqual(await svc(), priorService);
  const jointOptions = { key: randomUUID(), headers: syncHeaders((await call("workspace?since=0")).cursor) };
  const jointSave = await call(servicePath, "PATCH", jointEdit, jointOptions);
  assert.deepEqual(await call(servicePath, "PATCH", jointEdit, jointOptions), jointSave);
  const { students: [updatedStudent], services: [updatedService] } = jointSave.workspace.data;
  assert.equal(updatedStudent.id, sid);
  assert.equal(updatedStudent.name, jointEdit.student.name);
  assert.equal(updatedStudent.version, priorStudent.version + 1);
  assert.equal(updatedService.id, vid);
  assert.equal(updatedService.notes, jointEdit.notes);
  assert.equal(updatedService.version, priorService.version + 1);
  assert.deepEqual(await call(studentPath), updatedStudent);
  assert.deepEqual(await svc(), updatedService);
  // A field edit only changes its owner, even with multiple services on the same student.
  const otherService = await call(secondPath);
  await call(studentPath, "PATCH", { expectedVersion: updatedStudent.version, orderMonth: "2026-13" }, { status: 422 });
  await call(studentPath, "PATCH", { expectedVersion: updatedStudent.version, orderMonth: "2026-03" });
  const dated = await call(studentPath);
  await call(studentPath, "PATCH", { expectedVersion: dated.version, name: "学生字段单独验收" });
  const renamed = await call(studentPath);
  assert.equal(renamed.orderMonth, "2026-03");
  assert.equal(renamed.name, "学生字段单独验收");
  await editService({ special: "特记第一行\n第二行" });
  await editService({ notes: "只属于当前申请服务" });
  const annotated = await svc();
  assert.equal(annotated.special, "特记第一行\n第二行");
  assert.equal(annotated.notes, "只属于当前申请服务");
  await editService({ notes: "" });
  assert.equal((await svc()).notes, "");
  assert.equal((await svc()).special, annotated.special);
  assert.deepEqual(await call(secondPath), otherService);
  assert.deepEqual(await call(studentPath), renamed);
  const oldChannel = deletedItems.find((c) => c.kind === "channel");
  const deletedNameBook = new ExcelJS.Workbook();
  deletedNameBook.addWorksheet("进行中").addRows([
    ["学生姓名", "甲方"], ["验收旧渠道", oldChannel.name],
  ]);
  cookie = adminCookie;
  const checkBatch = await call("imports", "POST", await deletedNameBook.xlsx.writeBuffer(), uploadOpts);
  const checkPath = "imports/" + checkBatch.id;
  await call(checkPath + "/prepare", "POST", {});
  await call(checkPath + "/advance", "POST", {});
  const unresolved = await call(checkPath + "/review");
  assert.ok(unresolved.rows[0].issues.some((issue) => issue.includes(oldChannel.name) && issue.includes("删除")));
  assert.ok(!(await call("catalogs/channel")).some((c) => c.name === oldChannel.name));
  const resetPassword = "r" + tooShort;
  await call("admin/users/" + staff.id, "PATCH", { action: "reset", password: tooShort }, { status: 422 });
  await call("admin/users/" + staff.id, "PATCH", {
    action: "reset",
    password: resetPassword,
  });
  await call("workspace", "GET", undefined, {
    cookie: memberCookie,
    status: 401,
  });
  await call(
    "auth/sign-in/username",
    "POST",
    { username: "qa.member", password: resetPassword },
    { login: true },
  );
  const newPassword = "s" + tooShort;
  await call("auth/change-password", "POST", { currentPassword: resetPassword, newPassword: tooShort }, { status: 400 });
  await call("auth/change-password", "POST", { currentPassword: resetPassword, newPassword }, { login: true });
  assert.equal((await call("access")).user.id, staff.id);
  const renewed = cookie;
  cookie = adminCookie;
  const teaching = await call("services","POST",{ student: {name:"课次验收"}, service: {serviceType:"teaching",totalMinutes:180,openingMinutes:30} });
  const coursePath = "services/"+teaching.id;
  const lessonBody = {date:"2026-01-01",minutes:45,body:"第一节课总结",expectedVersion:1};
  const lessonKey = {key:randomUUID()};
  await call(coursePath+"/lessons","POST",lessonBody,lessonKey);
  await call(coursePath+"/lessons","POST",lessonBody,lessonKey);
  const course = await call(coursePath);
  assert.equal(course.teaching.lessons.length,1);
  assert.equal(course.teaching.lessons[0].teacher,(await call("access")).user.name);
  assert.equal(course.teaching.lessons[0].teacherId,ownerAccess.id);
  assert.equal(course.teaching.lessons[0].updatedAt,course.updatedAt);
  const lessonPath = coursePath+"/lessons/"+course.teaching.lessons[0].id;
  await call(lessonPath,"PATCH",{minutes:200,expectedVersion:2},{status:422});
  await call(lessonPath,"PATCH",{minutes:60,body:"本节更正",expectedVersion:2},{cookie:renewed});
  const correctedCourse = await call(coursePath);
  assert.equal(correctedCourse.teaching.lessons[0].teacherId,ownerAccess.id);
  assert.equal(correctedCourse.teaching.lessons[0].teacher,ownerAccess.name);
  assert.equal(correctedCourse.teaching.lessons[0].updatedAt,correctedCourse.updatedAt);
  await call(coursePath+"/actions/pause","POST",{expectedVersion:3},{status:422});
  await call(coursePath+"/actions/finish-teaching","POST",{expectedVersion:3});
  assert.equal((await call(coursePath)).teaching.lessons[0].updatedAt,correctedCourse.updatedAt);
  await call(coursePath+"/lessons","POST",{...lessonBody,expectedVersion:4},{status:422});
  await call(lessonPath+"/void","POST",{expectedVersion:4});
  await call(coursePath+"/actions/resume-teaching","POST",{expectedVersion:5});
  const finalCourse = await call(coursePath);
  assert.equal(finalCourse.teaching.lessons[0].voided,true);
  assert.equal(finalCourse.phase,"progress");
  if (railway) {
    // Reproduce old lessons which saved only the login, alongside another
    // teacher's lesson. Neither the old source record nor the audit log changes.
    const original = (await call("access", "GET", undefined, {cookie:renewed})).user;
    const mixed = await call("services","POST",{student:{name:"授课人显示验收"},service:{serviceType:"teaching",totalUnits:5}});
    const path = "services/"+mixed.id;
    await call(path+"/lessons","POST",lessonBody,{cookie:renewed});
    await runtime.withTestDatabase(async db => {
      const row=await db.prepare("SELECT data FROM services WHERE id=?").bind(mixed.id).first();
      const data=JSON.parse(row.data);
      const first=data.teaching.lessons[0];
      delete first.teacherId;
      first.teacher=original.username;
      await db.prepare("UPDATE services SET data=? WHERE id=?").bind(JSON.stringify(data),mixed.id).run();
    });
    const cursor=(await call("workspace?sync=1")).cursor;
    const saved=await call(path+"/lessons","POST",{...lessonBody,expectedVersion:2},{headers:syncHeaders(cursor)});
    const check = services => {
      const found=services.find(row=>row.id===mixed.id);
      assert.deepEqual(found.teaching.lessons.map(l=>l.teacher),[original.name,ownerAccess.name]);
      assert.deepEqual(found.teaching.lessons.map(l=>l.minutes),[45,45]);
    };
    check(saved.workspace.data.services);
    check((await call("workspace?since="+cursor)).data.services);
    check((await call("access?workspace=1")).workspace.data.services);
    check([(await call(path))]);
    check(await call("services"));
    check((await call("exports","POST",{scope:"full"})).services);
    await runtime.withTestDatabase(async db=>{
      const row=await db.prepare("SELECT data FROM services WHERE id=?").bind(mixed.id).first();
      assert.equal(JSON.parse(row.data).teaching.lessons[0].teacher,original.username);
    });
  }
  const unitCourse = await call("services", "POST", { student: { name: "小数课时验收" },
    service: { serviceType: "teaching", totalUnits: 1, openingUnits: 0.01 } });
  const unitPath = "services/" + unitCourse.id;
  const recordUnits = (units, version, options) => call(unitPath + "/lessons", "POST",
    { date: "2026-01-01", units, body: "小数课时", expectedVersion: version }, options);
  await recordUnits(0.33, 1);
  await recordUnits(0.66, 2);
  const unitRecord = await call(unitPath);
  assert.equal(unitRecord.teaching.openingMinutes, 0);
  assert.deepEqual(unitRecord.teaching.lessons.map(l => l.minutes), [30, 30]);
  await recordUnits(0.25, 3, { status: 422 });
  await call(unitPath + "/lessons/" + unitRecord.teaching.lessons[1].id + "/void", "POST", { expectedVersion: 3 });
  await recordUnits(0.66, 4);
  await recordUnits(0.24, 5);
  const shortLesson = (await call(unitPath)).teaching.lessons.at(-1);
  assert.equal(shortLesson.minutes, 0);
  await call(unitPath + "/lessons/" + shortLesson.id + "/void", "POST", { expectedVersion: 6 });
  const legacy = await call("services", "POST", { student: { name: "历史课时验收" },
    service: { serviceType: "teaching", totalMinutes: 100, openingMinutes: 1 } });
  const legacyPath = "services/" + legacy.id;
  await call(legacyPath + "/lessons", "POST", { date: "2026-01-01", minutes: 50, body: "旧课次", expectedVersion: 1 });
  const legacyLesson = (await call(legacyPath)).teaching.lessons[0];
  await call(legacyPath + "/lessons/" + legacyLesson.id, "PATCH", { expectedVersion: 2, units: 1, body: "只更正总结" });
  await call(legacyPath + "/teaching", "PATCH", { expectedVersion: 3, totalUnits: 1.5, openingUnits: 0 });
  const kept = (await call(legacyPath)).teaching;
  assert.deepEqual([kept.totalMinutes, kept.openingMinutes, kept.lessons[0].minutes], [100, 1, 50]);
  await call(legacyPath + "/lessons", "POST", { date: "2026-01-01", minutes: 15, body: "临界课次", expectedVersion: 4 });
  await call(legacyPath + "/lessons", "POST", { date: "2026-01-01", minutes: 15, body: "超出逐节累计余额", expectedVersion: 5 }, { status: 422 });
  const existingNotes = "students/"+sid+"/entries";
  await call(existingNotes,"POST",{kind:"progress",body:"须选择服务"},{status:422});
  await call(existingNotes,"POST",{kind:"progress",serviceId:teaching.id,body:"应拒绝"},{status:422});
  const scoped = await call(existingNotes,"POST",{kind:"progress",serviceId:second.id,body:"只属于第二份服务"});
  assert.equal((await call("entries/"+scoped.id)).serviceId,second.id);
  await call(existingNotes,"POST",{kind:"progress",serviceId:"missing-service",body:"不应保存"},{status:404});
  await call("students/missing-student/entries","POST",{kind:"progress",serviceId:second.id,body:"不应保存"},{status:404});
  const afterEntries = (await call("access?since=" + initial.cursor)).workspace;
  assert.deepEqual(afterEntries, await call("workspace?since=" + initial.cursor));
  const activeCatalog = (await call("workspace")).catalogs.filter(c => c.active && !c.deleted);
  const activeId = kind => activeCatalog.find(c => c.kind === kind).id;
  const newService = { ...service, status: "当期申请", projects: [activeId("project")], teacher: activeId("teacher"), channel: activeId("channel") };
  const directlyClosed = { service: newService, phase: "completed", closure: { kind: "closed_other" } };
  const createdClosed = await call("students/" + sid + "/services", "POST", directlyClosed);
  assert.equal(createdClosed.tailEvent, "closed");
  assert.equal(createdClosed.performancePending, true);
  const concurrentPay = "services/" + createdClosed.id + "/performance";
  await supervise(ownerAccess.id, false);
  assert.equal((await call("access")).user.role, "admin");
  assert.equal((await call("access")).user.canConfirmPerformance, true);
  const competing = await Promise.all(["include", "exclude"].map(decision => runtime.dispatchFetch(origin + "/api/" + concurrentPay, {
    method: "PUT", headers: { origin, cookie, "content-type": "application/json", "Idempotency-Key": randomUUID() },
    body: JSON.stringify({ expectedVersion: 1, decision, recipients: { teacher: activeId("teacher"), manager: activeId("manager") } }),
  })));
  assert.deepEqual(competing.map(r => r.status).sort(), [200, 409]); await Promise.all(competing.map(r => r.json()));
  const won = await call("services/" + createdClosed.id);
  assert.equal(won.version, 2);
  assert.equal(Object.keys(won.rewards).length, won.performance.status === "included" ? 2 : 0);
  const directlyAdmitted = await call("students/" + sid + "/services", "POST", { ...directlyClosed,
    applications: [{ school: activeId("school"), project: activeId("project"), admitted: true, received: "2026-01-01" }] });
  assert.equal(directlyAdmitted.tailEvent, "admitted");
  assert.equal(directlyAdmitted.performancePending, true);
  const [onlyOffer] = await call("services/" + directlyAdmitted.serviceId + "/applications");
  const revoke = await call("applications/" + onlyOffer.id + "/void", "POST", { expectedVersion: 1, serviceVersion: 1 });
  assert.equal(revoke.tailEvent, "closed");
  assert.equal(revoke.performancePending, undefined);
  assert.equal(revoke.serviceId, directlyAdmitted.serviceId);
  await checkInstitutionEditing(call, service, { importPath: checkPath, rowId: unresolved.rows[0].id, memberCookie: renewed });
  const temporary = await call("students", "POST", { name: "同步删除验收", orderMonth: "2026-11", location: "日本" });
  const cached = await call("workspace?sync=1");
  const archived = cached.data.students.find(st => st.id === temporary.id);
  assert.ok(archived);
  const removeFixture = db => db.batch([
    db.prepare("INSERT INTO revisions(entity,entity_id,student_id,service_id,version,action,actor,actor_id,at,before,after) VALUES('students',?,?,'',?,'删除测试档案','test','test',?,?,'{}')")
      .bind(archived.id, archived.id, archived.version + 1, new Date().toISOString(), JSON.stringify(archived)),
    db.prepare("DELETE FROM students WHERE id=?").bind(archived.id),
  ]);
  if (railway) await runtime.withTestDatabase(removeFixture);
  else await removeFixture(await runtime.getD1Database("DB"));
  const refreshed = await call("workspace?since=" + cached.cursor);
  assert.equal(refreshed.full, true);
  assert.ok(refreshed.cursor > cached.cursor);
  assert.deepEqual(mergeWorkspace(cached.data, refreshed), { ...cached.data, students: cached.data.students.filter(st => st.id !== archived.id) });
  assert.equal((await call("workspace?since=" + refreshed.cursor)).full, false);
  // A module administrator can import historical confirmed rewards without a separate grant.
  const payBook = new ExcelJS.Workbook(), paySource = payBook.addWorksheet("已完成");
  paySource.getCell("C1").value = "学生姓名"; paySource.getCell("C2").value = "历史奖金授权验收";
  paySource.getCell("L2").value = "已结单"; paySource.getCell("M2").value = "教务王瑜 2025年09月";
  const payBatch = "imports/" + (await call("imports", "POST", await payBook.xlsx.writeBuffer(), uploadOpts)).id;
  await call(payBatch + "/prepare", "POST", {});
  const paySourceRow = (await call(payBatch + "/review")).rows[0];
  const payImport = { mode: "new", rowId: paySourceRow.id };
  await supervise(ownerAccess.id, false);
  assert.equal((await call("access")).user.isAcademicSupervisor, false);
  const importedPay = await call(payBatch + "/resolve", "POST", payImport);
  const importedTeacher = (await call("services/" + importedPay.serviceId)).rewards.teacher;
  assert.equal(importedTeacher.confirmed, true);
  assert.equal(importedTeacher.month, "2025-09");
  await checkStudentRecycling(call, { id: sid, applicationId: vid, staffCookie: renewed, adminCookie, grant: enabled => supervise(staff.id, enabled) });
  if (railway) {
    const { checkPlans } = await import("./test-application-plans.mjs");
    await checkPlans({ runtime, call, student, service, staff, ownerAccess, memberCookie: renewed, supervise });
  }
  await call("admin/users/" + staff.id, "PATCH", { action: "disable" });
  await call("workspace", "GET", undefined, { cookie: renewed, status: 401 });
  await call(
    "exports",
    "POST",
    { scope: "full" },
    { headers: { origin: "https://unrelated.invalid" }, status: 403 },
  );
  const {profileIdentity}=await import("../railway/tyai-users.mjs");
  const checkDisable=async db=>{
    const claim={kind:"provision",phase:"disable",role:"admin",local:ownerAccess.id};
    const sessions=()=>db.prepare('SELECT count(*) AS n FROM "session" WHERE user_id=?').bind(claim.local).first();
    await assert.rejects(profileIdentity(db,{...claim,local:""}),{status:403});
    assert.ok(Number((await sessions()).n)>0);
    for(let i=0;i<2;i++)assert.deepEqual(await profileIdentity(db,claim),{id:claim.local,disabled:true});
    assert.equal(Number((await sessions()).n),0);
    await assert.rejects(profileIdentity(db,{...claim,kind:"user"}),{status:403});
    await assert.rejects(profileIdentity(db,{...claim,phase:"prepare"}),{status:409});
    assert.ok(await db.prepare("SELECT id FROM students WHERE id=?").bind(sid).first());
  };
  if(railway)await runtime.withTestDatabase(checkDisable);
  else await checkDisable(await runtime.getD1Database("DB"));
  await call("workspace", "GET", undefined, { cookie, status: 401 });
  console.log(
    "S-Profile passed " +
      checks +
      " HTTP checks, transactional concurrency checks and Excel round-trip assertions.",
  );
}
try {
  await run();
} finally {
  await runtime.dispose();
}
