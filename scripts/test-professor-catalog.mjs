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
import { brotliCompressSync } from "node:zlib";
import { digest } from "../railway/professor-ai.mjs";
import { columns, parseCatalog, catalogEmail } from "../railway/professor-catalog.mjs";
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
const bad = [0, 1, 3, 4].map((i) => row.with(i, ""));
const parsed = await parseCatalog(
  await xlsx([
    ...bad,
    row.with(3, "--"),
    row.with(8, "javascript:alert(1)"),
    row.with(7, { text: "介绍", hyperlink: row[7] }).with(10, 0),
    row.with(8, { formula: 'HYPERLINK("https://example.invalid/lab","实验室")' }),
  ]),
);
assert.equal(parsed.records.length, 3);
assert.equal(parsed.records[0].lab, "");
assert.equal(parsed.records[1].reference, row[7]);
assert.equal(parsed.records[1].extra[1].value, "0");
assert.equal(parsed.records[2].extra[1].value, "");
assert.equal(parsed.rejected.length, 5);
assert.equal(
  parsed.rejected
    .slice(0, 4)
    .map((r) => r[2])
    .join(""),
  "ABDE",
);
const four = await parseCatalog(
  await xlsx([["李明", "理学研究科", row[3], "示例大学"]], ["教授姓名", "所属研究科", "教授邮箱", "大学"]),
);
assert.equal(four.records.length, 1);
assert.equal(
  four.records[0].major +
    four.records[0].title +
    four.records[0].lab +
    four.records[0].reference +
    four.records[0].keywords,
  "",
);
const historic = [
  "大学",
  "所属学院",
  "所属专攻",
  "研究室名",
  "研究室",
  "教授姓名",
  "教授读音",
  "教授联系邮件",
  "教授职称",
  "教授性别",
  "研究方向1",
  "研究方向2",
  "研究方向3",
  "研究方向4",
  "研究室官网链接",
];
const legacyRow = [
  "京都大学",
  "工学研究科",
  "",
  "实验室",
  "",
  "李 明",
  "",
  row[3],
  "",
  "",
  "机器学习",
  "网络",
  "",
  "",
  row[8],
];
const legacy = await parseCatalog(
  await xlsx(
    [
      legacyRow,
      legacyRow.with(7, { text: "邮件", hyperlink: "mailto:" + row[3] }),
      legacyRow.with(7, ""),
      legacyRow.with(7, "https://example.org"),
      legacyRow.with(7, "lee [at] example [dot] invalid"),
    ],
    historic,
  ),
);
assert.equal(legacy.records.length, 3);
assert.equal(legacy.records[0].email, row[3]);
assert.equal(legacy.records[0].keywords, "机器学习、网络");
assert.equal(legacy.records[0].reference, "");
assert.equal(legacy.layouts[0].cols[3], "H");
assert.equal(legacy.layouts[0].cols[4], "F");
const missingEmail = await parseCatalog(
  await xlsx([[row[0], row[1], row[4], row[3]]], ["学校", "研究科", "教授姓名", "学生邮箱"]),
);
assert.equal(missingEmail.records.length, 0);
assert.equal(missingEmail.rejected[0][2], "D");
assert.equal(catalogEmail("lee（at）example．invalid"), row[3]);
assert.equal(catalogEmail("lee★example.invalid"), row[3]);
assert.equal(catalogEmail("lee★"), "");
assert.equal(
  (
    await parseCatalog(
      await xlsx(
        [
          ["Example University", "Engineering", "Lee", "", "", "aa@example.edu"],
          ["Example University", "Mathematics", "Wu", "", "", "bb@example.edu"],
        ],
        ["大学", "所属学院", "教授姓名", "", "", ""],
      ),
    )
  ).records.length,
  2,
);
assert.equal(catalogEmail("lee@a.edu; test@example.com"), "");
assert.equal(catalogEmail("学生邮箱 " + row[3]), "");
assert.equal(catalogEmail("https://example.invalid/hello@x.edu"), "");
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
  assert.equal(checks, 0, "目录刷新不得读取个人工作簿");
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
  bytes[0] = await xlsx([row.with(3, "")]);
  assert.equal((await api.scan.start("sync", "system")).totals.people, 2);
  files[0].version = "4";
  bytes[0] = await xlsx([row.with(9, "")]);
  const duplicated = await api.scan.start("sync", "system");
  assert.equal(duplicated.totals.rows, 3);
  assert.equal(duplicated.totals.people, 2);
  const restored = await api.handle(admin, detail, true);
  assert.equal(restored.sources.length, 2);
  assert.equal(restored.profile.sourceCount, 2);
  const rerun = await api.scan.start("sync", "system");
  assert.equal(rerun.totals.unchanged, 2);
  assert.equal(rerun.totals.rows, 3);
  assert.equal((await api.handle(admin, detail, true)).seq, restored.seq);
  const values = [...row.slice(0, 9), "水文学", "研究室甲"];
  const source = [1, 2, values, values[0], "https://example.invalid/official"];
  const newSource = [2, 9, values.with(4, "王 乙").with(3, "other@example.invalid"), values[0], ""];
  const seed = (records) => {
    const bytes = brotliCompressSync(JSON.stringify({ date: "2026-12-28", records })).toString("base64");
    env.PROFESSOR_HISTORY_DIGEST = digest(bytes);
    env.PROFESSOR_HISTORY_COUNT = "1";
    env.PROFESSOR_HISTORY_PART_0 = bytes;
  };
  seed([source, newSource]);
  const joined = await api.scan.start("sync", "system");
  assert.equal(joined.error, undefined);
  assert.equal(joined.totals.rows, 5);
  assert.equal(joined.totals.people, 3);
  const before = await api.handle(user, detail, true);
  assert.equal(before.profile.reviewDate, "2026-12-28");
  assert.equal(before.profile.reviewUrl, source[4]);
  assert.equal(before.profile.field, "水文学");
  assert.equal(before.profile.until, "");
  assert.equal(before.profile.verifiedAt, null);
  assert.equal(before.profile.status, "待核实");
  assert.equal((await api.scan.start("sync", "system")).totals.people, 3);
  seed([[1, 3, values.with(1, ""), values[0], ""]]);
  assert((await api.scan.start("sync", "system")).error);
  assert.equal((await snapshot(db)).seq, before.seq);
  delete env.PROFESSOR_HISTORY_DIGEST;
  delete env.PROFESSOR_HISTORY_COUNT;
  delete env.PROFESSOR_HISTORY_PART_0;
  assert.equal((await api.scan.start("sync", "system")).totals.rows, 5);
  assert.equal((await snapshot(db)).seq, before.seq);
  const preview2 = await api.scan.start("preview", "admin");
  assert.equal(preview2.totals.people, 3);
  assert.equal((await api.scan.start("import", "admin", preview2.id)).totals.rows, 5);
  assert.equal((await api.handle(user, detail, true)).profile.reviewDate, "2026-12-28");
  // A duplicate filename must not affect exclusions. Never download a retired workbook.
  const excluded = { ...files[0], id: "retired00000000003" };
  files.push(excluded);
  env.PROFESSOR_CATALOG_EXCLUDED_IDS = excluded.id;
  const reads = calls;
  const filtered = await api.scan.start("preview", "admin");
  assert.equal(filtered.totals.driveFiles, 2);
  assert.equal(filtered.totals.failed, 0);
  assert.equal(calls, reads + 2);
  assert.equal((await api.scan.start("import", "admin", filtered.id)).totals.rows, 5);
  excluded.version = "2";
  const sync = await api.scan.start("sync", "system");
  assert.equal(sync.totals.rows, 5);
  assert.equal(sync.totals.people, 3);
  assert(!sync.files.some(f => f.id === excluded.id));
  assert(sync.files.some(f => f.id === files[0].id));
  assert.equal(calls, reads + 4);
  env.PROFESSOR_CATALOG_EXCLUDED_IDS = files[0].id;
  assert.match((await api.scan.start("sync", "system")).error, /已入库/);
  assert.equal((await snapshot(db)).people.size, 3);
  console.log("Catalog tests passed");
} finally {
  api.close();
  worker.close();
  store.close();
  await storage.close();
  await temp.remove();
}
