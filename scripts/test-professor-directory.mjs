import assert from "node:assert/strict";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { openStorage } from "../railway/storage.mjs";
import { mailStore } from "../railway/mail-store.mjs";
import { professorSync } from "../railway/professor-sync.mjs";
import { patchBook } from "../railway/professor-sheet.mjs";
import { parseProgressBook, identify, emailOf } from "../railway/professor-records.mjs";
import { listProgressBooks, readProgressBook } from "../railway/professor-drive.mjs";
import { createDirectory, extractResearch } from "../railway/professor-directory.mjs";
import { snapshot, directory, change } from "../railway/professor-store.mjs";
import { scanner } from "../railway/professor-scan.mjs";

const example = [
  "",
  "示例大学",
  "工学部",
  "田中 太郎",
  { text: "网站", hyperlink: "https://example.invalid/lab/" },
  "",
  "私人信息",
];
const email = "Tanaka@example.invalid";
const reply = "【回信 2025-10-20 10:00:00 #31】\n回信原文、很高兴收到你的来信。";
async function book(rows, edit = () => {}, legacy = false) {
  const w = new ExcelJS.Workbook();
  w.addWorksheet("验证信息").getCell("B7").value = "不允许访问";
  const s = w.addWorksheet("邮件发送情况");
  s.mergeCells("A1:G1");
  s.getCell("A1").value = "邮件发送情况一览";
  s.addRow([
    "教授退休说明",
    "学校",
    "所属学院",
    "教授姓名",
    "研究室官网",
    "教授回信",
    "备注",
    ...(legacy ? [] : ["教授邮箱"]),
  ]);
  rows.forEach((r) => s.addRow(r));
  edit(s, w);
  return Buffer.from(await w.xlsx.writeBuffer());
}
const original = await book([example], undefined, true),
  copy = Buffer.from(original);
const before = await parseProgressBook(original);
assert.deepEqual(before.missing, ["教授邮箱"]);
assert.deepEqual(original, copy);
assert.equal(before.records[0].lab, "https://example.invalid/lab/");
assert.equal(before.records[0].contacted, false);
assert(!JSON.stringify(before).includes("私人信息"));
const data = {
  school: example[1],
  name: example[3],
  faculty: example[2],
  test: false,
  email,
  replies: [{ body: "回复", time: "2026-10-20 12:12:33 #1" }],
};
const updated = await patchBook(original, data);
assert.equal(updated.emailColumn, "H");
const checked = new ExcelJS.Workbook();
await checked.xlsx.load(updated.output);
const sheet = checked.getWorksheet("邮件发送情况");
assert.equal(sheet.getCell("H2").text, "教授邮箱");
assert.equal(sheet.getCell("H3").text, email);
assert.equal(sheet.getCell("G3").text, example[6]);
assert.equal(checked.worksheets[0].getCell("B7").text, "不允许访问");
assert.equal((await patchBook(updated.output, data)).output, undefined);
const other = await patchBook(await book([], (s) => (s.getCell("J2").value = "教授邮箱"), true), data);
assert.equal(other.emailColumn, "J");
assert.equal((await parseProgressBook(other.output)).records[0].email, email);
for (const edit of [
  (s) => (s.getCell("H5").value = "其他用途"),
  (s) => s.mergeCells("H2:I2"),
  (s) => (s.getCell("H3").value = { formula: "2+2", result: 4 }),
  (s) => (s.getCell("H3").value = "manual@example.invalid"),
]) {
  const r = await patchBook(await book([example], edit, true), { ...data, replies: [] });
  assert(r.emailIssue);
  assert(!r.output);
}
await assert.rejects(parseProgressBook(await book([], (s) => (s.getCell("J2").value = "教授邮箱"))), /冲突/);
await assert.rejects(parseProgressBook(await book([], (_, w) => w.addWorksheet("邮件发送记录"))), /多个/);
const history = await parseProgressBook(
  await book([
    ["即将退休", ...example.slice(1, 5), "自动回复"],
    ["已退休", ...example.slice(1, 5), "退信"],
    ["", ...example.slice(1, 5), "未回复"],
    ["", ...example.slice(1, 5), "", "已发邮件"],
    ["", ...example.slice(1, 5), reply, "TEST"],
    ["", ...example.slice(1, 5), reply, "测试记录"],
  ]),
);
assert.equal(history.excluded, 2);
assert.deepEqual(
  history.records.map((r) => r.replied),
  [false, false, false, false],
);
assert.equal(history.records[3].contacted, true);
assert.deepEqual(
  history.records.slice(0, 2).map((s) => s.restriction),
  ["待核实", "停止联系"],
);
assert.equal(emailOf(" A+B@EXAMPLE.invalid "), "A+B@example.invalid");
const one = { ...before.records[0], professor: "p", email };
assert.equal(identify({ ...one, email: "" }, [one]).id, "p");
for (const change of [
  { school: "异校" },
  { email: "info@demo.invalid" },
  { email: "different@demo.invalid" },
  { email: "", lab: "" },
])
  assert.equal(identify({ ...one, ...change }, [one]).id, undefined);

