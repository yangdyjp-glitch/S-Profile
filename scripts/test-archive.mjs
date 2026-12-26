import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { runInNewContext } from "node:vm";
import ExcelJS from "exceljs";
import { mailStore } from "../railway/mail-store.mjs";
import { openStorage } from "../railway/storage.mjs";
import { createMail } from "../railway/mail.mjs";
import { archiveWorker, archiveIdentity, checkDirectory } from "../railway/archive-worker.mjs";
import {
  folder,
  xlsx,
  waiting,
  placeholder,
  cohort,
  marker,
  archiveDrive,
} from "../railway/archive-drive.mjs";
import { holdBook } from "../railway/drive-auto.mjs";
import { patchBook, openTable } from "../railway/professor-sheet.mjs";

const id = (n) => "archive-example-0000000000" + n;
const root = id("root");
const dir = mkdtempSync(join(tmpdir(), "archive-"));
const storage = await openStorage(dir),
  key = randomBytes(32);
const db = storage.DB;
const exec = (sql, ...params) =>
  db
    .prepare(sql)
    .bind(...params)
    .run();
const query = async (sql, ...params) =>
  (
    await db
      .prepare(sql)
      .bind(...params)
      .all()
  ).results;
const nodes = new Map(),
  content = new Map();
let writes = 0,
  interrupt = false,
  requests = 0;
function add(key, title, parent, mimeType = folder) {
  nodes.set(key, {
    id: key,
    title,
    mimeType,
    version: "1",
    etag: "v1",
    owners: [{ permissionId: "owner" }],
    permissions: [
      { id: "owner", type: "user" },
      { id: "agent", type: "user" },
    ],
    capabilities: { canEdit: true },
    parents: parent ? [{ id: parent }] : [],
  });
}
add(root, "学生档案");
add(id("empty"), "318 旧档案", root);
add(id("prior"), "316其他", root);
function slot(n) {
  const parent = id("p" + n),
    child = id("c" + n),
    file = id("f" + n);
  add(parent, waiting, root);
  add(child, cohort, parent);
  add(file, placeholder, child, xlsx);
  content.set(file, Buffer.from(marker(parent, child)));
  return { parent, child, file };
}
const first = slot(1);
const api = archiveDrive({}, async (uri, params) => {
  requests++;
  const url = new URL(uri);
  if (url.pathname === "/drive/v3/files") {
    const parent = url.searchParams.get("q").split("'")[1];
    return Response.json({
      files: [...nodes.values()]
        .filter((n) => n.parents[0]?.id === parent)
        .map((f) => ({ id: f.id, name: f.title, parents: [parent], mimeType: f.mimeType })),
    });
  }
  const item = nodes.get(url.pathname.split("/").at(-1));
  assert(item);
  if (params.method) assert.equal(params.headers["If-Match"], item.etag);
  if (params.method === "PATCH" || params.method === "PUT") {
    assert.notEqual(item.id, root);
    item.version = String(Number(item.version) + 1);
    item.etag = "v" + item.version;
    if (params.method === "PATCH") item.title = JSON.parse(params.body).title;
    else {
      assert.equal(params.headers["Content-Type"], xlsx);
      writes++;
      content.set(item.id, params.body);
      if (interrupt) {
        interrupt = false;
        throw Error("lost response");
      }
    }
    return Response.json({ id: item.id });
  }
  if (url.searchParams.get("alt") === "media") {
    if (params.headers["If-Match"]) return new Response(null, { status: 412 });
    return new Response(content.get(item.id), { headers: { ETag: "media-" + item.etag } });
  }
  return Response.json({ ...item, fileSize: content.get(item.id)?.length });
});
const original = await api.meta(first.file);
assert.deepEqual(await api.read(original), content.get(first.file));
for (const change of [{ version: "stale" }, { etag: "stale" }, { fileSize: original.fileSize + 1 }])
  await assert.rejects(api.read({ ...original, ...change }), /读取期间发生变化/);
