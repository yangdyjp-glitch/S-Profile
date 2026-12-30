// Exercise the actual desktop and HTTP API using a disposable loopback database.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { createRailwayApp } from "../railway/server.mjs";

const { chromium } = await import(process.env.PROFILE_PLAYWRIGHT || "playwright");
const tmp = await mkdtempDisposable(join(tmpdir(), "sprofile-schools-ui-"));
let runtime, browser;
const server = serve({ port: 0, hostname: "127.0.0.1", fetch: (req) => runtime.app.fetch(req) });
if (!server.listening) await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port,
  key = randomUUID(),
  password = randomBytes(20).toString("hex");
try {
  runtime = await createRailwayApp({
    directory: tmp.path,
    origin,
    planFlags: { APP_PLAN_ENABLED: "1", APP_PLAN_USERS: "qa.admin,qa.teacher" },
    secret: randomBytes(40).toString("hex"),
    ownerDigest: createHash("sha256").update(key).digest("hex"),
  });
  browser = await chromium.launch({
    ...(process.env.PROFILE_BROWSER && { executablePath: process.env.PROFILE_BROWSER }),
    headless: true,
  });
  const ctx = () => browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 950 } });
  const admin = await ctx();
  async function post(c, path, data, headers = {}, method = "POST") {
    const r = await c.request.fetch("/api/" + path, {
      method,
      data,
      headers: { origin, "idempotency-key": randomUUID(), ...headers },
    });
    assert(r.ok(), path + " " + r.status() + " " + (r.ok() ? "" : await r.text()));
    return r.json();
  }
  const setup = { "x-s-profile-setup": key },
    { ticket } = await post(admin, "setup/ticket", {}, setup);
  await post(admin, "setup/complete", { ticket, username: "qa.admin", name: "测试管理员", password }, setup);
  await post(admin, "auth/sign-in/username", { username: "qa.admin", password });
  const teacher = await ctx();
  const teacherName = "试用教务";
  const { id: teacherId } = await post(admin, "catalogs/teacher", { name: teacherName });
  const member = await post(admin, "admin/users", { username: "qa.teacher", name: teacherName, password, role: "user" });
  await post(teacher, "auth/sign-in/username", { username: "qa.teacher", password });
  const name = "出愿测试学生";
  const { catalogs } = await (await admin.request.get("/api/workspace")).json();
  const cat = (kind) => catalogs.find((c) => c.kind === kind).id;
  const { id: studentId } = await post(admin, "students", {
    name,
    orderMonth: "2026-11",
    location: "日本",
    manager: cat("manager"),
  });
  const { id: applicationId } = await post(admin, "students/" + studentId + "/services", {
    service: {
      teacher: teacherId,
      channel: cat("channel"),
      projects: [cat("project")],
      major: "计算机科学与技术及人工智能",
      original: ["2027-04"],
      status: "当期申请",
      collection: "收集中",
      production: "制作中",
      progress: "研究计划",
      risk: "暂无风险",
      publication: "未发布",
    },
  });
  const { id: first } = await post(admin, "catalogs/school", { name: "甲大学" });
  await post(admin, "catalogs/school", { name: "乙大学" });
  await post(admin, "catalogs/school", { name: "丙大学" });
  const errors = [];
  const page = await teacher.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", (err) => errors.push(err.message));
  const button = (parent, name) => parent.getByRole("button", { name, exact: true });
  const list = page.locator("#school-list");
  const dialog = page.locator("dialog[open]");
  const inline = page.locator(".school-inline");
  const guide = "https://example.invalid/guide.pdf?year=2027&department=1";
  const screenshot = async (name, element = list) => {
    if (process.env.PLAN_QA_OUTPUT)
      await element.screenshot({ path: join(process.env.PLAN_QA_OUTPUT, name + ".png") });
  };
  const add = async (school) => {
    await button(list, "新增学校").click();
    await dialog.getByLabel("学校名称", { exact: true }).fill(school);
    await button(dialog, school).click();
    assert.equal(await dialog.getByLabel("申请项目", { exact: true }).inputValue(), cat("project"));
    assert.equal(await dialog.locator("input:visible:not([type=checkbox]), select:visible").count(), 4);
    assert.equal(await dialog.getByText(/材料状态|截止要求/).count(), 0);
  };
  const save = async (container, name) => {
    await button(container, name).click();
    await container.waitFor({ state: "hidden" });
  };
  const read = async () => (await teacher.request.get("/api/workspace")).json();
  const board = async (phase, planned, processing, submitted) => {
    await page.goto("/#services");
    const tab = page.locator(".phase-card." + phase);
    await tab.click();
    assert.equal(await tab.locator("strong").textContent(), "1");
    const opposite = phase === "applying" ? "progress" : "applying";
    assert.equal(await page.locator(".phase-card." + opposite + " strong").textContent(), "0");
    const link = page.locator(".school-count-link");
    await link.waitFor();
    assert.equal(await link.count(), 1);
    assert.equal(await page.locator('select[name="teacher"], select[name="manager"]').count(), 0);
    assert.equal(await button(page, "同步监控").count(), 0);
    assert.equal(await link.innerText(), [planned, processing, submitted].join("/"));
    assert.equal(await link.getAttribute("title"), "拟出愿 " + planned + " / 出愿中 " + processing + " / 已出愿 " + submitted + " · 查看学校");
    const colors = await link.locator("[data-stage]").evaluateAll(nodes => nodes.map(n => getComputedStyle(n).color));
    assert.deepEqual(colors, ["rgb(189, 46, 54)", "rgb(22, 115, 72)", "rgb(23, 93, 176)"]);
    const major = page.locator(".services-table .major-text");
    assert.equal(await major.locator("..").getAttribute("title"), "计算机科学与技术及人工智能");
    assert.ok(await major.evaluate(n => n.scrollWidth > n.clientWidth && getComputedStyle(n).textOverflow === "ellipsis"));
    if (phase === "progress" && !planned && !submitted) {
      const original = page.viewportSize();
      await page.setViewportSize({ width: 1920, height: original.height });
      const difference = await major.evaluate(n => {
        const nine = document.createRange();
        nine.setStart(n.firstChild, 0);
        nine.setEnd(n.firstChild, 9);
        return n.getBoundingClientRect().width - nine.getBoundingClientRect().width;
      });
      assert.ok(Math.abs(difference) < 1, "The wide layout reserves nine Chinese characters for the major");
      await page.setViewportSize(original);
    }
    const column = await link.evaluate((button) => {
      const cell = button.closest("td");
      const headers = cell.closest("table").tHead.rows[0].cells;
      return {
        heading: headers[cell.cellIndex].innerText,
        before: headers[cell.cellIndex - 1].innerText,
        after: headers[cell.cellIndex + 1].innerText,
        followUpWidth: headers[cell.cellIndex + 1].clientWidth,
        aligned: cell.parentElement.cells.length === headers.length,
      };
    });
    assert.equal(column.heading, "出愿状态");
    assert.equal(await page.locator("th.school-count-col").getAttribute("title"), "拟出愿 / 出愿中 / 已出愿");
    if (phase === "progress") assert.equal(column.before, "潜在风险");
    assert.equal(column.after, "最新跟进");
    assert.ok(column.followUpWidth >= 100, "Keep the follow-up column readable");
    assert.ok(column.aligned);
    if (planned && submitted) await screenshot("manual-stage-" + phase, page.locator(".list-panel").first());
    await link.click();
    await list.waitFor();
    assert.equal(await page.locator('select[name="teacher"], select[name="manager"]').count(), 0);
    assert.equal(await page.locator('.service-overview [title="请联系教务主管或管理员改派"]').count(), 2);
    assert.ok(page.url().endsWith("/#student/" + studentId + "/service/" + applicationId + "/school/list"));
    assert.equal(await list.locator("header .school-stage").first().innerText(), "拟出愿 " + planned);
    assert.equal(await list.locator("header .school-stage").nth(1).innerText(), "出愿中 " + processing);
    assert.equal(await list.locator("header .school-stage").last().innerText(), "已出愿 " + submitted);
  };
  const switchStage = async (label) => {
    const snapshot = await read();
    await button(page, "转为" + label).click();
    await button(page, label === "出愿中" ? "转为进行中" : "转为出愿中").waitFor();
    assert.equal(await page.locator(".current-service-heading .stage-pill").innerText(), label);
    const next = await read();
    assert.deepEqual(next.plans, snapshot.plans);
    assert.deepEqual(next.applications, snapshot.applications);
    assert.equal(next.services[0].phase, label === "出愿中" ? "applying" : "progress");
  };
  const access = (await read()).planAccess;
  assert.equal(access.manager, false);
  assert.equal(access.teacher, teacherId);
  const creationPermissions = async (canAssign) => {
    await page.goto("/#students");
    await button(page, "新建档案").click();
    await dialog.locator('[name="orderMonth"]').waitFor();
    assert.equal(await dialog.locator('select[name="manager"]').count(), Number(canAssign));
    await button(dialog, "关闭").click();
    await page.goto("/#services");
    await button(page, "新建服务").click();
    await dialog.locator('[name="major"]').waitFor();
    for (const field of ["teacher", "manager", "addSchool"])
      assert.equal(await dialog.locator('[name="' + field + '"]').count(), Number(canAssign), field);
    await button(dialog, "已有档案").click();
    assert.equal(await dialog.locator('[name="manager"]').count(), 0);
    assert.equal(await dialog.locator('[name="teacher"]').count(), Number(canAssign));
    await button(dialog, "关闭").click();
  };
  await creationPermissions(false);
  await board("progress", 0, 0, 0);
  await switchStage("出愿中");
  await board("applying", 0, 0, 0);
  await switchStage("进行中");
  await add("甲大学");
  await dialog.locator('[name="guide"]').fill(guide);
  await dialog.locator('[name="deadline"]').fill("2027-02-14");
  await screenshot("simple-add", dialog);
  await save(dialog, "保存拟出愿");
  await list.getByLabel("甲大学出愿状态").waitFor();
  assert.equal((await read()).plans[0].school, first);
  await board("progress", 1, 0, 0);
  const status = list.getByLabel("甲大学出愿状态");
  const dateCell = list.locator('tr:has-text("甲大学") [data-label="出愿完成时间"]');
  assert.equal(await dateCell.innerText(), "—");
  await status.selectOption({ label: "出愿中" });
  await list.getByText("出愿中 1", { exact: true }).waitFor();
  await page.reload();
  await board("progress", 0, 1, 0);
  assert.equal(await status.inputValue(), "processing");
  assert.equal((await read()).applications.length, 0);
  assert.equal(await dateCell.innerText(), "—");
  assert.equal(await page.getByText(/截止提醒/).count(), 0);
  assert.equal((await read()).services[0].phase, "progress");
  assert.equal(await list.getByRole("link").getAttribute("href"), guide);
  await list.getByLabel("甲大学出愿状态").selectOption({ label: "已出愿" });
  const completed = await inline.locator('[name="submittedOn"]').inputValue();
  assert.match(await inline.locator('[name="submittedOn"]').inputValue(), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(await inline.locator("input:visible, select:visible").count(), 1);
  await screenshot("simple-confirm");
  await save(inline, "确认已出愿");
  assert.equal(await dateCell.innerText(), completed);
  assert.equal(await list.locator('td[data-label="出愿状态"]').innerText(), "已出愿");
  assert.deepEqual((await list.locator("thead th").allTextContents()).slice(4, 7), ["出愿状态", "出愿完成时间", "结果"]);
  await list.getByLabel("甲大学结果").selectOption({ label: "不合格" });
  await save(inline, "保存");
  assert.equal((await read()).applications[0].rejected, true);
  await list.getByLabel("甲大学结果").selectOption({ label: "等待结果" });
  await save(inline, "保存");
  assert.equal((await read()).applications[0].guide, guide);
  assert.equal((await read()).applications[0].rejected, false);
  await add("乙大学");
  await save(dialog, "保存拟出愿");
  await button(list, "编辑乙大学").click();
  await inline.locator('[name="guide"]').fill(guide + "#second");
  await save(inline, "保存");
  await list.getByLabel("打开乙大学募集要项").waitFor();
  await add("丙大学");
  await button(dialog, "出愿中").click();
  await save(dialog, "保存出愿中");
  await list.getByText("出愿中 1", { exact: true }).waitFor();
  await screenshot("simple-schools");
  await board("progress", 1, 1, 1);
  await screenshot("manual-stage-current", page.locator(".detail-summary"));
  await switchStage("出愿中");
  await page.reload();
  await button(page, "转为进行中").waitFor();
  await board("applying", 1, 1, 1);
  await button(list, "编辑乙大学").click();
  await inline.locator('[name="deadline"]').fill("2027-03-08");
  await save(inline, "保存");
  await button(list, "编辑甲大学").click();
  await inline.locator('[name="guide"]').fill(guide + "#updated");
  await save(inline, "保存");
  await switchStage("进行中");
  await board("progress", 1, 1, 1);
  assert.equal(await list.getByLabel("打开甲大学募集要项").getAttribute("href"), guide + "#updated");
  await list.getByText("2027-03-08", { exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 850 });
  await screenshot("manual-stage-mobile");
  assert.equal(await dateCell.innerText(), completed);
  await list.getByLabel("丙大学出愿状态").selectOption({ label: "拟出愿" });
  await list.getByText("拟出愿 2", { exact: true }).waitFor();
  await button(list.locator('tr:has-text("丙大学")'), "取消计划").click();
  await save(dialog, "取消计划");
  await switchStage("出愿中");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), 0);
  await button(list, "取消计划").click();
  await save(dialog, "取消计划");
  await list.getByText(/已取消和已撤回/).waitFor();
  await add("乙大学");
  await button(dialog, "已出愿").click();
  await save(dialog, "保存已出愿");
  await list.getByLabel("乙大学结果").waitFor();
  await list.getByLabel("甲大学结果").selectOption({ label: "合格" });
  await inline.locator('[name="received"]').waitFor();
  await save(inline, "保存");
  await button(page.getByRole("dialog", { name: "已合格 · 尾款提醒" }), "知道了").click();
  const state = await read();
  assert.equal(state.applications.filter((a) => a.admitted).length, 1);
  assert.equal(state.applications.length, 2);
  assert.equal(state.plans.filter((p) => p.state === "active").length, 0);
  assert.equal(state.services[0].phase, "applying");
  await switchStage("进行中");
  await board("progress", 0, 0, 2);
  assert.equal(await page.locator('select[name="teacher"]').count(), 0);
  await post(admin,"admin/users/"+member.id,{action:"academicSupervisor",enabled:true},{}, "PATCH");
  await page.goto("/#services");
  await page.reload();
  await page.locator('select[name="teacher"]').first().waitFor();
  await page.locator('select[name="manager"]').first().waitFor();
  await button(page, "打开导航").click();
  await button(page, "同步监控").click();
  await page.setViewportSize({ width: 1440, height: 950 });
  await page.getByRole("heading", {name:"异常监控 V2.0"}).waitFor();
  assert.equal(await button(page,"教授库扫描报告").count(),0);
  assert.equal(await button(page,"邮件准备看板").count(),0);
  assert.equal(await button(page,"管理后台").count(),0);
  await page.locator(".sm-heading").getByText("服务工作台").click();
  await page.locator(".phase-card.progress").waitFor();
  await page.locator(".school-count-link").click();
  await list.waitFor();
  await page.locator('.service-overview select[name="teacher"]').waitFor();
  const managerSelect = page.locator('.service-overview select[name="manager"]');
  await managerSelect.selectOption({ value: "" });
  await page.getByText("当前学管已保存", { exact: true }).waitFor();
  assert.equal((await read()).students.find(s => s.id === studentId).manager, "");
  await creationPermissions(true);
  assert.deepEqual(errors, []);
  console.log(
    "School UI passed: assigned teacher, manual stages, three school counts, completion date, edits, reload, mobile and admissions.",
  );
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
  await runtime?.close();
  await tmp.remove();
}
