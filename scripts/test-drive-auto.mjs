import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { createMail } from "../railway/mail.mjs";
import { openStorage } from "../railway/storage.mjs";
import { mailStore } from "../railway/mail-store.mjs";
import { professorSync } from "../railway/professor-sync.mjs";

const dir = mkdtempSync(join(tmpdir(), "auto-drive-"));
const storage = await openStorage(dir),
  key = randomBytes(48).toString("hex");
const write = (q, ...params) =>
  storage.DB.prepare(q)
    .bind(...params)
    .run();
const root = "sample-root-0000000000000000";
const books = [];
async function add(id, name, term = "28年4月", phase = "progress") {
  const student = "s" + id;
  const file = {
    id: "sample-workbook-0000000" + id,
    version: "1",
    name: name + "进学部工作进程表.xlsx",
    path: [term ? name + "（" + term + "）" : name, "1" + id + "0 " + name, "档案"],
    ancestors: ["a" + id, "b" + id, root],
    editable: true,
  };
  books.push(file);
  await write("INSERT INTO students VALUES(?,?,1,'',?)", student, JSON.stringify({ name }), student);
  await write(
    "INSERT INTO services(id,data,version,updated_at,student_id) VALUES(?,?,1,'',?)",
    "a" + id,
    JSON.stringify({ phase, targets: ["2028-04"] }),
    student,
  );
  return file;
}
const f = await add(1, "甲示例");
f.editable = false;
await add(2, "乙示例", "", "paused");
await add(3, "丙示例", "27年4月");
const invalid = await add(4, "丁示例");
const outside = await add(5, "戊示例");
outside.ancestors[2] = "out-of-scope";
const blank = await add(6, "己示例");
const race = await add(7, "庚示例");
const prior = await add(8, "辛示例");
await write(
  "INSERT INTO professor_files(id,data) VALUES(?,?)",
  prior.id,
  JSON.stringify({ student: "another", service: "another" }),
);
await add(9, "壬示例");
await write(
  "INSERT INTO services(id,data,version,updated_at,student_id) VALUES('old',?,1,'','s9')",
  JSON.stringify({ phase: "completed" }),
);
const removed = await add(10, "癸示例", "28年4月", "completed");
let inspectCount = 0,
  calls = 0,
  change = true,
  authMode = true;
const start = (profile = root) =>
  createMail(dir, key, storage.DB, undefined, {
    env: {
      PROFESSOR_DRIVE_ROOTS: profile,
      MAIL_GOOGLE_SERVICE_ACCOUNT: JSON.stringify({ client_email: "service@example.invalid" }),
    },
    adapters: {
      manual: true,
      auth: async (account, http, readonly) => {
        return { readonly };
      },
      list: async (headers) => {
        assert.equal(headers.readonly, false);
        return structuredClone(books);
      },
      inspect: async (id, headers, http, readHeaders) => {
        authMode &&= !headers.readonly && readHeaders.readonly === true;
        inspectCount++;
        assert(![outside.id, removed.id].includes(id));
        const book = books.find((b) => b.id === id);
        const version = book.version;
        if (id === race.id && change) {
          race.version = "2";
          change = false;
        }
        if (id === invalid.id) throw Error("Excel 结构与邮件模板不一致");
        return { title: book.name, version, blankTitle: id === blank.id };
      },
      ai: async () => {
        calls++;
      },
      write: async () => {
        calls++;
      },
    },
  });