assert.equal(writes, 0);
const adapters = {
  archive: api,
  manual: true,
  auth: async () => ({}),
  list: async () => [],
  archiveQuery: query,
  directoryFiles: async () => [],
  inspect: async (file) => {
    const book = await openTable(content.get(file));
    const { title, version } = nodes.get(file);
    return { title, version, editable: true, blankTitle: book.blankTitle };
  },
};
const env = {
  PROFESSOR_DRIVE_ROOTS: root,
  MAIL_GOOGLE_SERVICE_ACCOUNT: JSON.stringify({ client_email: "fake@example.invalid" }),
};
const app = createMail(dir, key, db, undefined, { env, adapters });
async function call(path, body, role = "admin", expected = 200) {
  const req = new Request("https://example.invalid/api/mail/" + path, { method: body ? "POST" : "GET" });
  const response = await app.handle(req, { role, id: "admin" }, async () => body);
  const data = await response.json();
  assert.equal(response.status, expected, JSON.stringify(data));
  return data;
}
async function create(n, name, other = {}) {
  const sid = "s" + n,
    aid = "a" + n;
  const data = JSON.stringify({
    phase: "progress",
    targets: ["2028-04"],
    major: "=test",
    notes: "not-for-export",
    ...other,
  });
  await exec("INSERT INTO students VALUES(?,?,1,'',?)", sid, JSON.stringify({ name, location: "日本" }), sid);
  await exec(
    "INSERT INTO services(id,data,version,updated_at,student_id) VALUES(?,?,1,'',?)",
    aid,
    data,
    sid,
  );
  await exec(
    "INSERT INTO revisions(entity,entity_id,student_id,service_id,version,action,actor,actor_id,at,before,after) VALUES('services',?,?,?,1,?,'tester','1','',NULL,?)",
    aid,
    sid,
    aid,
    other.serviceType === "teaching" ? "建立授课服务" : "建立服务 · 进行中",
    data,
  );
}
await create(1, "历史样例");
const init = await call("drive");
assert(!init.archive.active);
const { scope } = init.archive;
await call("archive", undefined, "teacher", 403);
await call("archive", { scope, action: "on", confirm: true }, "teacher", 403);
await call("archive", { scope, action: "on", confirm: true }, "admin", 422);
await call("drive", { scope: init.auto.scope, batch: init.auto.batch, action: "write-on", confirm: true });
await call("archive", { scope, action: "on", confirm: false }, "admin", 422);
const script = (await call("archive", { scope, action: "script" })).script;
const triggers = [],
  prepared = [];
let locked = false,
  present = false;
const ownerRoot = {
  isTrashed: () => false,
  getName: () => "学生档案",
  getFoldersByName: (title) => {
    assert.equal(title, waiting);
    return { hasNext: () => present };
  },
  createFolder(title) {
    assert(locked && !present);
    assert.equal(title, waiting);
    present = true;
    return {
      getId: () => first.parent,
      createFolder(sub) {
        assert.equal(sub, cohort);
        return { getId: () => first.child, createFile: (blob) => prepared.push(blob) };
      },
    };
  },
};
const mockOwner = {
  DriveApp: {
    getFolderById: (key) => {
      assert.equal(key, root);
      return ownerRoot;
    },
  },
  Utilities: { newBlob: (...args) => args },
  LockService: {
    getScriptLock: () => ({ tryLock: () => (locked = true), releaseLock: () => (locked = false) }),
  },
  ScriptApp: {
    getProjectTriggers: () => triggers,
    newTrigger: (fn) => ({
      timeBased: () => ({
        everyMinutes: (n) => {
          assert.equal(n, 5);
          return { create: () => triggers.push({ getHandlerFunction: () => fn }) };
        },
      }),
    }),
  },
};
runInNewContext(script + "\ninstall();install();prepareArchive();", mockOwner);
assert(!locked);
assert.equal(triggers.length, 1);
assert.deepEqual(prepared, [[marker(first.parent, first.child), xlsx, placeholder]]);
present = false;
runInNewContext(script + "\nprepareArchive();prepareArchive();", mockOwner);
assert.equal(prepared.length, 2);
assert.equal((await call("archive", { scope, action: "check" })).max, 318);
assert.equal(writes, 0);
nodes.get(first.child).permissions.push({ id: "extra", type: "user" });
await call("archive", { scope, action: "check" }, "admin", 422);
await call("archive", { scope, action: "on", confirm: true }, "admin", 422);
assert(!(await call("archive")).active);
nodes.get(first.child).permissions.pop();
const markerBytes = content.get(first.file);
content.set(first.file, Buffer.from("not a placeholder"));
await call("archive", { scope, action: "on", confirm: true }, "admin", 422);
assert.equal(writes, 0);
content.set(first.file, markerBytes);
interrupt = true;
await call("archive", { scope, action: "on", confirm: true }, "admin", 422);
assert(!(await call("archive")).active);
assert.equal(writes, 1);
const blank = new ExcelJS.Workbook();
await blank.xlsx.load(content.get(first.file));
assert.deepEqual(
  blank.worksheets.map((s) => s.name),
  ["学生信息", "邮件发送情况", "邮箱"],
);
for (const row of [3, 4, 5, 6, 7]) {
  for (const col of ["B", "D"]) assert.equal(blank.getWorksheet("学生信息").getCell(col + row).value, null);
}
const preflight = content.get(first.file);
content.set(first.file, Buffer.from("manual edit during preflight"));
await call("archive", { scope, action: "on", confirm: true }, "admin", 422);
assert(!(await call("archive")).active);
content.set(first.file, preflight);
assert.equal((await call("archive", { scope, action: "on", confirm: true })).max, 318);
assert.equal(writes, 1);
assert.equal((await call("archive", { scope, action: "check" })).ready, true);
assert((await call("archive")).active);
// Count actual student-file writes separately from the first, blank-only check.
writes = 0;
for (let i = 0; i < 20 && (await call("archive")).busy; i++) await wait(10);
assert.equal((await call("archive")).pending, 0);
app.close();
await create(2, "授课样例", { serviceType: "teaching" });
await create(3, "合格样例");
await exec("INSERT INTO applications VALUES('pass',?,1,'','a3')", JSON.stringify({ admitted: true }));
await create(4, "已结单样例", { phase: "completed" });
await create(5, "新生样例", { targets: ["2028-04", "2028-10"] });
const store = mailStore(join(dir, "application-mail.sqlite"), key);
const roster = async () =>
  (
    await query(`SELECT s.id AS service,s.student_id AS student,s.data AS data,st.data AS person
    FROM services s JOIN students st ON st.id=s.student_id WHERE s.id<>'a3'`)
  )
    .map((row) => ({ ...row, ...JSON.parse(row.data), ...JSON.parse(row.person), history: 1 }))
    .filter((r) => r.phase === "progress" && r.serviceType !== "teaching");
