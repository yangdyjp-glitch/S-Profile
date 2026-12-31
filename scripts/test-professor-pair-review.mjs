// Exercise the actual desktop and HTTP API using a disposable loopback database.
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serve } from "@hono/node-server";
import { openStorage } from "../railway/storage.mjs";
import {preparePairs,pairRequest} from "../railway/professor-pair-review.mjs";
import { createRailwayApp } from "../railway/server.mjs";

const { chromium } = await import(process.env.PROFILE_PLAYWRIGHT || "playwright");
const tmp = await mkdtempDisposable(join(tmpdir(), "sprofile-review-ui-"));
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

  const storage=await openStorage(tmp.path);
  const db=storage.DB;
  const kinds=["possibleGlyph","reordered","one","short","prefix"].flatMap((k,i)=>Array([2,1,16,8,10][i]).fill(k));
  const matches=kinds.map((kind,i)=>({kind,together:false,rows:["山田 一郎","山田 一朗"].map((name,j)=>({
    profile:{id:i+"-"+j,name,school:"東京大学",email:"demo"+i+"@example.ac.jp",faculty:"工学研究科",title:j?"准教授":"副教授",keywords:"システム工学",sourceCount:1,lab:"javascript:bad"},
    sources:[{name,student:"private",note:"private"}]
  }))}));
  const state={people:new Map(matches.flatMap(m=>m.rows.map(r=>[r.profile.id,{id:r.profile.id}]))),seq:1};
  await preparePairs(db,state,matches,()=>{});
  await assert.rejects(pairRequest(db,{id:"t",role:"teacher"},{},true),e=>e.publicStatus===403);
  const actor={id:"admin2",role:"admin"};
  const data=await pairRequest(db,actor,{},true);
  assert.equal(data.pairs.length,37);
  assert(!/private|javascript:bad/.test(JSON.stringify(data)));
  const pick={key:data.pairs[0].key,version:data.version,choice:"same"};
  await pairRequest(db,actor,pick,false);
  await assert.rejects(pairRequest(db,actor,{...pick,choice:"different"},false),e=>e.publicStatus===409);
  storage.close();
  const page=await admin.newPage();
  page.setDefaultTimeout(8000);
  const errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  const button=name=>page.getByRole("button",{name,exact:true});
  const group=i=>page.locator(".pr-head strong").filter({hasText:"第 "+i+" 组"});
  await page.goto("/#professors/review37");
  try{
    await group(1).waitFor();
    assert.equal(await page.locator(".pr-grid mark").count(),2);
    await button("同一人").click();
    await group(2).waitFor();
    await page.reload();
    await group(2).waitFor();
    await button("上一组").click();
    await button("撤回本组选择").click();
    await button("撤回本组选择").waitFor({state:"hidden"});
    await button("不同人").click();
    await group(2).waitFor();
    await button("暂不确定").click();
    await group(3).waitFor();
    await page.setViewportSize({width:390,height:844});
    assert(await page.locator(".pair-review").evaluate(e=>e.scrollWidth<=e.clientWidth+1));
    await page.setViewportSize({width:1440,height:950});
    for(let i=3;i<=37;i++){await group(i).waitFor();await button("不同人").click()}
    await page.getByText("已核对全部 37 组").waitFor();
    await page.reload();
    await page.getByText("已核对全部 37 组").waitFor();
    await button("查看暂不确定的组").click();
    await group(2).waitFor();
    assert.deepEqual(errors,[]);
    console.log("37 pairs: protected access, per-user progress, stale write, mobile, undo, resume, summary OK");
  }catch(e){console.error(errors,(await page.locator("body").innerText()).slice(-540));throw e}
} finally {
  await browser?.close();
  await new Promise((done) => server.close(done));
  await runtime?.close();
  await tmp.remove();
}
