import assert from "node:assert/strict";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { openStorage } from "../railway/storage.mjs";
import { scanner } from "../railway/professor-scan.mjs";
import { digest } from "../railway/professor-ai.mjs";
import { snapshot, directory, rollback } from "../railway/professor-store.mjs";
import { verifyInitial } from "../railway/professor-initial.mjs";
import { createDirectory } from "../railway/professor-directory.mjs";

const temp = await mkdtempDisposable(join(tmpdir(), "professor-initial-"));
const storage = await openStorage(temp.path);
const db = storage.DB;
const root = "exampleRoot012345678";
const books = [1, 2, 3].map(n => ({ id: "fileNumber000000000" + n, version: "1", name: n + "工作进程表.xlsx" }));
const payloads = new Map();
const env = { PROFESSOR_DRIVE_ROOTS: root };
const target = { student: "st", service: "sv", file: books[0].id };
const store = {
  all: () => [target],
  one: () => undefined,
  professorEvidence: () => [],
};
const scope = async () => ({ list: [{ student: "st", id: "sv" }] });
let reads = 0;
const adapters = { scanner, account: "mock", manual: true, auth: async (_, http, readonly) => {
  assert.equal(readonly, true);
  return {};
}, list: async () => books, read: async (file) => {
  reads++;
  return payloads.get(file.id);
} };
try {
  await db.prepare("INSERT INTO students(id,data,version,updated_at,identity) VALUES('st','{}',1,'','st')").run();
  await db.prepare("INSERT INTO services(id,student_id,data,version,updated_at) VALUES('sv','st','{}',1,'')").run();
  for (const [i, f] of books.entries()) {
    const w = new ExcelJS.Workbook(), sheet = w.addWorksheet("邮件发送情况");
    if (i !== 2) {
      sheet.getRow(2).values = ["学校", "教授姓名", "教授回信", "研究室官网"];
      sheet.addRow(["甲大学", "甲教授", "有回复", "https://demo.ac.jp/a"]);
      sheet.addRow([i ? "" : "甲大学", "乙教授", "有回复"]);
      if (i) sheet.mergeCells("A3:A4");
      sheet.addRow([i ? "乙大学" : "甲大学", "事务室", "邮件内容"]);
      if (i) for (let j = 0; j < 1100; j++) sheet.addRow(["甲大学", "讲师" + j, "有回复"]);
    }
    payloads.set(f.id, Buffer.from(await w.xlsx.writeBuffer()));
  }
  const scan = scanner(db, store, env, adapters);
  const preview = await scan.start("preview", "admin");
  assert.equal(preview.totals.rows, 1106);
  const groups = preview.nameReview.groups;
  const marks = groups.flatMap(g => g.schools.flatMap(s => s.context.map(c => [g.name, s.label, c.book, c.row])));
  const plan = { files: 3, readable: 2, rows: 1106, scope: digest([root]), review: digest(marks),
    labels: groups.map(g => g.name === "事务室" ? "H" : "a").join(""),
    anchors: [marks.findIndex(m => m[1] === "〔空白〕")] };
  assert.equal(plan.labels.length, 2);
  const apply = async (config = plan, database = db) => {
    const worker = scanner(database, store, { ...env, PROFESSOR_INITIAL_APPROVAL: JSON.stringify(config) },
      { ...adapters, manual: false });
    await worker.ready;
    assert.equal(worker.allowImport, false);
    worker.close();
    return snapshot(db);
  };
  assert.equal((await apply({ ...plan, review: "0".repeat(64) })).people.size, 0);
  books[1].version = "2";
  assert.equal((await apply()).people.size, 0);
  const prior = payloads.get(books[1].id);
  payloads.set(books[1].id, payloads.get(books[0].id));
  assert.equal((await apply({ ...plan, rescan: true })).people.size, 0);
  payloads.set(books[1].id, prior);
  books[1].version = "1";
  // Failure after the inserts must roll back the entire journal and leave the preview usable.
  const fail = { ...db, batch: statements => db.batch(statements.length > 5
    ? [...statements, db.prepare("INSERT INTO professor_events(seq) VALUES(1)")] : statements) };
  assert.equal((await apply(plan, fail)).people.size, 0);
  assert.equal((await scan.latest()).id, preview.id);
  for (const f of books) f.version = "3";
  books.reverse();
  const state = await apply({ ...plan, rescan: true }), receipt = await scan.latest();
  assert(receipt.recheck.stable && receipt.recheck.matches);
  assert.equal(receipt.mode, "import");
  assert.equal(receipt.totals.initial.historical, 1);
  assert.equal(receipt.totals.initial.held, 2);
  assert.equal(state.sources.size, 1104);
  assert.equal(state.people.size, 1103);
  assert.equal((await verifyInitial(db, receipt.id)).ok, true);
  assert.equal((await scan.baseline()).id, receipt.id);
  const profiles = directory(state, store);
  const matched = profiles.find(p => p.profile.name === "甲教授");
  assert.equal(matched.profile.contacts, 1);
  assert.equal(matched.profile.replies, 1);
  const gap = profiles.find(p => p.sources[0]?.schoolAnchor);
  assert.equal(gap.profile.school, "甲大学");
  assert.equal(gap.profile.status, "待核实");
  assert.equal(gap.profile.contacts, 0);
  assert(gap.sources[0].appointmentReview && !gap.sources[0].school);
  const readCount = reads;
  assert.equal((await apply()).seq, 1);
  assert.equal(reads, readCount);
  const api = createDirectory(db, store, scope, { ...env, PROFESSOR_IMPORT: "1" }, adapters);
  await api.handle({ role: "admin", id: "admin" }, { action: "bind", seq: 1, reason: "已核对",
    file: books[1].id, service: "sv", student: "st" }, false);
  const bound = await snapshot(db);
  assert.equal([...bound.sources.values()].filter(s => s.historical).length, 0);
  const bindId = await db.prepare("SELECT batch FROM professor_events WHERE seq=2").first();
  await rollback(db, bound, "admin", bindId.batch, "测试");
  await rollback(db, await snapshot(db), "admin", receipt.id, "测试");
  assert.equal(await scan.baseline(), null);
  assert.equal((await apply()).people.size, 0);
  assert.equal((await snapshot(db)).sources.size, 0);
  assert.equal((await snapshot(db)).files.size, 0);
  api.close();
  scan.close();
  console.log("Initial professor import, evidence, source counts, atomicity, drift, replay, binding and undo OK.");
} finally {
  await storage.close();
  await temp.remove();
}