const root = "mockRoot000000000001",
  folder = "mockSubFolder00000001";
const f = {
  id: "file0000000000000000001",
  name: "甲 进学部工作进程表.xlsx",
  size: original.length,
  parents: [folder],
  version: "1",
  mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  capabilities: { canEdit: false },
};
const drive = async (url, opt) => {
  assert(!opt.method || opt.method === "GET");
  const u = new URL(url),
    q = u.searchParams.get("q");
  if (u.pathname.endsWith(root))
    return Response.json({ id: root, mimeType: "application/vnd.google-apps.folder" });
  if (q?.includes(root))
    return Response.json({
      files: [{ id: folder, mimeType: "application/vnd.google-apps.folder", parents: [root] }],
    });
  if (q?.includes(folder) && !u.searchParams.has("pageToken"))
    return Response.json({ files: [], nextPageToken: "2" });
  if (q) return Response.json({ files: [f, { ...f, id: "other-file-000001", name: "不相关文件.xlsx" }] });
  return u.searchParams.has("alt") ? new Response(original) : Response.json(f);
};
const files = await listProgressBooks([root], {}, drive);
assert.equal(files.length, 1);
assert.deepEqual(await readProgressBook(files[0], {}, drive), original);
await assert.rejects(readProgressBook({ ...files[0], version: "0" }, {}, drive), /版本/);

const temp = await mkdtempDisposable(join(tmpdir(), "directory-"));
if (process.env.PROFESSOR_TEST_PG_URL) {
  const url = new URL(process.env.PROFESSOR_TEST_PG_URL);
  assert(url.hostname === "127.0.0.1" && url.pathname.startsWith("/sprofile_test_"));
}
const storage = await openStorage(temp.path, process.env.PROFESSOR_TEST_PG_URL);
const db = storage.DB,
  store = mailStore(":memory:", Buffer.alloc(32));
const worker = professorSync(store, async () => null, {}, { manual: true });
const admin = { id: "a", role: "admin" },
  member = { id: "u", role: "user" };
const env = { PROFESSOR_DRIVE_ROOTS: root, PROFESSOR_IMPORT: "1", PROFESSOR_RECOMMEND: "1" };
const demo = [1, 2, 3, 4].map((n, i) => ({
  ...f,
  id: "file000000000000000000" + n,
  name: ["甲", "乙", "丙", "丁"][i] + "进学部工作进程表.xlsx",
}));
let reads = 0;
const fixture = new Map([
  [
    demo[0].id,
    await book([
      [...example.slice(0, 5), reply, example[6], email],
      ["已退休", "示例大学", "", "退休教授", "", "", "", "retired@example.invalid"],
    ]),
  ],
  [demo[1].id, await book([[...example.slice(0, 6), "已发邮件", email]])],
  [demo[2].id, original],
  [demo[3].id, await book([["", "另一大学", "", "田中 太郎", "", "", "", email]])],
]);
const adapters = { scanner,
  manual: true,
  account: "mock",
  auth: async (_a, _http, readonly) => {
    assert(readonly);
    return {};
  },
  list: async () => demo,
  read: async (file) => {
    reads++;
    return fixture.get(file.id);
  },
};
const scan = scanner(db, store, env, adapters);
const scope = async (actor, student) => ({
  list: actor === admin ? [{ id: "v5", student, major: "机器人", targets: ["2027-04"] }] : [],
});
const api = createDirectory(db, store, scope, env, adapters);
const act = async (action, input = {}) =>
  api.handle(admin, { action, seq: (await snapshot(db)).seq, reason: "公开来源核实", ...input }, false);
