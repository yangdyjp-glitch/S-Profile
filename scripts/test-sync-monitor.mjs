import assert from "node:assert/strict";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { syncMonitor } from "../railway/sync-monitor.mjs";
import { reviewAdmins, samples } from "../railway/monitor-acceptance.mjs";
import { bookId } from "../railway/sync-checks.mjs";
import { checkpoint } from "../railway/sync-preflight.mjs";
import { mailStore } from "../railway/mail-store.mjs";
import { createMail } from "../railway/mail.mjs";
import { openStorage } from "../railway/storage.mjs";
import { professorSync } from "../railway/professor-sync.mjs";
import { synchronizer } from "../railway/mail-sync.mjs";

const temp = await mkdtempDisposable(join(tmpdir(), "sync-watch-"));
const store = mailStore(":memory:", Buffer.alloc(32));
const env = { SYNC_MONITOR_ENABLED: "1", SYNC_MONITOR_NOTIFY: "0" };
const tasks = professorSync(store, async () => null, {}, { manual: true });
const path = join(temp.path, "monitor.sqlite");
const minute = 60000,
  actor = "admin",
  root = "approved-drive",
  file = "drive-001",
  book = bookId(file);
let now = Date.now(),
  attempts = 0,
  issues = [];
const { run, one } = store;
const people = [
  { student: "s1", service: "sv", phase: "progress" },
  { student: "s2", service: "sv2", phase: "progress" },
];
const load = async () => ({
  store,
  people,
  approved: true,
  hourly: true,
  configured: true,
  roots: [root],
  inspect: () => issues,
  review:reviewAdmins([{username:actor,role:"admin"}], actor),
  board:{writeDefault:false,rows:people.map(p=>({...p,enabled:false,mail:p.student==="s1"?"已启用":"未绑定",direct:{review:0,n:1,synced:1}}))},
  flags: { ai: true, drive: true, email: false,direct:true,excel:false },
});
const make = () => syncMonitor(path, env, () => now, { info() {} });
let m = make();
const start = async () =>
  m.start({
    load,
    retry: async (c) => {
      assert.equal(c.box, 1);
      attempts++;
      return true;
    },
  });
