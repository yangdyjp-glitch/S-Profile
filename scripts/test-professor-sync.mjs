import assert from "node:assert/strict";
import { createCipheriv, randomBytes, publicEncrypt, createPublicKey } from "node:crypto";
import ExcelJS from "exceljs";
import JSZip from "jszip";
import { mailStore } from "../railway/mail-store.mjs";
import { driveCredential, mailCredential } from "../railway/professor-credential.mjs";
import { extractProfessor, newText, evidence } from "../railway/professor-ai.mjs";
import { professorSync } from "../railway/professor-sync.mjs";
import { patchBook } from "../railway/professor-sheet.mjs";
import { checkWorkbook, writeContact } from "../railway/professor-drive.mjs";

const sample = {
  school: "例示大学",
  faculty: "工学研究科",
  name: "佐藤 花子",
  major: "情報専攻",
  title: "教授",
  labName: "知能研究室",
  lab: "https://example.invalid/lab",
};
const body = "ご連絡ありがとうございます。\n\n佐藤 花子\n例示大学大学院 工学研究科\n情報専攻\n教授";
const quote = body + "\n\napplicant <student@example.invalid> 于2026年12月20日 16:36写道：\n\n> private";
assert.equal(newText(quote), body);
const out =
  sample.school +
  "大学院 " +
  sample.faculty +
  "\n" +
  sample.name +
  " 教授\n突然のご連絡をお許しください。\n履歴書と成績\nstudent@example.invalid";
assert(!evidence(out, "out", sample.name).includes("@"));
const snippets = {
  out: [evidence(out, "out", sample.name)],
  signature: [evidence(quote, "in", sample.name)],
};
const simulated = await extractProfessor(snippets, "fake", async (url, opts) => {
  assert.equal(url, "https://api.openai.com/v1/responses");
  assert.equal(JSON.parse(opts.body).store, false);
  assert(!opts.body.includes("student@example.invalid"));
  return Response.json({
    status: "completed",
    output: [{ content: [{ type: "output_text", text: JSON.stringify(sample) }] }],
  });
});
assert.equal(simulated.major, sample.major);
assert.equal(simulated.lab, undefined);
assert.equal(simulated.labName, undefined);

const build = async (edit = () => {}) => {
  const w = new ExcelJS.Workbook();
  w.addWorksheet("时间轴").getCell("A1").value = { formula: "1+1", result: 2 };
  const s = w.addWorksheet("邮件发送情况");
  s.mergeCells("A1:G1");
  s.getCell("A1").value = "邮件发送情况一览";
  s.addRow(["退休", "学校", "所属学院", "教授姓名", "研究室官网", "教授回信", "备注"]);
  s.addRow(["", "别的大学", "", "其他 教授", "", "保留此回复", "教务备注"]);
  s.getCell("C4").alignment = { wrapText: true };
  s.getCell("F4").alignment = { wrapText: true };
  edit(s);
  return Buffer.from(await w.xlsx.writeBuffer());
};
const buffer = await build();
const row = { ...sample, test: true, replies: [{ body, time: "2026-12-26 15:00 #23" }] };
const p = await patchBook(buffer, row);
assert.equal(p.row, 4);
const original = await JSZip.loadAsync(buffer);
const changed = await JSZip.loadAsync(p.output);
for (const f of Object.keys(original.files)) {
  if (f !== "xl/worksheets/sheet2.xml" && original.file(f))
    assert.deepEqual(await original.file(f).async("nodebuffer"), await changed.file(f).async("nodebuffer"));
}
const verify = new ExcelJS.Workbook();
await verify.xlsx.load(p.output);
const s = verify.getWorksheet("邮件发送情况");
assert.equal(s.getCell("C4").text, "工学研究科 · 情報専攻");
assert.equal(s.getCell("C4").alignment.wrapText, true);
assert.equal(s.getCell("D4").text, sample.name);
assert.equal(s.getCell("G4").text, "TEST");
assert.equal(s.getCell("G3").text, "教务备注");
assert.equal(s.getCell("F3").text, "保留此回复");
assert(s.getCell("F4").text.endsWith(body));
assert(!(await patchBook(p.output, row)).output);
const next = {
  ...row,
  previousReply: p.hash,
  replies: [...row.replies, { time: "later", body: "=1+2\n確認 & <面談>" }],
};
const p2 = await patchBook(p.output, next);
assert.equal(p2.row, 4);
assert(!(await patchBook(p2.output, { ...next, previousReply: p2.hash })).output);
const existing = await build((s) => {
  s.getCell("B4").value = sample.school;
  s.getCell("C4").value = sample.faculty;
  s.getCell("D4").value = "佐藤花子";
  s.getCell("E4").value = sample.lab;
  s.getCell("F4").value = body;
  s.getCell("G4").value = "TEST";
});
assert(!(await patchBook(existing, row)).output);
await assert.rejects(patchBook(existing, { ...row, test: false }), /冲突/);
await assert.rejects(patchBook(p.output, { ...next, previousReply: "not-original" }), /已被修改/);
const duplicate = await build((s) => {
  for (const n of [4, 5]) {
    s.getCell("B" + n).value = sample.school;
    s.getCell("D" + n).value = sample.name;
  }
});
await assert.rejects(patchBook(duplicate, row), /身份需核实/);
const target = {
  student: "s",
  service: "apply",
  file: "mockfile00000000000000000001",
  title: "模拟 进学部工作进程表.xlsx",
  test: true,
};
let remote = buffer,
  writes = 0;
