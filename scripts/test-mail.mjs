import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { mailClient } from "../railway/mail-sync.mjs";
import { reason } from "../railway/sync-checks.mjs";
import { createMail } from "../railway/mail.mjs";
import { studentFolder } from "../railway/professor-drive.mjs";
import { openStorage } from "../railway/storage.mjs";
import { mailStore } from "../railway/mail-store.mjs";

const dir = mkdtempSync(join(tmpdir(), "profile-mail-"));
const secret = randomBytes(48).toString("hex");
const storage = await openStorage(dir);
const db = storage.DB;
const write = (sql, ...args) =>
  db
    .prepare(sql)
    .bind(...args)
    .run();
const admin = { id: "A", role: "admin", name: "主管" },
  teacher = { id: "T", role: "user", name: "甲" },
  other = { id: "O", role: "user", name: "乙" };
for (const a of [admin, teacher, other]) {
  await write(
    'INSERT INTO "user"(id,name,email,created_at,updated_at,banned) VALUES(?,?,?,0,0,0)',
    a.id,
    a.name,
    a.id + "@test.invalid",
  );
  await write(
    "INSERT INTO catalogs(id,data,version,updated_at,kind,name_key) VALUES(?,?,1,'','teacher',?)",
    a.id,
    JSON.stringify({ name: a.name }),
    a.id,
  );
}
for (const s of ["s1", "s2"])
  await write("INSERT INTO students VALUES(?,?,1,'',?)", s, JSON.stringify({ name: s }), s);
const sv = (id, student, who, serviceType = "application") =>
  write(
    "INSERT INTO services(id,data,version,updated_at,student_id) VALUES(?,?,1,'',?)",
    id,
    JSON.stringify({ teacher: who, serviceType }),
    student,
  );
await sv("a", "s1", "T");
await sv("b", "s1", "O");
await sv("c", "s2", "O");
await sv("d", "s2", "T", "teaching");
const before = await db.prepare("select * from services order by id").all();
// Run the same integration suite for each supported domain.
const provider = process.argv.includes("--126") ? "126" : "163";
const address = `example@${provider}.com`,
  prof = "yamada@test.invalid",
  second = "sato@test.invalid";
const imap = mailClient(address, "dummy");
assert.equal(imap.host, `imap.${provider}.com`);
assert.equal(imap.port, 993);
assert.equal(imap.options.secure, true);
assert.throws(() => mailClient("test@126.com.invalid", "dummy"));
const out = (id, to, body) =>
  Buffer.from(
    [
      "From: " + address,
      "To: " + to,
      "Cc: office@test.invalid",
      "Subject: Application " + id,
      "Message-ID: <" + id + "@test.invalid>",
      "Content-Type: text/plain; charset=utf-8",
      "",
      body,
    ].join("\r\n"),
  );
const incoming = (id, from, subject = "Re: Application", extra = "") =>
  Buffer.from(
    [
      "From: " + from,
      "To: " + address,
      "Subject: " + subject,
      "In-Reply-To: <1@test.invalid>",
      "Message-ID: <in" + id + "@test.invalid>",
      extra + "MIME-Version: 1.0",
      "Content-Type: multipart/mixed; boundary=abc",
      "",
      "--abc",
      "Content-Type: text/plain",
      "",
      "Received",
      "--abc",
      "Content-Type: text/plain; name=test.txt",
      "Content-Disposition: attachment; filename=test.txt",
      "",
      "example",
      "--abc--",
      "",
    ].join("\r\n"),
  );
const sent = [
  out(1, prof, "東京大学大学院 情報理工学系研究科\n山田 太郎 教授\n突然のご連絡"),
  out(2, prof, "follow up"),
  out(3, "office@test.invalid", "事務局 御中"),
  out(4, prof + ", " + second, "山田先生、佐藤先生"),
];
const inbox = [
  incoming(0, prof),
  incoming(1, prof),
  incoming(2, second),
  incoming(3, prof, "Automatic reply"),
  incoming(4, "mailer-daemon@test.invalid", "Undelivered"),
  incoming(5, "office@test.invalid"),
];
let fail = false,
  epoch = 1;
