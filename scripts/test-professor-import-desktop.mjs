// Exercise the actual desktop and HTTP API using a disposable loopback database.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { digest } from "../railway/professor-ai.mjs";
import ExcelJS from "exceljs";
import { createRailwayApp } from "../railway/server.mjs";

const { chromium } = await import(process.env.PROFILE_PLAYWRIGHT || "playwright");
const tmp = await mkdtempDisposable(join(tmpdir(), "sprofile-import-ui-"));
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
  const teacherName = "试用教务";
  const { id: teacherId } = await post(admin, "catalogs/teacher", { name: teacherName });
  const name = "导入测试学生";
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
  const db = new DatabaseSync(join(tmp.path,"profile.sqlite"));
  db.prepare("INSERT INTO professor_runs(id,started,data) VALUES('catalog:live',0,?)").run(
    JSON.stringify({scope:digest(["application-school-v1"])}));
  const homepage="https://www.example.ac.jp/people/yamada";
  if(!process.argv[2]){
    const manual={school:"大学",faculty:"工学研究科",name:"山田 太郎（やまだ たろう）",email:"primary@example.org",reference:homepage};
    db.prepare("INSERT INTO professor_people(id,data) VALUES(?,?)").run("known",
      JSON.stringify({id:"known",manual,academicReview:{url:homepage,values:{}}}));
  }
  db.close();
  const book = new ExcelJS.Workbook(), sheet = book.addWorksheet("工作表1");
  sheet.addRow(["学校","所属研究科","教授姓名","教授联系邮件","教授介绍链接"]);
  sheet.addRow(["大学","工学研究科","Taro Yamada","yamada@example.org",homepage]);
  sheet.addRow(["大学","工学研究科","田中 亮","未公开","https://example.org/lab2"]);
  // Optional local fixture: pass a workbook, expected row count and expected valid count.
  const sample = process.argv[2] ? readFileSync(process.argv[2]) : await book.xlsx.writeBuffer();
  const count = Number(process.argv[3] ?? 2), valid = Number(process.argv[4] ?? 1);
  const page = await admin.newPage();
  page.setDefaultTimeout(8000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto("/#student/"+studentId+"/service/"+applicationId);
  await page.getByRole("button",{name:/待发教授/}).first().click();
  await page.getByRole("button",{name:"批量导入"}).click();
  const panel=page.locator(".pf-queue");
  const upload=panel.locator('input[type="file"]');
  const file={name:"名单.xlsx",mimeType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",buffer:sample};
  for(const mode of ["picker","repeat","drop"]){
    if(mode!=="picker") await panel.getByRole("button",{name:"重新选文件"}).click();
    if(mode==="drop"){
      const files=await page.evaluateHandle(({bytes,mimeType,name})=>{
        const dt=new DataTransfer();
        dt.items.add(new File([new Uint8Array(bytes)],name,{type:mimeType}));
        return dt;
      },{bytes:Array.from(sample),mimeType:file.mimeType,name:file.name});
      await panel.locator(".pf-file-drop").dispatchEvent("drop",{dataTransfer:files});
      await files.dispose();
    }else await upload.setInputFiles(file);
    await panel.locator('[role="alert"],[role="status"]').first().waitFor();
    const alert=await panel.locator('[role="alert"]').allTextContents();
    assert.deepEqual(alert,[]);
    const summary=await panel.locator('[role="status"]').innerText();
    assert(summary.includes(file.name));
    assert(summary.includes("识别 "+count+" 条，可导入 "+valid+" 位"));
    assert(summary.includes("当前尚未写入"));
    if(!process.argv[2]){
      assert(summary.includes("已自动匹配 1 位"));
      await panel.getByText(/查看可导入的教授/).click();
      await panel.getByText(/同校姓名与个人主页一致/).waitFor();
      await panel.getByText(/primary@example.org/).first().waitFor();
    }
    console.log(mode,"preview ok");
  }
  await panel.getByRole("button",{name:/确认加入/}).click();
  await panel.getByText("加入 "+valid+" 位，").waitFor();
  if(!process.argv[2])await panel.getByText(/复用 1 位/).waitFor();
  assert.deepEqual(errors,[]);
  console.log("isolated confirmation ok");
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
  await runtime?.close();
  await tmp.remove();
}