const meta = {
  ...target,
  id: target.file,
  version: "1",
  etag: '"abc"',
  editable: true,
  fileSize: buffer.length,
  mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};
async function mockDrive(url, params) {
  if (params.method === "PUT") {
    assert.equal(params.headers["If-Match"], meta.etag);
    writes++;
    remote = params.body;
    return Response.json({ id: target.file });
  }
  return url.includes("alt=media") ? new Response(remote) : Response.json(meta);
}
await assert.rejects(
  writeContact(target, row, {}, async () => false, mockDrive),
  /已变更/,
);
assert.equal(writes, 0);
await writeContact(target, row, {}, async () => true, mockDrive);
await writeContact(target, row, {}, async () => true, mockDrive);
assert.equal(writes, 1);
meta.title = "更名后的工作簿.xlsx";
await assert.rejects(writeContact(target, next, {}, async () => true, mockDrive), /身份/);
const approved = { ...target, confirmed: true };
await writeContact(approved, next, {}, async () => true, mockDrive);
assert.equal(writes, 2);
const inspection = await checkWorkbook(target.file, { role:"metadata" }, async (url, params) => {
  assert(!params.method);
  assert.equal(params.headers.role, url.includes("alt=media") ? "readonly" : "metadata");
  return mockDrive(url, params);
}, { role:"readonly" });
assert.equal(inspection.blankTitle, false);
meta.capabilities = { canEdit: false };
assert.equal((await checkWorkbook(target.file, {}, mockDrive)).editable, false);
await assert.rejects(writeContact(approved, row, {}, async () => true, mockDrive), /编辑权限/);
meta.capabilities.canEdit = true;
meta.id = "anotherfile000000000000000";
await assert.rejects(writeContact(approved, row, {}, async () => true, mockDrive), /身份/);
meta.id = target.file;
remote = await build((s) => { s.getCell("A1").value = "  "; });
assert.equal((await checkWorkbook(target.file, {}, mockDrive)).blankTitle, true);
await assert.rejects(writeContact(approved, row, {}, async () => true, mockDrive), /结构/);
await writeContact({ ...approved, allowBlankTitle: true }, row, {}, async () => true, mockDrive);
assert.equal(writes, 3);
remote = await build((s) => { s.getCell("G2").value = "其他"; });
await assert.rejects(checkWorkbook(target.file, {}, mockDrive), /结构/);
remote = await build((s) => { s.getCell("A1").value = "其他"; });
await assert.rejects(patchBook(remote, { ...row, allowBlankTitle: true }), /结构/);
const store = mailStore(":memory:", randomBytes(32));
const jwk = mailCredential(store, { MAIL_AI_PROVISION: "1" }).publicKey;
const encrypted = publicEncrypt(
  {
    key: createPublicKey({ key: jwk, format: "jwk" }),
    oaepHash: "sha256",
    oaepLabel: Buffer.from("professor-ai-deployment-v1"),
  },
  Buffer.from("fake"),
).toString("base64");
assert.deepEqual(mailCredential(store, { MAIL_AI_CIPHERTEXT: encrypted }), { key: "fake" });
const driveJwk = driveCredential(store, { MAIL_DRIVE_PROVISION: "1" }).publicKey;
assert.equal(driveJwk.kid, "professor-drive-deployment-v1");
assert.notEqual(jwk.n, driveJwk.n);
assert.equal(driveJwk.d, undefined);
const wrappingKey = randomBytes(32);
const nonce = randomBytes(12);
const wrapped = publicEncrypt(
  {
    key: createPublicKey({ key: driveJwk, format: "jwk" }),
    oaepHash: "sha256",
    oaepLabel: Buffer.from(driveJwk.kid),
  },
  wrappingKey,
);
const cipher = createCipheriv("aes-256-gcm", wrappingKey, nonce);
const fakeAccount = JSON.stringify({ client_email: "test@example.invalid", private_key: "fake".repeat(500) });
const ciphertext = Buffer.concat([cipher.update(fakeAccount), cipher.final()]);
const wrappedAccount = Buffer.concat([wrapped, nonce, cipher.getAuthTag(), ciphertext]);
const sealedDrive = { MAIL_DRIVE_CIPHERTEXT: wrappedAccount.toString("base64") };
assert.deepEqual(driveCredential(store, { ...sealedDrive, MAIL_DRIVE_PROVISION: "1" }), {
  account: fakeAccount,
});
assert.deepEqual(driveCredential(store, { MAIL_DRIVE_PROVISION: "0" }), {});
assert.deepEqual(driveCredential(store, { MAIL_GOOGLE_SERVICE_ACCOUNT: "test" }), { account: "test" });
wrappedAccount[400] ^= 1;
assert.throws(() => driveCredential(store, { MAIL_DRIVE_CIPHERTEXT: wrappedAccount.toString("base64") }));
assert.deepEqual(mailCredential(store, { MAIL_AI_CIPHERTEXT: encrypted }), { key: "fake" });
const box = { id: 1, address: "applicant@example.invalid", student: "s", preferred: "apply", created: 0 };
store.run(
  "INSERT INTO boxes(id,address,student,preferred,created) VALUES(1,?,?,?,0)",
  box.address,
  box.student,
  box.preferred,
);
const ingest = async (dir, id, text) => {
  const from = dir === "out" ? box.address : "faculty@example.invalid";
  const to = dir === "in" ? box.address : "faculty@example.invalid";
  const raw = [
    "From: " + from,
    "To: " + to,
    "Subject: [TEST] hello",
    "Message-ID: <" + id + "@test.invalid>",
    ...(dir === "in" ? ["In-Reply-To: <1@test.invalid>"] : []),
    "Content-Type: text/plain; charset=utf-8",
    "",
    text,
  ].join("\r\n");
  await store.ingest(box, dir, dir, "1", id, Buffer.from(raw), Date.now(), ["apply"]);
};
await ingest("out", 1, out);
await ingest("in", 2, quote);
let calls = 0,
  exports = 0;