const seenUids = new Set();
let failSeen = false, flagChecks = 0, downloads = 0;
const flags = uid => new Set(seenUids.has(uid) ? ["\\Seen"] : ["\\Recent"]);
const fake = (user, pass) => {
  assert.equal(pass, "secretTest");
  let folder;
  return {
    async connect() {
      if (fail === "auth") throw Object.assign(Error("denied"), { authenticationFailed: true });
      if (fail) throw Error("offline");
    },
    close() {},
    async list() {
      return [{ path: "已发送", name: "已发送" }];
    },
    async mailboxOpen(path, opts) {
      assert.equal(opts.readOnly, true);
      folder = path === "INBOX" ? inbox : sent;
      return { uidValidity: epoch, uidNext: folder.length + 1, exists: folder.length };
    },
    async search() {
      return folder.map((_, i) => i + 1);
    },
    async fetchAll(range, query, options) {
      assert.equal(folder, inbox);
      assert.deepEqual(query, { uid: true, flags: true });
      assert.deepEqual(options, { uid: true });
      flagChecks++;
      if (failSeen) throw Error("offline");
      return range.split(",").map(Number).map(uid => ({ uid, flags: flags(uid) }));
    },
    async fetchOne(uid, query) {
      if (query.source || query.headers) downloads++;
      if (folder === inbox && uid === "9")
        return {
          internalDate: new Date(Date.now() + 1000),
          size: 30 * 1024 * 1024,
          headers: Buffer.from(
            "Subject: Large file\\r\\nFrom: large@test.invalid\\r\\nMessage-ID: <large@test>\\r\\n\\r\\n".replaceAll(
              "\\r\\n",
              "\r\n",
            ),
          ),
        };
      return {
        flags: query.flags && folder === inbox ? flags(Number(uid)) : undefined,
        internalDate: new Date(Date.now() + (uid === "1" ? -50000 : 1000)),
        size: folder[uid - 1].length,
        source: folder[uid - 1],
      };
    },
  };
};
let app = createMail(dir, secret, db, fake);
async function api(op, actor = admin, student = "s1", input, status = 200) {
  const req = new Request(
    "https://example.invalid/api/mail/" + op + (op.includes("?") ? "&" : "?") + "student=" + student,
    { method: input ? "POST" : "GET" },
  );
  const resp = await app.handle(req, actor, async () => ({ ...input, student }));
  if (resp.status !== status) assert.fail(op + " " + resp.status + " " + (await resp.text()));
  return resp.headers.get("content-type").includes("json") ? resp.json() : resp.text();
}
async function checkCard(actor, student = "s1") {
  const card = await api("card", actor, student);
  const { rows, contacts, boxes, manager, bindableIds } = await api("list", actor, student);
  assert.equal(card.allowed, true);
  assert.equal(card.manager, manager);
  assert.equal(card.canBind, bindableIds.length > 0);
  assert.deepEqual(card.boxes.map((b) => b.address), boxes.map((b) => b.address));
  assert.equal(card.professors, contacts.filter((p) => p.sent).length);
  assert.equal(card.repliedProfessors, contacts.filter((p) => p.sent && p.replies).length);
  assert.equal(card.messages, rows.length);
  assert.equal(card.replies, rows.filter((m) => m.kind === "reply").length);
  assert.equal(card.review, rows.filter((m) => ["pending", "review"].includes(m.kind)).length);
  assert.equal(card.unread, rows.filter((m) => m.unread).length);
  return card;
}
assert.deepEqual(await api("card", teacher, "s2"), { allowed: false });
await api("professors", teacher, "s1", {service:"a",action:"bind",url:"https://docs.google.com/spreadsheets/d/mockfile00000000000000000001/edit"},403);
await api("professors", admin, "s1", {service:"c",action:"bind",url:"https://docs.google.com/spreadsheets/d/mockfile00000000000000000001/edit"},403);
assert.equal((await checkCard(admin)).boxes.length, 0);
const bind = { address, token: "secretTest", since: "2026-01-01", preferred: "a" };
await api("bind", teacher, "s1", bind, 403);
for (const bad of ["x@126.com.invalid", "x@evil126.com", "x@163.com@126.com", "x@126Xcom", "x@qq.com"])
  await api("bind", admin, "s1", { ...bind, address: bad }, 422);