function createWorker() {
  return archiveWorker({
    store,
    root,
    account: "mock",
    roster,
    query,
    adapters,
    available: true,
    writeDefault: () => true,
    bind: (row, file) => holdBook(store, "system", row, { file, issues: [] }, false, "auto", true),
  });
}
let worker = createWorker();
try {
  interrupt = true;
  await Promise.all([worker.tick(), worker.tick()]);
  assert.equal(writes, 1, JSON.stringify(worker.status(await roster())));
  assert.equal(store.one("SELECT COUNT(*) n FROM archive_tasks").n, 1);
  assert.equal(store.one("SELECT COUNT(*) n FROM professor_targets").n, 0);
  worker.close();
  worker = createWorker();
  await worker.tick();
  const report = worker.status(await roster());
  assert.equal(report.total, 1, JSON.stringify(report));
  assert.equal(report.pending, 0);
  assert.equal(writes, 1);
  assert.equal(nodes.get(first.parent).title, "319 新生样例");
  assert.equal(nodes.get(first.child).title, "新生样例（2028年4月 2028年10月）");
  assert.equal(nodes.get(first.file).title, "新生样例 进学部工作进程表.xlsx");
  assert.equal(
    store.one("SELECT file FROM professor_targets WHERE service='a5' AND enabled=1").file,
    first.file,
  );
  assert.equal(store.one("SELECT COUNT(*) n FROM boxes").n, 0);
  const bytes = content.get(first.file);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);
  const info = workbook.getWorksheet("学生信息");
  assert.deepEqual(
    workbook.worksheets.map((s) => s.name),
    ["学生信息", "邮件发送情况", "邮箱"],
  );
  assert(!JSON.stringify(workbook.model).includes("申请学校出愿情况"));
  assert.equal(info.getCell("B3").value, "319");
  assert.equal(info.getCell("D3").value, "新生样例");
  assert.equal(info.getCell("B5").value, "=test");
  assert(!info.getCell("B5").formula);
  assert(!JSON.stringify(workbook.model).includes("not-for-export"));
  const patched = await patchBook(bytes, {
    name: "例示教授",
    school: "例示大学",
    email: "demo@example.invalid",
    replies: [],
  });
  assert.equal(patched.row, 3);
  assert.equal(patched.emailColumn, "H");
  const emailSheet = await openTable(patched.output);
  assert.equal(emailSheet.rows.get(3).cells.H.value, "demo@example.invalid");
  await worker.tick();
  assert.equal(writes, 1);
  assert.throws(() => archiveIdentity({ history: 2, name: "同名学生", targets: ["2027-04"] }), /同名/);
  assert.throws(() => archiveIdentity({ history: 1, name: "学生示例", targets: [] }), /批次/);
  assert.throws(() => checkDirectory([{ name: "318 旧档案", mimeType: folder }], "旧档案", null), /同名/);
  assert.equal(checkDirectory([{ name: "⭐３２０ 其他", mimeType: folder }], "新生样例", null), 320);
  await create(6, "旧档案");
  await worker.tick();
  assert.match(worker.status(await roster()).rows[0].issue, /同名/);
  await create(7, "第二示例");
  await worker.tick();
  assert.equal(writes, 1);
  const second = slot(2);
  interrupt = true;
  await worker.tick();
  assert.equal(writes, 2);
  content.set(second.file, Buffer.from("a manual edit"));
  await worker.tick();
  assert.equal(writes, 2);
  assert.match(worker.status(await roster()).rows.find((r) => r.name === "第二示例").issue, /原表内容已改变/);
  assert.equal(store.one("SELECT COUNT(*) n FROM professor_targets").n, 1);
  await worker.control("admin", { scope, action: "off", confirm: true });
  const before = requests;
  await create(8, "暂停期间");
  await worker.tick();
  assert.equal(requests, before);
  assert(!store.one("SELECT 1 FROM archive_tasks WHERE service='a8'"));
  console.log(
    "Archive OK: admin controls, cutoff, scope, no prior-file writes, replay, workbook, numbering and edit conflicts.",
  );
} finally {
  worker.close();
  store.close();
  await storage.close();
}
