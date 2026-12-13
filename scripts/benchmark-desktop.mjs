// Optional desktop benchmark. Only generated data and a loopback server are used.
import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { mkdtempDisposable } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { serve } from "@hono/node-server";
import { createRailwayApp } from "../railway/server.mjs";
import { emptyStudent, emptyService } from "../lib/profile/model.ts";

const { chromium } = await import(process.env.PROFILE_PLAYWRIGHT || "playwright");
const count = 360, loops = Number(process.env.PROFILE_BENCH_RUNS || 5);
const latency = { api: 90, js: 120 };
const tmp = await mkdtempDisposable(join(tmpdir(), "sprofile-desktop-"));
let runtime, browser;
const orders = [], calls = [];
const server = serve({ port: 0, hostname: "127.0.0.1", fetch: async request => {
  const url = new URL(request.url), api = url.pathname.startsWith("/api/");
  if (api) calls.push(url.pathname + url.search);
  if (api || url.pathname.endsWith(".js")) await delay(api ? latency.api : latency.js);
  // SQLite does not host the CRM. Inject only the list of synthetic orders and its menu flag.
  if (url.pathname === "/api/crm-orders") {
    if (!url.searchParams.has("page")) return Response.json(orders);
    const q=url.searchParams.get("q"), tab=url.searchParams.get("tab"), offset=(Number(url.searchParams.get("page"))-1)*24;
    const all=orders.filter(o=>(o.order_no+o.student_name+o.product).includes(q)), linked=all.filter(o=>o.service_ids.length);
    const rows=tab==="all"?all:tab==="linked"?linked:tab==="review"?[]:all.filter(o=>!o.service_ids.length);
    const counts={all:all.length,pending:all.length-linked.length,linked:linked.length,review:0};
    return Response.json(url.searchParams.get("known")==="v1"?{unchanged:true}:{version:"v1",counts,items:rows.slice(offset,offset+24),links:{}});
  }
  if (url.pathname === "/api/access") {
    const headers = new Headers(request.headers);
    headers.delete("accept-encoding");
    request = new Request(request, { headers });
  }
  const r = await runtime.app.fetch(request);
  if (url.pathname === "/api/access" && r.ok) {
    const v = await r.json();
    return Response.json({ ...v, canViewCrmOrders: !!v.user, canImportCrmOrders: !!v.user }, { headers: { "Cache-Control": "private, no-store" } });
  }
  return r;
} });
if (!server.listening) await once(server, "listening");
const origin = "http://127.0.0.1:" + server.address().port;
const key = randomUUID(), password = randomBytes(20).toString("hex");
async function post(path, data, headers = {}) {
  const r = await runtime.app.request(origin + "/api/" + path, { method: "POST", headers: { origin,
    "content-type": "application/json", "idempotency-key": randomUUID(), ...headers }, body: JSON.stringify(data) });
  assert(r.ok, path + " failed with " + r.status); return r;
}
function seed() {
  const db = new DatabaseSync(join(tmp.path, "profile.sqlite"));
  try {
    const cat = kind => db.prepare("SELECT id FROM catalogs WHERE kind=? ORDER BY id LIMIT 1").get(kind).id;
    const teacher = cat("teacher"), manager = cat("manager"), project = cat("project"), channel = cat("channel");
    const s = db.prepare("INSERT INTO students(id,identity,data,version,updated_at) VALUES(?,?,?,1,?)");
    const v = db.prepare("INSERT INTO services(id,student_id,data,version,updated_at) VALUES(?,?,?,1,?)");
    const e = db.prepare("INSERT INTO entries(id,student_id,data,version,updated_at) VALUES(?,?,?,1,?)");
    db.exec("BEGIN");
    for (let i=0;i<count;i++) {
      const n = String(i).padStart(3,"0"), id="student-"+n, svc="service-"+n, name="样本生"+n;
      const at="2026-07-01T10:00:00.000Z";
      s.run(id,name,JSON.stringify({ ...emptyStudent, name,manager,location:"日本",orderMonth:"2026-06" }),at);
      const phase = ["progress","paused","applying","completed"][i%4];
      const service = { ...emptyService, studentId:id, teacher,channel,projects:[project],major:"语言",original:["2027-04"],targets:["2027-04"],
        phase,status:"当期申请",collection:"收集中",production:"制作中",risk:"暂无风险",publication:"未发布",progress:"研究计划",rewards:{},closures:[],pauses:[] };
      v.run(svc,id,JSON.stringify(service),at);
      if (i%6===0) v.run("lesson-"+n,id,JSON.stringify({ ...service,phase:"progress",serviceType:"teaching",
        teaching:{ totalMinutes:1200,openingMinutes:30,lessons:[{id:"l",date:"2026-07-01",minutes:60,teacher:"测试教务",body:"授课小结",voided:false}] } }),at);
      for (let j=0;j<4;j++) e.run(svc+"-"+j,id,JSON.stringify({ studentId:id,serviceId:svc,kind:"progress",
        date:"2026-07-0"+(j+1),precision:"date",rawDate:"",body:"合成跟进 "+n+" "+j,recorded:at,voided:false,source:"" }),at);
      orders.push({ order_no:"DEMO"+n,student_name:name,product:"演示项目",category:"申请",channel:"演示",signed_day:"2026-06-01",service_ids:i%3 ? [svc] : [] });
    }
    db.exec("COMMIT");
  } finally { db.close(); }
}
const reports = [];
try {
  runtime = await createRailwayApp({ directory:tmp.path,origin,secret:randomBytes(40).toString("hex"),ownerDigest:createHash("sha256").update(key).digest("hex") });
  const setup = {"x-s-profile-setup":key};
  const {ticket} = await (await post("setup/ticket",{},setup)).json();
  await post("setup/complete",{ticket,username:"bench.admin",name:"演示管理员",password},setup);
  const cookie = (await post("auth/sign-in/username",{username:"bench.admin",password})).headers.getSetCookie();
  seed();
  browser = await chromium.launch({ ...(process.env.PROFILE_BROWSER && {executablePath:process.env.PROFILE_BROWSER}),headless:true });
  for (let i=0;i<loops;i++) {
    const ctx=await browser.newContext({viewport:{width:1440,height:950}});
    await ctx.addCookies(cookie.map(line => {const pair=line.split(";")[0], eq=pair.indexOf("=");
      return {name:pair.slice(0,eq),value:pair.slice(eq+1),url:origin};}));
    const page=await ctx.newPage(), errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    const cdp=await ctx.newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate",{rate:2});
    const start=calls.length;
    await page.addInitScript(() => {
      const selectors={ ready:".services-table tbody .row-name",feedback:"#root [role=status], #root .empty h3, #root .shell",
        search:".global-student-results:not([hidden]) li",crm:".panel tbody tr td:nth-child(2)" };
      window.__timings={};
      const record=()=>{for(const [k,s] of Object.entries(selectors))if(!(k in window.__timings)&&document.querySelector(s))window.__timings[k]=performance.now();};
      new MutationObserver(record).observe(document,{subtree:true,childList:true,attributes:true});
    });
    await page.goto(origin,{waitUntil:"domcontentloaded"});
    const row=page.locator(".services-table .row-name").first();
    try { await row.waitFor({timeout:8000}); } catch(e) { throw new Error("Workspace did not open: "+(await page.locator("body").innerText()).slice(0,400)+"; "+errors.join(",")+"; "+JSON.stringify(calls.slice(start)),{cause:e}); }
    await page.waitForFunction(()=>!document.querySelector('tbody[aria-busy="true"]'));
    await delay(130);
    const t=await page.evaluate(()=>({...window.__timings,accessStart:performance.getEntriesByType("resource")
      .find(r=>r.name.includes("/api/access?workspace=1"))?.startTime})),startup=calls.slice(start);
    const focusStart=calls.length;await page.evaluate(()=>window.dispatchEvent(new Event("focus")));await delay(350);
    const focus=calls.slice(focusStart);
    const action=async(fn,check)=>{const a=performance.now();await fn();await check();return Math.round(performance.now()-a);};
    const search=page.getByRole("combobox",{name:"全局搜索学生"});
    const broad=await action(()=>search.fill("样本"),()=>page.locator(".global-student-results li").first().waitFor());
    const rendered=await page.locator(".global-student-results li").count();
    await search.fill("样本生359");await page.getByRole("option",{name:/样本生359/}).first().waitFor();await search.press("Escape");await search.fill("");
    const phase=await action(()=>page.locator(".phase-card.paused").click(),()=>page.locator('.services-table[data-phase=paused] tbody .row-name').first().waitFor());
    await page.getByRole("navigation",{name:"主导航"}).getByRole("button",{name:/学生档案/}).click();
    const archive=page.getByRole("button",{name:"样本生004",exact:true});await archive.waitFor();
    const first=await archive.textContent();const detail=await action(()=>archive.click(),()=>page.getByRole("heading",{name:first,exact:true}).waitFor());
    await page.getByRole("button",{name:"新增跟进",exact:true}).click();
    const dialog=page.getByRole("dialog");await dialog.locator("textarea").fill("基准保存 "+i);
    const saved=await action(()=>dialog.getByRole("button",{name:"保存记录",exact:true}).click(),()=>page.locator(".timeline article p").filter({hasText:new RegExp("^基准保存 "+i+"$")}).first().waitFor());
    const nav=page.getByRole("navigation",{name:"主导航"});
    for(const [label,title] of [["数据统计","数据统计"],["奖励结算","奖励结算"],["业务名册","业务名册"]]) {
      await nav.getByRole("button",{name:new RegExp(label)}).click();await page.getByRole("heading",{name:title,exact:true}).first().waitFor();
    }
    await nav.getByRole("button",{name:/服务工作台/}).click();await page.getByRole("button",{name:"授课服务",exact:true}).click();await page.getByRole("heading",{name:"授课服务",exact:true}).waitFor();
    const crm=await action(()=>page.getByRole("button",{name:"CRM 签约订单",exact:true}).click(),()=>page.locator("tbody tr").filter({hasText:"DEMO000"}).first().waitFor());
    if (process.env.PROFILE_BENCH_VERIFY === "1" && i === loops-1) {
      assert.deepEqual(startup,["/api/access?workspace=1"]);
      assert.equal(focus.length,1);assert.match(focus[0],/^\/api\/access\?since=\d+$/);
      assert.equal(rendered,24);
      const crmRows=page.locator(".data-table tbody tr");assert.equal(await crmRows.count(),24);
      await page.getByRole("button",{name:"下一页"}).click();await crmRows.filter({hasText:"DEMO024"}).first().waitFor();
      await page.getByLabel("搜索订单").fill("DEMO359");await crmRows.filter({hasText:"DEMO359"}).waitFor();assert.equal(await crmRows.count(),1);
      await page.getByRole("button",{name:"申请服务",exact:true}).click();
      await search.fill("样本");await page.getByRole("button",{name:/显示更多/}).click();assert((await page.locator(".global-student-results li").count())>24);
      await search.fill("样本生");for(let n=0;n<27;n++)await search.press("ArrowDown");
      const target=await page.locator('[role=option][aria-selected=true] strong').textContent();
      await search.press("Enter");await page.getByRole("heading",{name:target,exact:true}).waitFor();
      assert.equal(await page.evaluate(()=>history.state.profileList),"services");
      await page.goBack();await page.locator(".phase-grid").waitFor();
      await page.goForward();await page.getByRole("heading",{name:target,exact:true}).waitFor();
      await nav.getByRole("button",{name:/账号管理/}).click();await page.getByRole("heading",{name:"账号管理",exact:true}).waitFor();
      await page.evaluate(()=>{location.hash="admin/imports";});await page.getByRole("heading",{name:"导入核对",exact:true}).first().waitFor();
      await nav.getByRole("button",{name:/服务工作台/}).click();
      const fresh=page.waitForResponse(r=>new URL(r.url()).pathname==="/api/tail-payments"&&r.status()===200);
      await page.locator(".phase-card.completed").click();await fresh;
      // Exercise the two independent roles in the portal UI without a production session.
      const portal = await ctx.newPage(); let platformAdmin = false; const trace=[];
      portal.on("pageerror",e=>trace.push("error "+e.message));
      await portal.route(origin+"/s-profile/**",async route=>{
        const u=new URL(route.request().url());u.pathname=u.pathname.slice("/s-profile".length);
        const r=await route.fetch({url:u.href});
        if(u.pathname==="/api/access"){
          const v=await r.json();
          trace.push(u.search+" platform="+platformAdmin+" actor="+!!v.user);
          return route.fulfill({json:{...v, user:{...v.user,role:platformAdmin?"user":"admin"},canManageAccounts:platformAdmin}});
        }
        return route.fulfill({response:r});
      });
      await portal.route(origin+"/admin",r=>r.fulfill({contentType:"text/html; charset=utf-8",body:"<h1>平台账号管理</h1>"}));
      await portal.goto(origin+"/s-profile/#accounts");
      await portal.getByRole("heading",{name:"账号管理仅向 TYAI 平台管理员开放"}).waitFor();
      assert.equal(await portal.getByRole("navigation",{name:"主导航"}).getByRole("button",{name:/账号管理/}).count(),0);
      platformAdmin=true;await portal.bringToFront();await portal.evaluate(()=>window.dispatchEvent(new Event("focus")));
      try { await portal.getByRole("heading",{name:"平台账号管理"}).waitFor({timeout:6000}); }
      catch(e){throw new Error("Account navigation: "+portal.url()+" "+trace.join(",")+" "+(await portal.locator("body").innerText()).slice(0,330),{cause:e});}
      await portal.close();
    }
    assert.deepEqual(errors,[]);
    reports.push({feedback:Math.round(t.feedback),accessStart:Math.round(t.accessStart),ready:Math.round(t.ready),search:broad,rendered,phase,detail,saved,crm,
      startup:startup.map(s=>s.replace(/since=\d+/,"since=N")),focus:focus.map(s=>s.replace(/since=\d+/,"since=N"))});
    await ctx.close();
  }
  const med = k => reports.map(r=>r[k]).sort((a,b)=>a-b)[Math.floor(reports.length/2)];
  console.log(JSON.stringify({students:count,services:count+count/6,entries:count*4,orders:count,database:"local SQLite",latency,loops,
    median:Object.fromEntries(["feedback","accessStart","ready","search","rendered","phase","detail","saved","crm"].map(k=>[k,med(k)])),
    startup:reports[0].startup,focus:reports[0].focus,runs:reports},null,2));
} finally {
  await browser?.close();const closed=new Promise(done=>server.close(done));server.closeAllConnections();await closed;
  await runtime?.close();await tmp.remove();
}