const adapters = {
  manual: true,
  auth: async (account) => {
    assert.equal(account, fakeAccount);
    return {};
  },
  ai: async (fragments) => {
    assert(!JSON.stringify(fragments).includes("private"));
    calls++;
    return simulated;
  },
  write: async (t, item, _h, active) => {
    assert(await active());
    assert.equal(item.replies[0].body, body);
    assert.equal(item.replies.length, exports + 1);
    exports++;
    return { row: 4, hash: "value" };
  },
};
const config = {
  OPENAI_API_KEY: "fake",
  MAIL_PROFESSOR_TARGET: JSON.stringify(target),
  ...sealedDrive,
};
const worker = professorSync(store, async () => target.title, config, adapters);
await worker.scan();
await worker.scan();
assert.deepEqual([calls, exports], [1, 1]);
assert.equal(worker.settings("s", ["apply"])[0].written, 1);
assert.equal(worker.settings("other", ["apply"]).length, 0);
assert.throws(
  () =>
    worker.configure(
      "other",
      "other",
      "bind",
      "https://docs.google.com/spreadsheets/d/" + target.file + "/edit",
    ),
  /已绑定/,
);
worker.configure("s", "apply", "pause");
await ingest("in", 3, "第二回\n" + quote);
await worker.scan();
assert.equal(calls, 1);
worker.close();
store.run("UPDATE professor_targets SET enabled=1");
const again = professorSync(store, async () => target.title, config, adapters);
await again.scan();
assert.deepEqual([calls, exports], [2, 2]);
assert.equal(store.one("SELECT COUNT(*) n FROM views").n, 0);
again.close();
store.close();
console.log(
  "Professor sync OK: evidence, workbook roundtrip, duplicate/conflict handling, conditional writes, binding isolation, pause, replay, unread.",
);