const { id: box } = await api("bind", admin, "s1", { ...bind, address: " " + address.toUpperCase() + " " });
await api("bind", admin, "s2", { ...bind, preferred: "c" }, 409);
async function refresh() {
  await api("sync", admin, "s1", { box });
  for (let i = 0; i < 100; i++) {
    await wait(15);
    const list = await api("list");
    if (!list.boxes[0].busy) return list;
  }
  assert.fail("sync timed out");
}
let data = await refresh();
assert.equal(data.boxes[0].issue, null);
assert.equal(data.boxes[0].address, address);
assert.equal(data.rows.length, 10);
assert.equal(data.contacts.length, 1);
const who = data.contacts[0];
assert.deepEqual(
  [who.name, who.school, who.faculty, who.sent, who.replies, who.failures],
  ["山田 太郎", "東京大学", "情報理工学系研究科", 2, 2, 1],
);
assert.equal((await api("summary", teacher)).unread, 5);
assert.equal((await api("summary", other)).unread, 0);
assert.equal((await api("list", other)).rows.length, 0);
assert.equal((await checkCard(other)).boxes.length, 0);
const firstCard = await checkCard(teacher);
assert.deepEqual([firstCard.professors, firstCard.repliedProfessors, firstCard.replies], [1, 1, 2]);
const msg = data.rows.find((m) => m.kind === "reply" && m.unread);
const supervisor = { id: "lead", name: "教务主管", role: "user", isAcademicSupervisor: true };
const alerted = async (actor, id) => (await api("summary", actor, "")).alerts.some(m => m.id === id);
await api("open", other, "s1", { id: msg.id }, 403);
await api("file?id=" + msg.id + "&part=0", other, "s1", null, 403);
await api("file?id=" + msg.id + "&part=0", teacher);
assert.ok(await alerted(supervisor, msg.id));
assert.equal((await api("open", teacher, "s1", { id: msg.id })).body.trim(), "Received");
assert.equal((await api("file?id=" + msg.id + "&part=0", teacher)).trim(), "example");
assert.equal((await api("summary", teacher)).unread, 4);
assert.equal((await checkCard(teacher)).unread, 4);
for (const manager of [admin, supervisor]) {
  assert.equal((await api("summary", manager)).unread, 4);
  assert.equal(await alerted(manager, msg.id), false);
  const card = await checkCard(manager);
  assert.equal(card.unread, 4);
  assert.equal(card.messages, firstCard.messages);
  assert.equal(card.review, firstCard.review);
  assert.equal(card.replies, firstCard.replies);
  assert.equal((await api("list", manager)).rows.find(m => m.id === msg.id).unread, 0);
}
// Reading as a manager only clears that manager's personal notice.
const separate = data.rows.find(m => m.unread && m.id !== msg.id);
await api("open", supervisor, "s1", { id: separate.id });
assert.equal((await checkCard(supervisor)).unread, 3);
assert.ok(await alerted(admin, separate.id));
assert.ok(await alerted(teacher, separate.id));
await api("open", admin, "s1", { id: separate.id });
assert.equal((await checkCard(admin)).unread, 3);
assert.equal((await checkCard(teacher)).unread, 4);
assert.equal((await api("summary", supervisor)).unread, 3);
await api("open", teacher, "s1", { id: msg.id });
assert.equal((await api("summary", admin)).unread, 3);
const multi = data.rows.find((m) => m.subject === "Application 4");
await api("assign", admin, "s1", {
  id: multi.id,
  service: "a",
  kind: "sent",
  people: [
    { address: prof, name: "修订" },
    { address: second, name: "佐藤" },
  ],
});
const changed = data.rows.find((m) => m.sender === second);
await api("assign", teacher, "s1", { id: changed.id, service: "a", kind: "reply", contact: who.id });
await api("assign", teacher, "s1", { id: changed.id, service: "b", kind: "reply", contact: who.id }, 422);
epoch++;
data = await refresh();
assert.equal(data.boxes[0].address, address);
assert.equal(data.rows.length, 10);
assert.equal(data.contacts.length, 2);
assert.equal(data.rows.filter((m) => m.kind === "sent").length, 3);
assert.equal(data.contacts.find((p) => p.id === who.id).replies, 3);
assert.equal(data.contacts.find((p) => p.id === who.id).name, "修订");
assert.equal((await api("summary", teacher)).unread, 4);
fail = "auth";
const authIssue = (await refresh()).boxes[0].issue;
assert.ok(authIssue.startsWith(provider + " 授权失败"));
assert.equal(reason(authIssue), "auth");
fail = true;
assert.ok((await refresh()).boxes[0].issue);
assert.equal((await checkCard(admin)).boxes[0].issue, true);
inbox.push(incoming(6, prof));
fail = false;
assert.equal((await refresh()).rows.length, 11);
await api("pause", admin, "s1", { box });
inbox.push(incoming(7, prof));
assert.equal((await refresh()).rows.length, 11);
await api("resume", admin, "s1", { box });
await wait(60);
assert.equal((await refresh()).rows.length, 12);
inbox.push(incoming(8, prof), incoming(9, prof));
data = await refresh();
assert.equal(data.rows.length, 14);
assert.ok(data.boxes[0].issue.includes("超大邮件"));
assert.equal(data.rows.filter((m) => m.partial).length, 1);
assert.equal(data.rows.filter((m) => m.kind === "reply").length, 6);
assert.deepEqual(await db.prepare("select * from services order by id").all(), before);
await write("UPDATE services SET data=? WHERE id='a'", JSON.stringify({ teacher: "O" }));
await api("open", teacher, "s1", { id: msg.id }, 403);
assert.ok(await alerted(other, msg.id));
assert.ok(await alerted(admin, msg.id));
await api("open", other, "s1", { id: msg.id });
assert.equal(await alerted(supervisor, msg.id), false);
assert.equal((await api("list", other)).rows.length, 14);
assert.deepEqual(await api("card", teacher), { allowed: false });
assert.equal((await checkCard(other)).professors, 2);
app.close();
const store = mailStore(join(dir, "application-mail.sqlite"), secret);
assert.equal(store.one("SELECT COUNT(*) n FROM views WHERE msg=? AND actor IN ('A','lead')", msg.id).n, 0);
assert.ok(!Buffer.from(store.one("SELECT token FROM boxes").token).includes("secretTest"));
assert.ok(!Buffer.from(store.one("SELECT raw FROM messages").raw).includes("Subject:"));
const add = (student, addr) =>
  store.run("INSERT INTO boxes(student,address,created,enabled) VALUES(?,?,0,0)", student, addr).lastInsertRowid;