let app = start();
async function api(payload, status = 200, role = "admin", path = "drive") {
  const req = new Request("https://example.invalid/api/mail/" + path, { method: payload ? "POST" : "GET" });
  const res = await app.handle(req, { id: "manager", role }, async () => payload);
  const data = await res.json();
  assert.equal(res.status, status, JSON.stringify(data));
  return data;
}
async function finish() {
  for (let i = 0; i < 100; i++) {
    const state = await api(null, 200, "admin", "drive?action=status");
    if (!state.running) {
      assert(!state.report?.error);
      return state.report;
    }
    await wait(5);
  }
  assert.fail("job timed out");
}
try {
  const { auto } = await api();
  assert(auto.available && !auto.active);
  assert.equal(inspectCount, 0);
  const enable = { action: "auto-on", scope: auto.scope, driveOnly: true };
  const run = { action: "auto-run", scope: auto.scope };
  await api(enable, 403, "user");
  await api({ ...enable, driveOnly: false }, 422);
  await api({ ...enable, scope: "stale" }, 422);
  await api(run, 422);
  await api(enable);
  const summary = await finish();
  assert.equal(summary.added, 2);
  assert.equal(summary.changed, 1);
  assert.equal(inspectCount, 8);
  const { rows } = await api();
  assert.equal(rows.length, 9);
  assert.equal(rows.find((r) => r.service === "a1").access, "只读");
  assert.deepEqual(
    rows
      .filter((x) => x.bound)
      .map((x) => x.service)
      .sort(),
    ["a1", "a2"],
  );
  assert(rows.filter((x) => x.bound).every((x) => !x.enabled && x.link === "auto"));
  for (const id of [3, 4, 5, 6, 8, 9]) assert.equal(rows.find((x) => x.service === "a" + id).state, "review");
  const release = { action: "release", student: "s1", service: "a1", file: f.id };
  await api({ ...release, student: "s2" }, 422);
  await api(release, 403, "user");
  await api({ ...release, action: "resume" }, 200, "admin", "professors");
  await api(release, 422);
  await api({ ...release, action: "pause" }, 200, "admin", "professors");
  await api(release);
  await add(11, "子示例", "28年4月", "applying");
  await api(run);
  assert.equal((await finish()).added, 2);
  assert.equal(inspectCount, 10);
  await api(run);
  assert.equal((await finish()).added, 0);
  assert.equal(inspectCount, 10);
  app.close();
  app = start();
  assert((await api()).auto.active);
  const fresh = await api();
  assert.equal(fresh.rows.find((x) => x.student === "s1").state, "review");
  assert.equal(fresh.rows.filter((x) => x.bound).length, 3);
  assert.equal(fresh.auto.count, 3);
  const turnOn = { action: "write-on", scope: auto.scope, batch: fresh.auto.batch, confirm: true };
  await api(turnOn, 403, "user");
  await api({ ...turnOn, confirm: false }, 422);
  await api({ ...turnOn, scope: "old" }, 422);
  await api({ student: "s2", service: "a2", action: "pause" }, 200, "admin", "professors");
  await api(turnOn, 422);
  const next = (await api()).auto;
  assert.equal(next.count, 2);
  assert((await api({ ...turnOn, batch: next.batch })).writeDefault);
  const board = () => api(null, 200, "admin", "readiness");
  assert((await board()).writeDefault);
  const activeIds = async () => (await board()).rows.filter((r) => r.enabled).map((r) => r.service).sort();
  assert.deepEqual(await activeIds(), ["a11", "a7"]);
  assert.match((await api(null, 200, "admin", "list?student=s11")).targets[0].status, /等待绑定邮箱/);
  await api({ student: "s7", service: "a7", action: "pause" }, 200, "admin", "professors");
  await api({ student: "s7", service: "a7", action: "retry" }, 422, "admin", "professors");
  await api({ ...turnOn, action: "write-off" });
  assert.deepEqual(await activeIds(), ["a11"]);
  assert.equal((await api()).auto.count, 0);
  await api({ ...turnOn, batch: (await api()).auto.batch });
  app.close();
  app = start();
  assert((await api()).auto.writeDefault);
  await add(12, "丑示例");
  await api(run);
  assert.equal((await finish()).added, 1);
  assert.deepEqual(await activeIds(), ["a11", "a12"]);
  const manual = await add(13, "寅示例");
  const input = { student: "s13", service: "a13" };
  const preview = await api({ ...input, action: "preview", url: "https://docs.google.com/spreadsheets/d/" + manual.id + "/edit" });
  await api({ ...input, action: "confirm", ticket: preview.ticket, confirm: true });
  assert.deepEqual(await activeIds(), ["a11", "a12", "a13"]);
  assert((await board()).rows.every((r) => r.mail === "未绑定"));
  app.close();
  app = start("different-000000000000000000");
  assert(!(await api()).auto.active);
  assert(!(await api()).auto.writeDefault);
  await api(run, 422);
  await api({ action: "auto-off" });
  assert.equal(calls, 0);
  assert(authMode);
} finally {
  app.close();
  storage.close();
}
const store = mailStore(join(dir, "application-mail.sqlite"), key);
assert.equal(store.one("SELECT count(*) n FROM professor_targets WHERE enabled=1").n, 3);
assert.equal(store.one("SELECT count(*) n FROM professor_confirmations").n, 5);
assert.equal(store.one("SELECT count(*) n FROM audit WHERE action='drive-link'").n, 6);
assert.equal(store.one("SELECT count(*) n FROM boxes").n, 0);
// Waiting links do not compete with students whose mail has arrived.
for (let i = 0; i < 40; i++)
  store.run("INSERT INTO professor_targets(service,student,file) VALUES(?,?,?)", "000" + i, "other" + i, "file" + i);