const get = () => m.report(actor,false,true);
const check = (k) => get().checks.find((c) => c.key === k);
const open = (code) => get().events.filter((e) => !e.closed && (!code || e.code === code));
const tick = async (dt = 1) => {
  now += dt;
  await m.tick();
  assert.equal(get().state, "on");
};
const ok = () => {
  run("UPDATE boxes SET last=?,failedAt=NULL,issue=NULL WHERE id=1", now);
  for (const d of ["in", "out"]) m.record(d + ":1", { success: now, end: now, ok: true, remaining: 0 });
  m.record("direct:check",{at:now,missing:0});
  for (const job of ["mail", "extract", "directory"]) m.pulse(job, "success");
};
const note = "核对授权";
const show = (id, code) => {
  const e = get().events.find((e) => e.code === code);
  console.log(
    id,
    "OK",
    JSON.stringify({
      at: now,
      object: e?.object,
      first: e?.first,
      alerts: get().notices?.length,
      retries: e?.retries || 0,
      recovered: e?.closed,
    }),
  );
};
const base = { student: "s1", service: "sv", id: 1, enabled: true, ready: true, fp: "fp" };
try {
  run(
    "INSERT INTO boxes(id,student,created,enabled,address,token) VALUES (1,'s1',?,1,'student@example.invalid',?),(2,'s2',?,0,'disabled@example.invalid',NULL)",
    now,
    store.seal("token:student@example.invalid", "dummy"),
    now,
  );
  run("INSERT INTO professor_targets(service,student,file) VALUES('sv','s1',?),('sv2','s2','drive-002')", file);
  run("INSERT INTO professor_confirmations VALUES('sv','s1',?,0,?),('sv2','s2','drive-002',0,?)", file, now, now);
  run(
    "INSERT INTO contacts(id,student,service,address,name,school) VALUES(1,'s1','sv','faculty@example.invalid','テスト','大学')",
  );
  let failure = "";
  const imap = () => ({
    async connect() {
      if (failure === "auth") throw Object.assign(Error("secret"), { authenticationFailed: true });
    },
    close() {},
    async list() {
      return [{ path: "Sent", specialUse: "\\Sent" }];
    },
    async mailboxOpen(name) {
      if (name === "Sent" && failure === "sent") throw Error("private");
      return { uidValidity: 1, exists: 0 };
    },
  });
  const sync = synchronizer(store, temp.path, async () => ["sv"], imap, m);
  while (sync.busy(1)) await new Promise((r) => setImmediate(r));
  await start();
  await tick();
  assert.equal(check("mail:1").state, "ok");
  assert.equal(check("mail:2").state, "off");
  assert.equal(open().length, 0);
  show("M01");
  failure = "auth";
  await sync.sync(1);
  await tick();
  await tick();
  assert.equal(open("auth").length, 1);
  assert.equal(open("auth")[0].level, "block");
  assert.equal(open("auth")[0].retry, undefined);
  m.record("out:1", { remaining: 3 });
  run("UPDATE boxes SET issue='正在补拉历史邮件' WHERE id=1");
  await tick();
  assert.equal(open("auth").length, 1);
  now += minute;
  ok();
  await tick();
  assert.equal(open("auth").length, 0);
  show("M02", "auth");
  run(
    "INSERT INTO messages(id,box,dir,kind,notice,partial,subject) VALUES (1,1,'in','review',1,1,'private'),(2,1,'out','review',0,0,'[TEST] example'),(3,1,'out','office',0,0,'ordinary')",
  );
  issues = [{...base,since:now,state:"queued"}];
  await tick();
  now += 16 * minute;
  m.record("in:1", { remaining: 44, uid: 60, progress: now });
  m.pulse("mail", "progress");
  await tick();
  assert.equal(check("mail:1").headers, 1);
  assert(check("mail:1").backfill);
  assert.equal(check("mail:1").state, "wait");
  assert.equal(check("ai:1").state, "delay");
  assert(!check("message:2") && !check("message:3"));
  assert.equal(one("SELECT notice FROM messages WHERE id=1").notice, 1);
  show("M03", "recognition");
  issues = [];
  ok();
  failure = "sent";
  await sync.sync(1);
  await tick();
  assert.equal(check("mail:1").code, "sent");
  assert.equal(check("mail:1").outgoing.remaining, null);
  assert(check("mail:1").outgoing.success);
  assert(check("mail:1").incoming.ok);
  show("M04", "sent");
  sync.close();
  ok();
  run("UPDATE professor_targets SET issue='Excel 缺少编辑权限'");
  m.pulse("directory", "failed", "Google Drive 根目录不可用");
  await tick();
  assert.equal(open("shared").length, 1);
  assert.equal(open("shared")[0].detail.impact.length, 2);
  assert(open("access").every((e) => e.detail.parent === "drive:shared"));
  now += minute;
  ok();
  run("UPDATE professor_targets SET issue=NULL WHERE service='sv'");
  m.record("file:sv", { at: now, book });
  await tick();
  assert.equal(open("access").length, 0);
  assert.equal(open("shared").length, 0);
  show("M05", "shared");
  issues = [{...base,state:"write",extracted:now,since:now,issue:"database"}];
  await tick();
  await tick();
  assert.equal(open("database").length,1);
  assert.equal(check("direct:1").state,"block");
  assert(!check("excel:1")&&!check("source:1"));
  issues[0]={...base,state:"done",extracted:now,done:now+1};
  await tick();
  assert.equal(open("database").length,0);
  show("M06","database");
  m.record("direct:check",{at:now,missing:1});
  await tick();
  assert.equal(check("direct:check").code,"mismatch");
  m.record("direct:check",{at:now+1,missing:0});
  await tick();
  assert.equal(open("mismatch").length,0);
  show("M07","mismatch");
  now += 131 * minute;
  m.pulse("directory", "start");
  await tick();
  assert.equal(check("job:mail").state, "block");
  assert.equal(check("job:directory").state, "wait");
  await tick(6 * minute);
  assert.equal(check("job:directory").state, "block");
  show("M08", "stopped");
  const storage = await openStorage(temp.path);
  const api = createMail(temp.path, "x".repeat(48), storage.DB, imap, { env: { ...env } });
  try {
    for (const user of [{ role: "user" }, { role: "user", isAcademicSupervisor: false }])
      for (const method of ["GET", "POST"]) {
        const reply = await api.handle(
          new Request("https://example.invalid/api/mail/monitor", { method }),
          { ...user, id: "t" },
          async () => ({ action: "retry", id: 1, note }),
        );
        assert.equal(reply.status, 403);
      }
    await new Promise((r) => setTimeout(r, 50));
    const lead = {role: "user", isAcademicSupervisor: true, id: "lead"};
    for (const path of ["monitor","monitor?brief=1","drive","readiness","archive","directory?action=report"]) {
      const res = await api.handle(new Request("https://example.invalid/api/mail/" + path), lead);
      assert.equal(res.status, path.startsWith("monitor") ? 200 : 403, path);
    }
    // The HTTP fixture has its own monitor database, separate from the simulated clock above.
    const events = new DatabaseSync(join(temp.path, "sync-monitor.sqlite"));
    try {
      const result = events.prepare("INSERT INTO incidents(object,code,level,first,last,detail) VALUES('test','mail','block',?,?,'{}')")
        .run(Date.now(), Date.now());
      const id = Number(result.lastInsertRowid);
      const claim = await api.handle(new Request("https://example.invalid/api/mail/monitor", {method:"POST"}),
        lead, async () => ({action:"claim",id,note}));
      assert.equal(claim.status,200);
      assert.equal(events.prepare("SELECT owner FROM incidents WHERE id=?").get(id).owner,lead.id);
    } finally { events.close(); }
    const reply = await api.handle(new Request("https://example.invalid/api/mail/monitor"), {
      role: "admin",
      id: actor,
    });
    assert.equal(reply.status, 200);
    assert.equal((await reply.json()).state, "on");
    assert.equal((await checkpoint(temp.path)).verified, true);
    assert.equal((await checkpoint(temp.path)).verified, true);
  } finally {
    api.close();
    await storage.close();
  }
  await assert.rejects(m.action("lead",{action:"limits",warn:10,block:40}),{publicStatus:403});
  await assert.rejects(m.action(actor,{action:"limits",warn:20,block:10},true),{publicStatus:422});
  await m.action(actor,{action:"limits",warn:12,block:42},true);
  assert.deepEqual(get().limits,{warn:12,block:42});
  await m.action(actor,{action:"limits",warn:15,block:45},true);
  show("M09");
  const id = open("mail")[0].id;
  await m.action(actor, { id, action: "claim", note });
  await m.action(actor, { id, action: "mute", minutes: 30, note });
  assert.equal(open("mail")[0].owner, actor);
  assert(open("mail")[0].mute > now);
  await m.action(actor, { id, action: "retry", note });
  await assert.rejects(m.action(actor, { id, action: "retry", note }));
  m.close();
  m = make();
  await start();
  assert.equal(open("mail")[0].id, id);
  assert.equal(attempts, 1);
  await assert.rejects(m.action(actor, { id, action: "retry", note }));
  assert.equal(open("mail")[0].retries, 1);
  now += minute;
  ok();
  await tick();
  show("M10", "mail");
  const unavailable = syncMonitor(temp.path, env, () => now);
  await unavailable.start({ load });
  unavailable.pulse("mail", "start");
  assert.equal(unavailable.report(actor).state, "unknown");
  unavailable.close();
  const off = syncMonitor(path, {});
  off.record("in:1", { ok: false });
  assert.equal(off.report(actor).state, "off");
  off.close();
  now += 4 * minute;
  assert.equal(get().state, "unknown");
  ok();
  await tick();
  assert.equal(one("SELECT notice FROM messages WHERE id=1").notice, 1);
  show("M11");
  // A full continuous window with a fake clock, no sleeps or production calls.
  env.SYNC_MONITOR_NOTIFY = env.MAIL_DIRECT_NOTIFY = "auto";
  assert(!reviewAdmins([{username:actor,role:"admin"}],"").ok);
  assert(!reviewAdmins([{username:"unexpected",role:"admin"}],actor).ok);
  assert(!reviewAdmins([{username:actor,role:"admin"},{username:"other",role:"admin"}],actor).ok);
  assert(!reviewAdmins([{username:actor,role:"user"}],actor).ok);
  const history=new DatabaseSync(path);
  history.prepare("INSERT INTO incidents(object,code,level,first,last,detail) VALUES('excel:8','column','review',?,?,'{}')").run(now,now);
  history.close();
  run("UPDATE direct_control SET ready=1,expanded=?,last_id=3",now);
  m.record("file:sv2",{at:now,book:bookId("drive-002")});
  while(now+4*minute<get().acceptance.due-1000) {
    now+=4*minute;
    ok();
    await tick();
    assert(!get().notify);
  }
  assert.equal(get().events.find(x=>x.object==="excel:8").proof.method,"规则停用");
  const receipt=()=>{
    ok();
    m.formal({mode:"sync",done:true,finished:now,files:[{id:file}],sourceMatched:true});
    m.record("direct:check",{at:now,missing:0,events:1,verifiedSent:1,inconsistent:0});
  };
  const due=get().acceptance.due;
  now=due-1000;
  run("INSERT INTO messages(id,box,dir,kind,notice,partial,subject,service,at,sender,recipients) VALUES(4,1,'in','other',1,0,'hello','sv',?,NULL,'[]'),(5,1,'out','sent',0,0,'admission','sv',?,'student@example.invalid','[\"faculty@example.invalid\"]')",now,now);
  run("INSERT INTO sources VALUES(1,'in','1',1,4),(1,'out','1',2,5)");
  run("INSERT INTO links VALUES(5,1)");
  run("UPDATE direct_jobs SET state='done',proof='digest',professor='abc',done=?,extracted=? WHERE contact=1",now,now);
  receipt();
  await tick();
  const pending=()=>get().acceptance.items.filter(i=>!i.ok).map(i=>i.key);
  assert.deepEqual(pending(),["window"]);
  run("UPDATE messages SET subject='[TEST] fake' WHERE id=5");
  await tick(1000);
  assert(!get().notify && pending().includes("out"));
  run("UPDATE messages SET subject='admission' WHERE id=5");
  run("UPDATE messages SET notice=0 WHERE id=4");
  run("UPDATE professor_targets SET enabled=1");
  await tick();
  assert(!get().notify && pending().includes("in") && pending().includes("excel"));
  run("UPDATE professor_targets SET enabled=0");
  run("UPDATE messages SET notice=1 WHERE id=4");
  run("UPDATE contacts SET student='s2' WHERE id=1");
  assert.equal(samples(store,people,get().directSince,now).linked,0);
  run("UPDATE contacts SET student='s1' WHERE id=1");
  m.record("direct:check",{inconsistent:1});
  m.record("inventory",{sourceMatched:false});
  await tick();
  assert(!get().notify && pending().includes("catalog") && pending().includes("direct"));
  env.MAIL_DIRECT_NOTIFY="0";
  receipt();
  await tick();
  assert(get().acceptance.passed && !get().notify);
  const fixture=new DatabaseSync(path);
  const seed=fixture.prepare("INSERT INTO incidents(object,code,level,first,last,detail) VALUES(?,?,'review',?,?,'{}')");
  const business=seed.run("pending:1","identity",now,now).lastInsertRowid;
  seed.run("pending:2","database",now,now);
  fixture.close();
  env.MAIL_DIRECT_NOTIFY="auto";
  await tick();
  assert(get().notify && get().directNotify);
  const alerts = kind=>get().notices.filter(n=>n.kind===kind);
  assert.equal(alerts("存量汇总").length,1);
  const lead=()=>m.report("lead",true,false).notices;
  const before=alerts("存量汇总")[0].n;
  assert(before>=2 && lead()[0].n<before);
  m.close();m=make();await start();
  assert.equal(alerts("存量汇总").length,1);
  await m.action("lead",{action:"claim",id:business,note});
  assert.equal(alerts("存量汇总")[0].n,before-1);
  await assert.rejects(m.action(actor,{action:"claim",id:business,note}));
  issues=[{...base,state:"queued",since:now}];
  for(let i=0;i<12;i++){now+=4*minute;ok();await tick();}
  assert.equal(alerts("首次发现").length,1);
  assert.equal(alerts("级别升级").length,1);
  assert(!lead().some(n=>n.code==="recognition"));
  await assert.rejects(m.action("lead",{action:"read",id:get().notices[0].id}));
  issues=[{...base,state:"done",done:now+1,extracted:now+1}];
  await tick();await tick();
  assert.equal(alerts("恢复").length,1);
  assert.equal(alerts("首次发现").length,0);
  assert(!lead().some(n=>n.code==="recognition"));
  run("UPDATE boxes SET issue='AUTH authentication failed',failedAt=? WHERE id=1",now);
  m.record("out:1",{ok:false,end:now});
  await tick();
  const pendingCase=lead().find(n=>["auth","sent"].includes(n.code));
  assert(pendingCase && get().notices.some(n=>n.id===pendingCase.id));
  await m.action("lead",{action:"claim",id:pendingCase.incident,note});
  assert(!get().notices.some(n=>n.id===pendingCase.id));
  assert(open().some(i=>i.id===pendingCase.incident));
  now+=minute;ok();await tick();
  assert(lead().some(n=>n.kind==="恢复" && n.incident===pendingCase.incident));
  assert(!JSON.stringify(get()).match(/@example|secret|private|drive-001/));
  await m.action(actor,{action:"read",id:get().notices[0].id},true);
  assert.equal(get().notices.length,0);
  assert(lead().length);
  await tick(6*minute);
  assert(!get().notify && pending().includes("window"));
  show("M12", "recognition");
} finally {
  m.close();
  tasks.close();
  store.close();
  await temp.remove();
}