for (const [student, addr, ids] of [
  ["s2", "second@163.com", ["c"]],
  ["s1", "more@163.com", ["a", "b"]],
]) {
  const id = add(student, addr);
  const raw = Buffer.from(sent[0].toString().replace(address, addr));
  await store.ingest({ student, address: addr, id }, "out", "Sent", "1", 1, raw, Date.now(), ids);
}
assert.equal(store.one("SELECT count(*) n FROM contacts WHERE student='s2'").n, 1);
assert.equal(store.one("SELECT kind FROM messages ORDER BY id DESC LIMIT 1").kind, "review");
// Even a historical view must not suppress an unassigned message.
const unassigned = store.run(
  "INSERT INTO messages(box,dir,at,notice,kind) VALUES(?,'in',?,1,'review')", box, Date.now(),
).lastInsertRowid;
store.run("INSERT INTO views VALUES(?,?,?)", unassigned, other.id, Date.now());
store.close();
app = createMail(dir, secret, db, fake);
await wait(60);
assert.equal(await alerted(admin, msg.id), false);
assert.equal(await alerted(supervisor, msg.id), false);
assert.ok(await alerted(admin, unassigned));
assert.ok(await alerted(supervisor, unassigned));
assert.equal(await alerted(other, unassigned), false);
assert.equal((await api("list")).rows.length, 16);
await checkCard(admin);
await checkCard(other);
await checkCard(other, "s2");
// Fail safe when ownership cannot be resolved. A fixed account link wins
// even if the display name changes.
await write('UPDATE "user" SET name=? WHERE id=?', teacher.name, other.id);
assert.ok(await alerted(supervisor, msg.id));
app.close();
await write("UPDATE catalogs SET data=? WHERE id=?", JSON.stringify({name: other.name, active: true}), other.id);
app = createMail(dir, secret, db, fake, { teacherLinks: new Map([[other.id, other.id]]) });
assert.equal(await alerted(supervisor, msg.id), false);
assert.ok(await alerted(admin, unassigned));
app.close();
await write('UPDATE "user" SET name=? WHERE id=?', other.name, other.id);
await testFirstBinding();
await testStudentDrive();
await testRemoteReads();
storage.close();

