import assert from "node:assert/strict";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { openStorage } from "../railway/storage.mjs";
import { mailStore } from "../railway/mail-store.mjs";
import { holdBook } from "../railway/drive-auto.mjs";
import { professorSync } from "../railway/professor-sync.mjs";
import { archiveBook } from "../railway/archive-book.mjs";
import { writeContact } from "../railway/professor-drive.mjs";
import { patchBook } from "../railway/professor-sheet.mjs";
import { parseProgressBook } from "../railway/professor-records.mjs";
import { syncMonitor } from "../railway/sync-monitor.mjs";
import { scanner } from "../railway/professor-scan.mjs";
import { snapshot, directory } from "../railway/professor-store.mjs";

const temp = await mkdtempDisposable(join(tmpdir(), "professor-flow-"));
const storage = await openStorage(temp.path);
const db = storage.DB, store = mailStore(":memory:", Buffer.alloc(32));
const env = { PROFESSOR_DRIVE_ROOTS: "root0000000000000000001", PROFESSOR_IMPORT: "1",
  PROFESSOR_SYNC: "1", PROFESSOR_EMAIL_AUTO: "1", MAIL_GOOGLE_SERVICE_ACCOUNT: "fake", OPENAI_API_KEY: "fake" };
const applicant = { student: "s", service: "sv", name: "模拟", mail: true };
const box = { id: 1, student: "s", address: "student@example.invalid", preferred: "sv", created: 0 };
const identity = { name: "佐藤 花子", school: "例示大学", faculty: "工学研究科" };
const email = "faculty@example.invalid";
let bytes = await archiveBook({name: applicant.name}), puts = 0, reads = 0;
const file = {id: "file0000000000000000001", name: "模拟 进学部工作进程表.xlsx", version: "1"};
const drive = async (url, opts) => {
  if (opts.method === "PUT") {
    assert.equal(opts.headers["If-Match"], '"' + file.version + '"');
    puts++;
    bytes = opts.body;
    file.version = String(+file.version + 1);
    return Response.json({id:file.id});
  }
  if (url.includes("alt=media")) return new Response(bytes);
  return Response.json({id:file.id, title:file.name, version:file.version, etag:'"' + file.version + '"',
    editable:true, fileSize:bytes.length, mimeType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"});
};
const adapters = {manual:true, auth:async()=>({}), roster:async()=>[applicant], inspect:async()=>({editable:true}),
  ai:async()=>identity, write:(target,item,h,active)=>writeContact(target,item,h,active,drive)};
const watch=store.monitor=syncMonitor(":memory:",{SYNC_MONITOR_ENABLED:"1"});
const mail = professorSync(store, async()=>file.name, env, adapters);
const readOnly = {manual:true, account:"fake", auth:async(_,http,ro)=>{assert(ro);return {};},
  list:async()=>[{...file}], read:async()=>{reads++;return bytes;}};
const scan = scanner(db, store, env, readOnly);
const watchData=async()=>({store,people:[applicant],approved:true,hourly:true,configured:true,roots:[env.PROFESSOR_DRIVE_ROOTS],inspect:mail.inspect,flags:mail.flags});
await watch.start({load:watchData});
const evidence=async stage=>{
  await watch.tick();
  return watch.report("admin").checks.find(c=>c.stage===stage);
};
async function tick(extra={}) {
  const scheduled = scanner(db, store, {...env,...extra}, {...readOnly, manual:false});
  await scheduled.ready;
  assert(scheduled.hourly);
  scheduled.close();
  return scheduled.latest();
}
async function message(out) {
  const raw = ["From: " + (out ? box.address : email), "To: " + (out ? email : box.address),
    "Subject: admission", "Message-ID: <" + (out ? 1 : 2) + "@demo.invalid>",
    ...(!out ? ["In-Reply-To: <1@demo.invalid>"] : []),
    "Content-Type: text/plain; charset=utf-8", "",
    out ? "例示大学大学院 工学研究科\n佐藤 花子 教授\n突然のご連絡をお許しください。"
        : "ご連絡ありがとうございます。\n佐藤 花子\n例示大学"].join("\r\n");
  const d = out ? "out" : "in";
  await store.ingest(box,d,d,"1",out?1:2,Buffer.from(raw),Date.now(),["sv"]);
}
try {
  await db.prepare("INSERT INTO students(id,data,version,updated_at,identity) VALUES('s','{}',1,'','s')").run();
  await db.prepare("INSERT INTO services(id,student_id,data,version,updated_at) VALUES('sv','s','{}',1,'')").run();
  holdBook(store, "system", applicant, {file:file.id,issues:[]}, false, "auto", true);
  assert.equal(await tick(), null);
  const preview = await scan.start("preview","admin");
  assert.equal((await scan.start("import","admin",preview.id)).totals.imported,1);
  await mail.scan();
  assert.equal(puts,0);
  store.run("INSERT INTO boxes(id,address,student,preferred,created) VALUES(1,?,'s','sv',0)",box.address);
  await message(true);
  await mail.scan();
  assert.equal(puts,0);
  store.run("UPDATE boxes SET last=1");
  await mail.scan();
  assert.equal(puts,1,JSON.stringify(mail.settings("s",["sv"])));
  assert.equal((await parseProgressBook(bytes)).records[0].email,email);
  assert.equal(store.one("SELECT count(*) n FROM professor_email_exports WHERE issue IS NULL").n,1);
  assert.equal((await tick()).totals.imported,1);
  assert.equal((await evidence("excel")).version,"2");
  assert.equal((await evidence("directory")).state,"ok");
  const first = directory(await snapshot(db),store)[0].profile;
  assert.equal(first.email,email);
  assert.equal(first.contacts,1);
  assert.equal(first.replies,0);
  await mail.scan();
  assert.equal(puts,1);
  const before = reads;
  assert.equal((await tick()).totals.unchanged,1);
  assert.equal(reads,before);
  await scan.start("preview","admin");
  await message(false);
  await mail.scan();
  assert.equal(puts,2);
  assert.equal((await tick()).totals.imported,1);
  assert.equal((await evidence("excel")).version,"3");
  assert.equal((await evidence("directory")).importedVersion,"3");
  assert.equal((await evidence("directory")).state,"ok");
  const after = directory(await snapshot(db),store);
  assert.equal(after.length,1);
  assert.equal(after[0].profile.id,first.id);
  assert.equal(after[0].profile.replies,1);
  const lastId = (await scan.latest()).id;
  const restarted = await tick({PROFESSOR_DRIVE_ROOTS:"unapproved0000000000000"});
  assert.equal(restarted.id,lastId);
  const previous = bytes;
  bytes = await archiveBook({name:applicant.name});
  file.version = "4";
  const empty = await tick();
  assert.equal(empty.totals.imported,0);
  assert.match(empty.files[0].error,/全部消失/);
  assert.equal((await snapshot(db)).files.get(file.id).version,"3");
  bytes = previous;
  file.version = "5";
  assert.equal((await tick()).totals.imported,1);
  assert.equal((await snapshot(db)).files.get(file.id).issue,"");
  store.run("DELETE FROM professor_email_exports");
  store.run("UPDATE boxes SET failedAt=2");
  await mail.scan();
  assert.equal(store.one("SELECT COUNT(*) AS n FROM professor_email_exports").n,0);
  store.run("UPDATE boxes SET failedAt=NULL");
  store.run("UPDATE professor_targets SET test=1");
  await mail.scan();
  assert.equal(store.one("SELECT COUNT(*) AS n FROM professor_email_exports").n,0);
  const live = (await snapshot(db)).files.get(file.id);
  adapters.directoryFile = async () => ({...live,student:"other"});
  await mail.scan();
  assert.equal(store.one("SELECT COUNT(*) AS n FROM professor_email_exports").n,0);
  adapters.directoryFile = async () => live;
  await mail.scan();
  assert.equal(store.one("SELECT COUNT(*) AS n FROM professor_email_exports").n,1);
  assert.equal(puts,2);
  store.run("UPDATE messages SET subject='[TEST] check'");
  store.run("DELETE FROM professor_email_exports");
  await mail.scan();
  assert.equal(store.one("SELECT COUNT(*) AS n FROM professor_email_exports").n,0);
  assert.equal(puts,2);
  const w = new ExcelJS.Workbook();
  await w.xlsx.load(bytes);
  const s = w.getWorksheet("邮件发送情况");
  s.getCell("C3").value = null;
  s.getCell("H3").value = null;
  s.getCell("F3").value = "人工备注";
  s.getCell("H2").value = "教授邮件地址";
  const item = {...identity, email, test:false, emailOnly:true, replies:[{body:"不应写入",time:"new"}]};
  const patch = await patchBook(Buffer.from(await w.xlsx.writeBuffer()),item);
  const out = new ExcelJS.Workbook();
  await out.xlsx.load(patch.output);
  const result = out.getWorksheet("邮件发送情况");
  assert.equal(result.getCell("H3").text,email);
  assert.equal(result.getCell("F3").text,"人工备注");
  assert.equal(result.getCell("C3").text,"");
  assert.equal((await parseProgressBook(patch.output)).records[0].email,email);
  s.getCell("H3").value = "manual@example.invalid";
  const conflict = await patchBook(Buffer.from(await w.xlsx.writeBuffer()),item);
  assert(conflict.emailIssue && !conflict.output);
  s.getCell("D3").value = "另一人";
  await assert.rejects(patchBook(Buffer.from(await w.xlsx.writeBuffer()), item), /原教授行/);
  console.log("Confirmed workbook → first sent email → Excel → hourly directory → reply and conflict checks OK.");
} finally {
  scan.close();
  watch.close();
  mail.close();
  store.close();
  await storage.close();
  await temp.remove();
}
