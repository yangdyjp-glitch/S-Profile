import assert from "node:assert/strict";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { openStorage } from "../railway/storage.mjs";
import { mailStore } from "../railway/mail-store.mjs";
import { professorSync } from "../railway/professor-sync.mjs";
import { archiveBook } from "../railway/archive-book.mjs";
import { createDirectory } from "../railway/professor-directory.mjs";
import { change, snapshot } from "../railway/professor-store.mjs";
import { columns, parseCatalog } from "../railway/professor-catalog.mjs";
import { isCatalog, listCatalogBooks } from "../railway/professor-drive.mjs";

const row = [
  "示例大学",
  "理学研究科",
  "物理专攻",
  "lee@example.invalid",
  "李 明",
  "教授",
  "流体",
  "https://example.invalid/who?id=2",
  "https://example.invalid/lab",
  "一般",
  "",
];
async function xlsx(rows, head = columns) {
  const wb = new ExcelJS.Workbook();
  const tab = wb.addWorksheet("工作表1");
  tab.addRow([...head, "备注", "研究室本科生人数"]);
  for (const r of rows) tab.addRow(r);
  return wb.xlsx.writeBuffer();
}
const bad = columns.map((_, i) => row.with(i, ""));
const parsed = await parseCatalog(
  await xlsx([
    ...bad,
    row.with(3, "--"),
    row.with(8, "javascript:alert(1)"),
    row.with(7, { text: "介绍", hyperlink: row[7] }).with(10, 0),
    row.with(8, { formula: 'HYPERLINK("https://example.invalid/lab","实验室")' }),
  ]),
);
assert.equal(parsed.records.length, 2);
assert.equal(parsed.records[0].reference, row[7]);
assert.equal(parsed.records[0].extra[1].value, "0");
assert.equal(parsed.records[1].extra[1].value, "");
assert.equal(parsed.rejected.length, 11);
assert.equal(
  parsed.rejected
    .slice(0, 9)
    .map((r) => r[2])
    .join(""),
  "ABCDEFGHI",
);
assert.equal((await parseCatalog(await xlsx([row], columns.with(3, "教授姓名")))).sheets, 0);
assert(!isCatalog("甲进学部工作进程表.xlsx"));
assert(!isCatalog("甲进学部工作进程表申请校信息库.xlsx"));
assert(!isCatalog("~$甲申请校信息库.xlsx"));
const root = "catalogRoot000000000";
const files = ["甲申请校信息库", "乙 申请校信息库", "甲进学部工作进程表"].map((name, i) => ({
  name: name + ".xlsx",
  id: "file0000000000000" + i,
  version: "1",
  modifiedTime: "2026-09-0" + (i + 1),
  parents: [root],
  capabilities: { canEdit: true },
}));
const inventory = await listCatalogBooks([root], {}, async (url) =>
  Response.json(
    url.endsWith("trashed") ? { id: root, mimeType: "application/vnd.google-apps.folder" } : { files },
  ),
);
assert.equal(inventory.length, 2);
const temp = await mkdtempDisposable(join(tmpdir(), "catalog-"));
const storage = await openStorage(temp.path),
  db = storage.DB,
  store = mailStore(":memory:", Buffer.alloc(32));
const worker = professorSync(store, async () => null, {}, { manual: true });
const env = { PROFESSOR_DRIVE_ROOTS: root, PROFESSOR_IMPORT: "1", PROFESSOR_SYNC: "1" };
const admin = { role: "admin", id: "admin" },
  user = { role: "user", id: "member" };
const progress = await archiveBook({ name: "甲" });
const other = row.with(0, "另一大学");
const bytes = [await xlsx([row, ...bad]), await xlsx([row.with(9, ""), other])];
let calls = 0,
  checks = 0,
  failed = false;
const api = createDirectory(db, store, async () => ({ list: [] }), env, {
  manual: true,
  account: "test",
  auth: async (_, http, ro) => {
    assert(ro);
    return {};
  },
  list: async () => structuredClone(files),
  readProgress: async (f) => {
    assert.equal(f.id, files[2].id);
    checks++;
    return progress;
  },
  read: async (f) => {
    calls++;
    assert(isCatalog(f.name));
    if (failed) throw Error("Google Drive 请求未成功 503");
    return bytes[+f.id.at(-1)];
  },
});
try {
  store.run("INSERT INTO professor_targets(student,service,file) VALUES(?,?,?)", "st", "sv", files[2].id);
  const state = await snapshot(db);
  await change(db, state, { actor: "admin", action: "old", reason: "test", batch: "legacy" }, (s) => {
    s.people.set("old", { id: "old", edits: { note: "遗留信息" } });
    s.files.set(files[2].id, { ...files[2], student: "st", service: "sv", held: [{ name: "不应保留" }] });
    s.sources.set("o", { id: "o", file: files[2].id, professor: "old", name: "旧" });
    s.choices.set("sv", { ids: ["old"] });
  });
  assert.equal((await api.handle(user, { action: "list" }, true)).people.length, 0);
  const preview = await api.scan.start("preview", "a");
  assert(!preview.error, preview.error);
  assert.equal(preview.totals.rows, 3);
  assert.equal((await snapshot(db)).people.size, 1);
  assert.equal(checks, 0);
  const live = await api.scan.start("import", "a", preview.id);
  assert(!live.error, live.error);
  assert.equal(checks, 1);
  const now = await snapshot(db);
  assert.equal(now.people.size, 2);
  assert.equal(now.sources.size, 3);
  assert.equal(now.choices.size, 0);
  assert(now.files.get(files[2].id).mailOnly);
  assert(!now.files.get(files[2].id).held);
  assert([...now.sources.values()].every((s) => s.catalog));
  assert.equal((await api.handle(admin, { action: "report" }, true)).events.length, 0);
  await assert.rejects(api.handle(user, { action: "report" }, true), /权限/);
  await assert.rejects(
    api.handle(admin, { action: "undo", reason: "test", batch: "legacy", seq: now.seq }, false),
    /旧资料/,
  );
  const list = await api.handle(user, { action: "list" }, true);
  const person = list.people.find((p) => p.school === row[0]);
  assert.equal(person.status, "待核实");
  assert.equal(person.sourceCount, 2);
  const detail = { action: "detail", id: person.id };
  const basic = await api.handle(user, detail, true);
  assert(!basic.sources);
  assert.equal(basic.profile.extra.length, 1);
  const privileged = await api.handle(admin, detail, true);
  assert.equal(privileged.profile.extra[0].value, "");
  assert.equal(privileged.sources.length, 2);
  const repeat = await api.scan.start("sync", "system");
  assert.equal(repeat.totals.unchanged, 2);
  assert.equal(calls, 4);
  assert.equal((await snapshot(db)).seq, now.seq);
  files[0].version = "2";
  bytes[0] = await xlsx([row.with(4, "新教授").with(6, "新关键词").with(3, "new@example.invalid")]);
  failed = true;
  assert((await api.scan.start("sync", "system")).error);
  assert.equal((await snapshot(db)).people.size, 2);
  failed = false;
  assert.equal((await api.scan.start("sync", "system")).totals.people, 3);
  files[0].version = "3";
  bytes[0] = await xlsx([row.with(8, "")]);
  assert.equal((await api.scan.start("sync", "system")).totals.people, 2);
  console.log("Catalog tests passed");
} finally {
  api.close();
  worker.close();
  store.close();
  await storage.close();
  await temp.remove();
}