let inspections = 0, editable = false, exports = 0, valid = true;
const worker = professorSync(store, async () => valid ? "example.xlsx" : null,
  { OPENAI_API_KEY: "fake", MAIL_GOOGLE_SERVICE_ACCOUNT: "{}" }, {
    manual: true,
    roster: async () => [{ student: "s12", service: "a12", mail: true }],
    auth: async () => ({}),
    inspect: async () => { inspections++; return { editable, blankTitle: false }; },
    ai: async () => {
      calls++;
      return { school: "例示大学", faculty: "工学研究科", name: "佐藤 花子" };
    },
    write: async (target, item, headers, active) => {
      assert(await active());
      assert.equal(target.service, "a12");
      assert.equal(target.file, "sample-workbook-000000012");
      assert(target.confirmed);
      exports++;
      return { row: 5, hash: "example" };
    },
  });
await worker.scan();
const box = { student: "s12", id: 1, address: "student@example.invalid", preferred: "a12", created: 0 };
store.run("INSERT INTO boxes(id,student,preferred,address) VALUES(1,?,?,?)", box.student, box.preferred, box.address);
const body = ["From: " + box.address, "To: researcher@example.invalid", "Subject: application",
  "Content-Type: text/plain; charset=utf-8", "", "例示大学大学院 工学研究科\n佐藤 花子 教授\nよろしくお願いします。"];
await store.ingest(box, "out", "sent", "1", 1, Buffer.from(body.join("\r\n")), Date.now(), ["a12"]);
assert.equal(store.one("SELECT kind FROM messages WHERE box=1").kind, "sent");
await worker.scan();
store.run("UPDATE boxes SET last=1, enabled=0");
await worker.scan();
store.run("UPDATE boxes SET enabled=1");
valid = false;
await worker.scan();
assert.deepEqual([inspections, calls, exports], [0, 0, 0]);
valid = true;
await worker.scan();
assert.deepEqual([inspections, calls, exports], [1, 0, 0]);
assert.match(worker.settings("s12", ["a12"])[0].status, /仅可查看/);
editable = true;
await worker.scan();
await worker.scan();
assert.deepEqual([inspections, calls, exports], [2, 1, 1]);
assert.equal(worker.settings("s12", ["a12"])[0].written, 1);
worker.close();
store.close();
console.log(
  "Drive automation OK: matching, admin defaults, pauses, restart, first sync, edit checks and deduplication.",
);
