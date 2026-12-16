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
const tmp = await mkdtempDisposable(join(tmpdir(), "sprofile-recycle-ui-"));
let runtime, browser;
const server = serve({ port: 0, hostname: "127.0.0.1", fetch: req => runtime.app.fetch(req) });
if (!server.listening) await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port, key = randomUUID(), password = randomBytes(20).toString("hex");
try {
  runtime = await createRailwayApp({ directory: tmp.path, origin, secret: randomBytes(40).toString("hex"),
    ownerDigest: createHash("sha256").update(key).digest("hex") });
  browser = await chromium.launch({ ...(process.env.PROFILE_BROWSER && { executablePath: process.env.PROFILE_BROWSER }), headless: true });
  const ctx = () => browser.newContext({ baseURL: origin, viewport: { width: 1440, height: 950 } });
  const admin = await ctx(), supervisor = await ctx(), ordinary = await ctx();
  async function post(c, path, data, headers = {}) {
    const r = await c.request.post("/api/" + path, { data, headers: { origin, "idempotency-key": randomUUID(), ...headers } });
    assert(r.ok(), path + " " + r.status() + " " + (r.ok() ? "" : await r.text()));
    return r.json();
  }
  const setup = { "x-s-profile-setup": key }, { ticket } = await post(admin, "setup/ticket", {}, setup);
  await post(admin, "setup/complete", { ticket, username: "qa.admin", name: "测试管理员", password }, setup);
  await post(admin, "auth/sign-in/username", { username: "qa.admin", password });
  for (const [c, username, granted] of [[supervisor, "qa.supervisor", true], [ordinary, "qa.ordinary", false]]) {
    await post(admin, "admin/users", { username, name: username, password, role: "user", isAcademicSupervisor: granted });
    await post(c, "auth/sign-in/username", { username, password });
  }
  const name = "回收验收学生";
  const { catalogs } = await (await admin.request.get("/api/workspace")).json();
  const cat = kind => catalogs.find(c => c.kind === kind).id;
  const { id: studentId } = await post(admin, "students", { name, orderMonth: "2026-11", location: "日本", manager: cat("manager") });
  await post(admin, "students/" + studentId + "/entries", { kind: "progress", body: "尚未归入服务的历史跟进" });
  const { id: applicationId } = await post(admin, "students/" + studentId + "/services", {
    service: { teacher: cat("teacher"), channel: cat("channel"), projects: [cat("project")], major: "法学",
      original: ["2027-04"], status: "当期申请", collection: "收集中", production: "制作中", progress: "研究计划", risk: "暂无风险", publication: "未发布" },
    phase: "completed", closure: { kind: "closed_other" },
  });
  const errs = [];
  async function pageAt(c, route) {
    const p = await c.newPage();
    p.on("pageerror", e => errs.push(e.message));
    p.setDefaultTimeout(8000);
    await p.goto("/#" + route);
    return p;
  }
  const btn = (p, name) => p.getByRole("button", { name, exact: true });
  const detail = "student/" + studentId, member = await pageAt(ordinary, detail);
  await member.getByRole("heading", { name, exact: true }).waitFor();
  assert.equal(await btn(member, "删除整份学生档案").count(), 0);
  assert.equal(await btn(member, "删除此申请服务").count(), 0);
  assert.equal(await btn(member, "办理绩效").count(), 0);
  await member.goto("/#students");
  await btn(member, name).waitFor(); assert.equal(await btn(member, "回收站").count(), 0);
  const chief = await pageAt(supervisor, "rewards");
  await btn(chief, "办理绩效").click();
  await btn(chief.getByRole("dialog"), "确认计入").click();
  await btn(chief, "更正绩效").waitFor();
  const owner = await pageAt(admin, "rewards");
  await btn(owner, "更正绩效").click();
  const form = owner.getByRole("dialog");
  await form.locator("input[name=teacherMonth]").fill("2025-06");
  await form.locator("textarea[name=reason]").fill("测试更正工资月");
  await btn(form, "保存更正").click();
  await owner.getByText("2025-06 工资", { exact: true }).waitFor();
  await btn(chief, name).click();
  await btn(chief, "删除整份学生档案").click();
  const deletion = chief.getByRole("dialog");
  assert(!(await btn(deletion, "确认移入回收站").isEnabled()));
  await deletion.getByLabel("输入学生全名以确认").fill(name);
  await btn(deletion, "确认移入回收站").click();
  await chief.getByRole("heading", { name:"学生档案", exact:true }).waitFor();
  assert.equal(await btn(chief, name).count(), 0);
  await owner.reload(); await owner.getByText("暂无需要办理的绩效", { exact: true }).waitFor();
  await owner.goto("/#students");
  await btn(owner, "回收站").click();
  await btn(form, "恢复" + name).click();
  await btn(form, "确认恢复").click();
  await btn(owner, name).waitFor();
  await owner.goto("/#rewards");
  await owner.getByText("2025-06 工资", { exact: true }).waitFor();

  await owner.goto("/#" + detail + "/service/" + applicationId);
  const card = owner.getByRole("region", { name: "当前服务", exact: true });
  await btn(card, "更正绩效").waitFor();
  await btn(card, "刷新尾款").waitFor();
  await owner.evaluate(() => document.fonts.ready);
  for (const width of [1280, 1440]) {
    await owner.setViewportSize({ width, height: 950 });
    const layout = await card.evaluate(section => {
      const bounds = section.getBoundingClientRect();
      const divider = section.querySelector(".current-service-heading").getBoundingClientRect().right;
      const controls = [...section.querySelectorAll("button")].map(button => button.getBoundingClientRect());
      const fields = [...section.querySelectorAll("dt")].filter(label => label.textContent !== "尾款");
      return {
        fields: fields.map(label => label.textContent).sort(),
        lines: new Set(fields.map(label => Math.round(label.getBoundingClientRect().top))).size,
        clear: controls.every(box => box.left > divider && box.right < bounds.right && box.bottom < bounds.bottom),
      };
    });
    assert.deepEqual(layout.fields, ["合同项目", "甲方渠道", "教务老师", "原合同入学目标", "当前入学目标", "绩效"].sort());
    assert.equal(layout.lines, 1, "Service fields should share one desktop row");
    assert(layout.clear, "Service buttons must clear the title divider and the card border");
  }
  await btn(owner, "删除此申请服务").click();
  await form.getByText("这份服务有 0 条学校申请、0 条跟进。", { exact: false }).waitFor();
  await btn(form, "确认移入回收站").click();
  await owner.getByText("暂无服务", { exact: true }).waitFor();
  await owner.getByRole("heading", { name, exact: true }).waitFor();
  await owner.getByText("尚未归入服务的历史跟进", { exact: true }).waitFor();
  await btn(owner, "删除整份学生档案").waitFor();
  await owner.goto("/#students");
  await btn(owner, "回收站").click();
  const applicationRow = form.getByRole("row").filter({ hasText: "申请服务" }).filter({ hasText: name });
  await applicationRow.getByRole("button").click();
  await btn(form, "确认恢复").click();
  await form.waitFor({ state: "hidden" });
  await owner.goto("/#rewards");
  await owner.getByText("2025-06 工资", { exact: true }).waitFor();

  const course = totalMinutes => post(admin, "students/" + studentId + "/services", { service: { serviceType: "teaching", totalMinutes } });
  const retained = await course(7500), duplicate = await course(4800);
  await post(admin, "services/" + retained.id + "/lessons", { date: "2026-11-10", minutes: 60, body: "保留的授课总结", expectedVersion: 1 });
  const coursePath = "/#" + detail + "/service/";
  await member.goto(coursePath + duplicate.id);
  await member.reload();
  await member.getByText("80 课时", { exact: true }).first().waitFor();
  assert.equal(await btn(member, "删除此授课服务").count(), 0);
  await owner.goto(coursePath + duplicate.id);
  await owner.reload();
  await btn(owner, "删除此授课服务").click();
  await form.getByText("总计 80 课时，已授 0 课时，0 条授课总结。").waitFor();
  await btn(form, "确认移入回收站").click();
  await owner.waitForURL("**/#" + detail);
  await owner.goto(coursePath + retained.id);
  await owner.getByText("保留的授课总结", { exact: true }).waitFor();
  await owner.goto("/#students");
  await btn(owner, "回收站").click();
  await btn(form, "恢复" + name + "的80 课时授课服务").click();
  await btn(form, "确认恢复").click();
  await form.waitFor({ state: "hidden" });
  await owner.goto(coursePath + duplicate.id);
  await owner.getByText("80 课时", { exact: true }).first().waitFor();
  await btn(owner, "登记课次").click();
  await form.getByLabel("本次课时", { exact: false }).fill("1.5");
  await form.getByLabel("授课总结", { exact: false }).fill("课时反馈验收");
  await btn(form, "保存授课总结").click();
  await owner.getByText("78.5 课时", { exact: true }).waitFor();
  const log = owner.locator("article").filter({ hasText: "课时反馈验收" });
  await btn(log, "编辑").click();
  assert.equal(await form.getByLabel("本次课时", { exact: false }).inputValue(), "1.5");
  await form.getByLabel("本次课时", { exact: false }).fill("0.33");
  await form.getByText("按 0.5 课时计入。").waitFor();
  await btn(form, "保存授课总结").click();
  await owner.getByText("79.5 课时", { exact: true }).waitFor();
  await btn(log, "作废").click();
  await form.getByText(/已授课时将扣除 0\.5 课时/).waitFor();
  await btn(form, "确认作废").click();
  await owner.getByText("0 课时", { exact: true }).waitFor();
  assert.deepEqual(errs, []);
  console.log("Desktop passed: permissions, whole-student and single-service recycling, unassigned follow-ups and payroll restoration.");
} finally {
  await browser?.close(); await new Promise(done => server.close(done));
  await runtime?.close(); await tmp.remove();
}