try {
  // The PostgreSQL suite also contains the earlier HTTP and CRM fixtures.
  const baseline = scanner(db, store, env, { ...adapters, list: async () => [] });
  const existing = (await baseline.start("preview","a")).totals.activeStudents;
  baseline.close();
  for (let n = 1; n <= 5; n++) {
    const student = "s" + n,
      service = "v" + n;
    await db
      .prepare("INSERT INTO students(id,data,version,updated_at,identity) VALUES(?,?,1,'',?)")
      .bind(student, JSON.stringify({ name: ["甲", "乙", "丙", "丁", "戊"][n - 1] }), student)
      .run();
    await db
      .prepare("INSERT INTO services(id,student_id,data,version,updated_at) VALUES(?,?,?,1,'')")
      .bind(service, student, JSON.stringify({ phase: n === 1 ? "completed" : "progress" }))
      .run();
    if (n <= 4)
      store.run(
        "INSERT INTO professor_targets(student,service,file) VALUES(?,?,?)",
        student,
        service,
        demo[n - 1].id,
      );
  }
  store.run("INSERT INTO boxes(id,student,address) VALUES(1,'s1','one@example.invalid')");
  const c = store.contact("s1", "v1", email, one);
  store.contact("s1", "v1", "unlisted@example.invalid", { name: "外部教授" });
  for (const [i, kind] of ["sent", "sent", "sent", "reply", "reply", "bounce", "auto", "review"].entries()) {
    store.run(
      "INSERT INTO messages(id,box,dir,hash,at,kind,service,sender,subject) VALUES(?,1,?,?,?,?,'v1',?,'hello')",
      i + 1,
      kind === "sent" ? "out" : "in",
      "hash" + i,
      1761000000000 + i,
      kind,
      email,
    );
    store.run("INSERT INTO links VALUES(?,?)", i + 1, c.id);
  }
  const locked = scanner(db, store, { PROFESSOR_DRIVE_ROOTS: root }, adapters);
  await assert.rejects(locked.start("import", "a"), /未开放/);
  const trial = await scan.start("preview", "a");
  assert.equal(trial.totals.readable, 4);
  assert.equal(trial.totals.rows, 5);
  assert.equal(trial.totals.readOnly, 4);
  assert.equal(trial.totals.activeStudents, existing + 4);
  assert.equal(trial.totals.activeReadable, 3);
  assert.equal(trial.totals.activeEditable, 0);
  assert.equal((await snapshot(db)).people.size, 0);
  assert(!JSON.stringify(trial).includes("回信原文"));
  assert.equal(trial.nameReview.groups.length, trial.totals.sameNameDifferentSchool);
  assert.equal(trial.nameReview.groups.length, 1);
  assert.equal(trial.nameReview.totals.rows, 4);
  assert(!JSON.stringify(trial.nameReview).includes("@"));
  assert(!JSON.stringify(trial.totals).includes("田中"));
  assert(!JSON.stringify(trial.nameReview).includes("私人信息"));
  const first = await scan.start("import", "a", trial.id);
  assert.equal(first.totals.imported, 4);
  const all = async () => directory(await snapshot(db), store);
  let list = await all();
  assert.equal(list.length, 3);
  const p = list.find((x) => x.profile.contacts === 2);
  assert(p);
  assert.equal(p.profile.replies, 1);
  assert.equal(p.profile.rate, 0.5);
  assert.equal(p.profile.sentCount, 3);
  assert.equal(p.profile.replyCount, 2);
  assert.equal(p.profile.offers, null);
  assert.equal(list.find((x) => x.profile.school === "另一大学").profile.status, "待核实");
  const id = p.profile.id,
    source = p.sources.find((s) => s.student === "s1").id;
  assert.equal((await scan.start("sync", "a")).totals.unchanged, 4);
  assert.equal(reads, 8);
  demo[0].version = "2";
  fixture.set(
    demo[0].id,
    await book([
      ["已退休", "示例大学", "", "退休教授", "", "", "", "retired@example.invalid"],
      [...example.slice(0, 5), reply, "备注有修改", email],
    ]),
  );
  await scan.start("sync", "a");
  assert.equal(reads, 9);
  const state = await snapshot(db);
  assert.equal(state.sources.get(source).row, 4);
  assert.equal(state.sources.get(source).professor, id);
  assert.equal(state.people.size, 3);
  const publicData = await api.handle(member, { action: "detail", id }, true);
  assert(!publicData.sources);
  assert(!JSON.stringify(publicData).includes("回信原文"));
  assert(!JSON.stringify(publicData).includes("私人信息"));
  await assert.rejects(api.handle(member, { action: "report" }, true), /权限/);
  await assert.rejects(api.handle(member, { action: "edit", id }, false), /权限/);
  const restricted = createDirectory(db, store, scope, {
    ...env, PROFESSOR_REVIEWERS: "u,supervisor", PROFESSOR_RESEARCH_AI: "1",
  }, adapters);
  for (const actor of [member, { role: "user", id: "supervisor", isAcademicSupervisor: true }]) {
    const read = await restricted.handle(actor, { action: "list" }, true);
    assert(!read.manager && !read.recommend && !read.ai && read.people.length === 3);
    assert(!(await restricted.handle(actor, { action: "detail", id }, true)).sources);
    assert(!(await restricted.handle(actor, { action: "capabilities", student: "s5" }, true)).recommend);
    for (const action of ["report", "recommend", "preview", "import", "save", "edit", "bind",
      "split", "merge", "undo", "research", "promise", "unknown"]) {
      for (const get of [true, false]) await assert.rejects(
        restricted.handle(actor, { action, id, student: "s5", service: "v5" }, get), { publicStatus: 403 });
    }
  }
  assert((await restricted.handle(admin, { action: "list" }, true)).manager);
  restricted.close();
  await act("promise", { id, source, value: true });
  await act("edit", { id, values: { keywords: "机器人、感知", status: "可联系" } });
  const rec = (student) => api.handle(admin, { action: "recommend", student, service: "v5" }, true);
  const suggestions = await rec("s5");
  assert.equal(suggestions.candidates.length, 1);
  assert.equal(suggestions.candidates[0].offers, 1);
  assert.equal((await rec("s1")).contacted.length, 1);
  await act("save", { student: "s5", service: "v5", ids: [id] });
  assert.equal((await rec("s5")).favorites.length, 1);
  assert.equal((await rec("s5")).candidates[0].contacts, 2);
  assert.equal(store.one("SELECT count(*) n FROM messages").n, 8);
  await act("edit", { id, values: { status: "暂停联系", until: "2099-04-01", batch: "2027-04" } });
  assert.equal((await rec("s5")).candidates.length, 0);
  const other = list.find((x) => x.profile.school === "另一大学").profile.id;
  await act("merge", { id, from: other });
  assert.equal((await all()).length, 2);
  const batch = (await db.prepare("SELECT batch FROM professor_events WHERE action='merge'").first()).batch;
  await act("undo", { batch });
  assert.equal((await all()).length, 3);
  await act("split", { id, source });
  assert.equal((await all()).length, 4);
  assert.equal((await all()).find((p) => p.profile.id === id).profile.replies, 0);
  await assert.rejects(
    change(db, state, { actor: "old", action: "edit", reason: "late" }, (s) =>
      s.people.set(id, { id, verified: true }),
    ),
    /刷新/,
  );
  demo.shift();
  await scan.start("sync", "a");
  assert((await snapshot(db)).files.get(f.id).issue);
  const ai = await extractResearch("示例大学田中太郎 · 机器人", "田中 太郎", "示例大学", "fake", async () =>
    Response.json({
      status: "completed",
      output: [
        { content: [{ type: "output_text", text: JSON.stringify({ field: "机器人", keywords: "虚构" }) }] },
      ],
    }),
  );
  assert.deepEqual(ai, { field: "机器人" });
  const previewEnv = { PROFESSOR_DRIVE_ROOTS: root, PROFESSOR_PREVIEW_ONCE: "dry-run" };
  const startup = () => scanner(db, store, previewEnv, { ...adapters, manual:false });
  const seq = (await snapshot(db)).seq;
  const initial = startup();
  await initial.ready;
  assert.equal((await initial.latest()).mode,"preview");
  const readsAfter = reads;
  initial.close();
  const restarted = startup();
  await restarted.ready;
  assert.equal(reads,readsAfter);
  assert.equal((await snapshot(db)).seq,seq);
  restarted.close();
  console.log(
    "Professor directory OK: protected workbook, dry run, pagination, evidence, statistics, permissions, replay, edits, merge, split, undo, recommendations, stale sources.",
  );
} finally {
  api.close();
  worker.close();
  store.close();
  await storage.close();
  await temp.remove();
}