async function testStudentDrive() {
  const fresh = mkdtempSync(join(tmpdir(), "profile-student-drive-"));
  const root = "approvedRoot00000000001", folder = "studentFolder0000000001";
  const file = "workbook000000000000001", term = "termFolder0000000000001";
  const folderType = "application/vnd.google-apps.folder";
  const items = {
    [file]: { mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", parents: [term] },
    [term]: { mimeType: folderType, name: "张同学（2027年10月）", parents: [folder] },
    [folder]: { mimeType: folderType, name: "012 张同学", parents: [root] },
  };
  const http = async url => {
    const id = new URL(url).pathname.split("/").pop();
    assert.ok(items[id]);
    return Response.json({ id, ...items[id] });
  };
  const resolve = name => studentFolder(file, name, [root], {}, http);
  assert.equal(await resolve("张同学"), folder);
  assert.equal(await resolve("李同学"), undefined);
  items[file].parents = [folder];
  assert.equal(await resolve("张同学"), folder);
  items[file].parents = [root];
  assert.equal(await resolve("张同学"), undefined);
  items[file].parents = [];
  assert.equal(await resolve("张同学"), undefined);

  app = createMail(fresh, secret, db, fake, { env: { PROFESSOR_DRIVE_ROOTS: root } });
  const saved = mailStore(join(fresh, "application-mail.sqlite"), secret);
  const open = actor => app.handle(new Request("https://example.invalid/api/mail/student-drive?student=first"), actor);
  try {
    assert.equal((await open(teacher)).status, 404);
    saved.run("INSERT INTO professor_targets(service,student,file,enabled) VALUES('mine','first',?,0)", file);
    assert.equal((await api("card", teacher, "first")).hasDrive, true);
    assert.equal((await api("card", other, "first")).hasDrive, false);
    assert.equal((await open(other)).status, 404);
    assert.ok((await (await open(teacher)).text()).includes('content="0;url=https://drive.google.com/open?id=' + file + '"'));
    saved.run("INSERT INTO archive_tasks(service,student,root,state,parent) VALUES('alsoMine','first',?,'done',?)", root, folder);
    for (const actor of [teacher, admin, supervisor]) {
      const response = await open(actor);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type"), /text\/html/);
      assert.ok((await response.text()).includes('content="0;url=https://drive.google.com/drive/folders/' + folder + '"'));
      assert.match(response.headers.get("cache-control"), /no-store/);
    }
    assert.equal((await open(other)).status, 404);
    await api("student-drive", teacher, "s2", undefined, 403);
  } finally {
    saved.close();
    app.close();
  }
}

async function testRemoteReads() {
  const fresh = mkdtempSync(join(tmpdir(), "profile-imap-seen-"));
  inbox.splice(4);
  seenUids.add(2); // Professor reply already read before the first poll.
  app = createMail(fresh, secret, db, fake, { env: {} });
  const accounts = [teacher, supervisor, admin];
  const list = () => api("list", teacher, "first");
  const { id } = await api("bind", teacher, "first", { ...bind, preferred: "mine" });
  async function poll() {
    await api("sync", admin, "first", { box: id });
    for (let i = 0; i < 150; i++) {
      const state = await list();
      if (!state.boxes[0].busy) return state;
      await wait(15);
    }
    assert.fail("remote read sync timed out");
  }
  try {
    const first = await poll();
    const reply = first.rows.find(m => m.kind === "reply" && m.notice);
    const review = first.rows.find(m => m.kind === "review" && m.dir === "in");
    assert.equal(reply.unread, 0);
    assert.equal(review.unread, 1);
    for (const actor of accounts) {
      assert.equal((await api("summary", actor, "")).unread, 2);
      assert.equal((await checkCard(actor, "first")).unread, 2);
    }
    await wait(100); // Let the scheduled first sync finish before the no-new-mail check.
    const bodies = downloads, checks = flagChecks;
    seenUids.add(3);
    failSeen = true;
    assert.match((await poll()).boxes[0].issue, /已读状态检查失败/);
    assert.ok(await alerted(teacher, review.id));
    failSeen = false;
    const next = await poll();
    assert.ok(flagChecks > checks);
    assert.equal(next.boxes[0].issue, null);
    assert.equal(downloads, bodies);
    for (const actor of accounts) {
      assert.equal((await api("summary", actor, "")).unread, 1);
      assert.equal(await alerted(actor, review.id), false);
      const card = await checkCard(actor, "first");
      assert.equal(card.unread, 1);
      assert.equal(card.review, first.rows.filter(m => m.kind === "review").length);
      assert.equal(card.replies, 2);
      assert.equal(card.messages, first.rows.length);
    }
    seenUids.clear();
    await poll();
    assert.equal(await alerted(teacher, review.id), false);
    assert.equal(downloads, bodies);
    const remaining = next.rows.find(m => m.unread);
    await api("open", teacher, "first", { id: remaining.id });
    await poll();
    assert.equal(seenUids.size, 0);
    assert.equal((await api("summary", admin, "")).unread, 0);
    // A new UID generation can reuse a number for a different message.
    epoch++;
    inbox[3] = incoming(88, prof);
    const replaced = await poll();
    assert.equal(replaced.rows.length, first.rows.length + 1);
    assert.equal((await checkCard(teacher, "first")).unread, 1);
    seenUids.add(4);
    await poll();
    assert.equal((await checkCard(teacher, "first")).unread, 0);
  } finally {
    app.close();
  }
  const saved = mailStore(join(fresh, "application-mail.sqlite"), secret);
  assert.equal(saved.one("SELECT COUNT(*) n FROM imap_seen").n, 3);
  assert.equal(saved.one("SELECT COUNT(*) n FROM views").n, 1);
  saved.close();
  console.log(provider + " one-way Seen OK: first poll, flag-only refresh, retry, all roles, review, UID reuse, restart");
}

async function testFirstBinding() {
  const fresh = mkdtempSync(join(tmpdir(), "profile-first-mail-"));
  const lead = { ...other, isAcademicSupervisor: true };
  for (const s of ["first", "second"])
    await write("INSERT INTO students VALUES(?,?,1,'',?)", s, JSON.stringify({ name: s }), s);
  for (const [id, phase, owner = teacher.id] of [
    ["mine", "progress"], ["alsoMine", "applying"], ["other", "progress", other.id],
    ["finished", "completed"], ["paused", "paused"], ["admit", "progress"], ["trash", "progress"],
  ])
    await write("INSERT INTO services(id,data,version,updated_at,student_id) VALUES(?,?,1,'','first')",
      id, JSON.stringify({ phase, teacher: owner, serviceType: "application" }));
  await write("INSERT INTO deleted_services VALUES('trash','','A')");
  await write("INSERT INTO applications VALUES('result',?,1,'','admit')", JSON.stringify({ admitted: true }));
  await write("INSERT INTO services(id,data,version,updated_at,student_id) VALUES('own2',?,1,'','second')",
    JSON.stringify({ teacher: teacher.id, phase: "progress" }));
  const data = { ...bind, address: `first@${provider}.com`, preferred: "mine" };
  app = createMail(fresh, secret, db, fake, { env: {} });
  try {
    assert.equal((await checkCard(teacher, "first")).canBind, true);
    assert.deepEqual((await api("list", teacher, "first")).bindableIds.sort(), ["alsoMine", "mine"]);
    for (const preferred of ["", "other", "finished", "paused", "admit", "trash", "own2"])
      await api("bind", teacher, "first", { ...data, preferred }, 403);
    await api("bind", other, "second", { ...data, preferred: "own2" }, 403);
    await api("bind", teacher, "first", { ...data, box: 1 }, 403);
    await api("bind", teacher, "first", { ...data, token: "" }, 422);
    // A stale dialog must lose access if the assigned teacher changes before saving.
    assert.equal((await api("card", teacher, "second")).canBind, true);
    await write("UPDATE services SET data=? WHERE id='own2'", JSON.stringify({ teacher: other.id, phase: "progress" }));
    await api("bind", teacher, "second", { ...data, preferred: "own2" }, 403);
    const submit = address => app.handle(new Request("https://example.invalid/api/mail/bind", { method: "POST" }),
      teacher, async () => ({ student: "first", ...data, address }));
    const results = await Promise.all([submit(data.address), submit(`duplicate@${provider}.com`)]);
    assert.equal(results.filter(r => r.status === 200).length, 1);
    assert.ok([403, 409].includes(results.find(r => r.status !== 200).status));
    const { id } = await results.find(r => r.status === 200).json();
    for (let i = 0; i < 100 && !(await api("list", teacher, "first")).boxes[0].last; i++) await wait(20);
    const after = await api("list", teacher, "first");
    assert.equal(after.boxes.length, 1);
    assert.equal(after.boxes[0].preferred, "mine");
    assert.ok(after.boxes[0].last && after.rows.length > 0);
    assert.equal(JSON.stringify(after).includes(data.token), false);
    assert.equal((await checkCard(teacher, "first")).canBind, false);
    for (const op of ["pause", "resume", "sync"]) await api(op, teacher, "first", { box: id }, 403);
    const existing = { ...data, address: after.boxes[0].address, box: id };
    await api("bind", teacher, "first", existing, 403);
    await api("bind", teacher, "first", { ...data, address: "another@163.com" }, 403);
    await api("bind", other, "second", { ...data, preferred: "own2", address: existing.address }, 409);
    await api("pause", lead, "first", { box: id });
    // A different teacher cannot see the address, but cannot add a second box either.
    const hidden = await api("list", other, "first");
    assert.deepEqual(hidden.boxes, []);
    assert.deepEqual(hidden.bindableIds, []);
    await api("bind", other, "first", { ...data, preferred: "other", address: "third@163.com" }, 403);
    await api("bind", teacher, "first", existing, 403);
    await api("bind", lead, "first", existing);
    assert.equal((await api("list", admin, "first")).boxes[0].enabled, 1);
  } finally {
    app.close();
  }
  const saved = mailStore(join(fresh, "application-mail.sqlite"), secret);
  assert.equal(saved.one("SELECT COUNT(*) n FROM boxes").n, 1);
  const audit = saved.all("SELECT actor,detail FROM audit WHERE action='bind' ORDER BY id");
  assert.deepEqual(audit.map(r => r.actor), [teacher.id, lead.id]);
  assert.equal(JSON.stringify(audit).includes(data.token), false);
  saved.close();
  console.log("First mailbox: assigned services, handoff, concurrency, isolation, sync and manager controls OK");
}

async function testNotices() {
  // Notice classification must preserve the original and each user's unread state.
  const noticePath = join(dir, "notices.sqlite");
  const notices = mailStore(noticePath, secret);
  const box = { id: 1, address, student: "s1", preferred: "a", created: 0 };
  notices.run("INSERT INTO boxes(id,student,address,created) VALUES(1,'s1',?,0)", address);
  await notices.ingest(box, "out", "Sent", "1", 1, sent[0], Date.now(), ["a"]);
  let uid = 0;
  async function notice(from, subject, expected, header = "", threaded = false) {
    const mail = incoming(++uid, from, subject, header);
    const raw = threaded ? mail : Buffer.from(mail.toString().replace("In-Reply-To: <1@test.invalid>\r\n", ""));
    const id = await notices.ingest(box, "in", "INBOX", "1", uid, raw, Date.now(), ["a"]);
    const m = notices.one("SELECT kind,notice FROM messages WHERE id=?", id);
    assert.deepEqual([m.kind, m.notice], [expected, 1], subject);
    return id;
  }
  const system = "security@163.com";
  const login = await notice(system, "新设备登录提醒", "other");
  const manual = await notice(system, "【网易邮箱】异地登录通知", "other");
  const partial = await notice(system, "网易邮箱安全提醒", "other");
  await notice("security@126.com", "【网易126邮箱】异地登录通知", "other");
  await notice("no-reply@163.com", "登录验证码：123456", "other");
  await notice("promo@test.invalid", "【广告】本周优惠", "other");
  await notice("admissions@test.invalid", "入学申请验证码", "office");
  await notice("unknown@test.invalid", "广告设计研究科 面试安排", "review");
  await notice(system, "Re: 新设备登录提醒", "review");
  await notice(system, "新设备登录提醒", "auto", "Auto-Submitted: auto-replied\r\n");
  await notice(system, "新设备登录提醒", "review", "", true);
  await notice(prof, "新设备登录提醒", "reply");
  notices.run("UPDATE messages SET kind='review',reason='尚未确认来信身份',manual=(id=?),partial=(id=?) WHERE id IN (?,?,?)",
    manual, partial, login, manual, partial);
  notices.run("INSERT INTO views VALUES(?, 'A', 1)", login);
  const original = notices.one("SELECT raw FROM messages WHERE id=?", login).raw;
  notices.run("PRAGMA user_version=0");
  notices.close();
  for (let i = 0; i < 2; i++) {
    const upgraded = mailStore(noticePath, secret);
    const m = upgraded.one("SELECT * FROM messages WHERE id=?", login);
    assert.deepEqual([m.kind, m.notice, m.raw], ["other", 1, original]);
    assert.equal(upgraded.one("SELECT actor FROM views WHERE msg=?", login).actor, "A");
    assert.equal(upgraded.one("SELECT COUNT(*) n FROM audit WHERE action='classify-notice'").n, 1);
    assert.equal(upgraded.one("SELECT COUNT(*) n FROM messages WHERE id IN (?,?) AND kind='review'", manual, partial).n, 2);
    upgraded.close();
  }
}
await testNotices();

console.log(
  "Mail integration OK: read-only IMAP, multipart, recipients, threading, corrections, retries, handoff, reboot, isolation",
);
