import assert from "node:assert/strict";
import ExcelJS from "exceljs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { createMail } from "../railway/mail.mjs";
import { mailStore } from "../railway/mail-store.mjs";
import { openStorage } from "../railway/storage.mjs";
import { summarizeBook } from "../railway/mail-readiness.mjs";
import { readBoundBook } from "../railway/professor-drive.mjs";
import { deferredMatch } from "../railway/drive-auto.mjs";
import { patchBook } from "../railway/professor-sheet.mjs";

const make = async (fill, blank = false) => {
  const wb = new ExcelJS.Workbook();
  const sheet = wb.addWorksheet("邮件发送情况");
  sheet.mergeCells("A1:G1");
  if (!blank) sheet.getCell("A1").value = "邮件发送情况一览";
  sheet.addRow(["", "学校", "所属学院", "教授姓名", "研究室官网", "教授回信", "备注"]);
  fill(sheet);
  return Buffer.from(await wb.xlsx.writeBuffer());
};
const data = await make((s) => {
  const line = (b, d, f, g = "") => s.addRow(["", b, "工学", d, "", f, g]);
  line("示例大学", "甲 教授", "人工内容属于原表");
  line("示例大学", "甲教授", "未回复");
  line("他校", "甲教授", "自动回复");
  line("他校", "乙教授", "退信");
  line(
    "示例大学",
    "丙教授",
    "【回信 2026-10-10 10:00:00 #90】\ntext\n【回信 2026-10-10 10:00:02 #91】\ntext",
  );
  line("示例大学", "模拟", "回复", "TEST");
  line("他校", "未寄", "", "待发送");
  line("", "错行", "");
  line("他校", "不可见", "").hidden = true;
  line("他校", "公式", { formula: "1+1", result: 2 });
  line("他校", "合并", "");
  s.mergeCells("D13:E13");
});
const a = await summarizeBook(data);
assert.deepEqual(
  [a.schools, a.contacts, a.replies, a.tagged, a.excluded, a.tests, a.invalid],
  [2, 4, 2, 2, 1, 1, 3],
);
assert.equal(a.hiddenRows, 1);
assert.equal(a.duplicates, 1);
assert.deepEqual(a.handled.find((f) => f.label === "同校同名已合并统计").rows, [3, 4]);
const reviewed = await summarizeBook(
  await make((s) => {
    s.addRow(["", "示例大学"]);
    s.addRow([
      "",
      "示例大学",
      "",
      "甲一郎／乙二郎",
      "",
      "ご連絡ありがとうございます。\n乙 二郎（Example Name）",
    ]);
    s.addRow(["", "示例大学", "理学", "乙二郎", "", ""]);
    s.addRow(["", "示例大学", "理学", "丙三郎", "", "回复", "【TEST】"]);
    s.addRow(["", "示例大学", "", "戊五郎", "", "内容"]).hidden = true;
  }, true),
  true,
);
assert.deepEqual(
  [
    reviewed.contacts,
    reviewed.replies,
    reviewed.signed,
    reviewed.reserved,
    reviewed.duplicates,
    reviewed.tests,
    reviewed.hiddenRows,
  ],
  [1, 1, 1, 1, 1, 1, 1],
);
assert.deepEqual(reviewed.flags, []);
assert(reviewed.blankTitle);
assert.doesNotMatch(JSON.stringify(reviewed), /甲一郎|乙二郎|Example Name/);
const conflicts = await summarizeBook(
  await make((s) => {
    s.getCell("H2").value = "教授邮箱";
    s.addRow(["", "示例大学", "理学", "同名人", "", "", "", "first@example.invalid"]);
    s.addRow(["", "示例大学", "理学", "同名人", "", "", "", "second@example.invalid"]);
    s.addRow(["", "示例大学", "文科", "同名者"]);
    s.addRow(["", "示例大学", "理科", "同名者"]);
    s.addRow(["", "示例大学", "理学", "甲一郎/乙二郎", "", "甲一郎\n乙二郎"]);
    s.addRow(["", "示例大学", "理学", "甲一郎/乙二郎", "", "返信\n> 甲一郎"]);
    s.addRow(["", "示例大学", "", "", "", "", "待核对"]);
  }),
);
assert.deepEqual(
  [conflicts.signed, conflicts.reserved, conflicts.duplicates, conflicts.invalid],
  [0, 0, 0, 3],
);
assert.deepEqual(conflicts.flags.find((f) => f.label.includes("冲突")).rows, [3, 4, 5, 6]);
assert.doesNotMatch(JSON.stringify(a), /示例大学|人工内容|甲教授|text/);
const blank = await make(() => {}, true);
await assert.rejects(summarizeBook(blank), /模板/);
assert.equal((await summarizeBook(blank, true)).entered, 0);
await assert.rejects(
  patchBook(await make((s) => s.addRow(["", "他校", "工学", "示例", "", "人工备注"])), {
    name: "示例",
    school: "他校",
    faculty: "工学",
    replies: [{ body: "回信", time: "t" }],
    test: false,
  }),
  /人工回信/,
);
const sampleId = "sample000000000000000000000001";
const ro = { mode: "readOnly" },
  cap = { mode: "capability" };
let ver = 0;
const fake = async (url, req) => {
  assert.equal(req.method ?? "GET", "GET");
  if (url.includes("alt=media")) {
    assert.equal(req.headers, ro);
    return new Response(data);
  }
  assert.equal(req.headers, cap);
  return Response.json({
    id: sampleId,
    etag: "v",
    version: ver ? String(ver++) : "1",
    fileSize: String(data.length),
    capabilities: { canEdit: false },
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
};
assert.equal((await readBoundBook(sampleId, cap, ro, fake)).editable, false);
ver = 1;
await assert.rejects(readBoundBook(sampleId, cap, ro, fake), /变更/);
const deferred = { history: 1, deferred: true, targets: ["2028-04"], original: ["2027-04"] };
const match = (p = {}, label = "27年4月", reasons = ["申请批次不符"]) =>
  deferredMatch({ ...deferred, ...p }, { name: "工作表", path: [label, "123 示例"] }, reasons);
assert(match());
assert(match({ original: [] }));
assert(!match({ deferred: false }));
assert(!match({ history: 2 }));
assert(!match({ original: ["2026-04"] }));
assert(!match({ original: [] }, "2029年4月"));
assert(!match({ original: [] }, "2027年4月 2029年4月"));
assert(!match({}, "27年4月", ["申请批次不符", "其他问题"]));

const dir = mkdtempSync(join(tmpdir(), "mail-ready-"));
const storage = await openStorage(dir);
const key = randomBytes(48).toString("hex");
const write = (q, ...args) =>
  storage.DB.prepare(q)
    .bind(...args)
    .run();
const root = "archive00000000000000000";
const books = [];
for (const [i, name] of ["甲示例", "乙示例", "丙示例", "丁示例", "戊示例", "己示例", "庚示例"].entries()) {
  const file = {
    id: sampleId + i,
    version: "1",
    name: name + "进学部工作进程表.xlsx",
    path: [name + "（27年4月）", "120" + i + " " + name, "档案"],
    ancestors: ["a", "b", root],
  };
  books.push(file);
  const service = { ...deferred, status: "延期", phase: "progress" };
  if (i === 1)
    Object.assign(service, { phase: "paused", status: "暂停中", pauses: [{ status: "延期", end: "" }] });
  if (i === 2) Object.assign(service, { phase: "completed" });
  if (i === 4) Object.assign(service, { status: "未开始", note: "讨论延期" });
  if (i === 5) Object.assign(service, { original: ["2026-10"] });
  if (i === 6) Object.assign(service, { phase: "applying" });
  await write("INSERT INTO students VALUES(?,?,1,'',?)", "s" + i, JSON.stringify({ name }), "s" + i);
  await write(
    "INSERT INTO services(id,data,version,updated_at,student_id) VALUES(?,?,1,'',?)",
    "a" + i,
    JSON.stringify(service),
    "s" + i,
  );
}
await write("INSERT INTO applications VALUES('pass',?,1,'','a3')", JSON.stringify({ admitted: true }));
const reads = [];
let writes = 0;
const app = createMail(dir, key, storage.DB, undefined, {
  env: {
    PROFESSOR_DRIVE_ROOTS: root,
    MAIL_GOOGLE_SERVICE_ACCOUNT: JSON.stringify({ client_email: "test@example.invalid" }),
  },
  adapters: {
    manual: true,
    auth: async (_, http, read) => (read ? ro : cap),
    list: async () => structuredClone(books),
    inspect: async (id) => ({ version: "1", title: books.find((b) => b.id === id).name, blankTitle: false }),
    readBound: async (id, m, h) => {
      reads.push(id);
      assert.equal(m, cap);
      assert.equal(h, ro);
      if (id === books[6].id) throw Error("sensitive-message");
      return { editable: false, bytes: data };
    },
    ai: async () => {
      writes++;
    },
    write: async () => {
      writes++;
    },
  },
});
const api = async (path = "readiness", body, role = "admin", status = 200) => {
  const res = await app.handle(
    new Request("https://example.invalid/api/mail/" + path, { method: body ? "POST" : "GET" }),
    { role, id: "tester" },
    async () => body,
  );
  const out = await res.json();
  assert.equal(res.status, status, JSON.stringify(out));
  return out;
};
const done = async (path) => {
  for (let n = 0; n < 100; n++) {
    const out = await api(path);
    if (!out.running) return out;
    await wait(10);
  }
  assert.fail("job timed out");
};
try {
  await api("readiness", undefined, "user", 403);
  await api("readiness", { action: "scan" }, "user", 403);
  await api("readiness", { action: "write" }, "admin", 422);
  const before = await api();
  assert.equal(before.rows.length, 5);
  assert.equal(reads.length, 0);
  await api("drive", { action: "auto-on", driveOnly: true, scope: (await api("drive")).auto.scope });
  assert.equal((await done("drive?action=status")).report.added, 3);
  await api("readiness", { action: "scan", file: "untrusted" });
  const scanned = await done("readiness");
  assert.deepEqual(reads.sort(), [0, 1, 6].map((i) => books[i].id).sort());
  assert.equal(scanned.rows.filter((r) => r.report?.contacts === 4).length, 2);
  assert.equal(scanned.rows.filter((r) => r.report?.error).length, 1);
  const view = await api("list?student=s0");
  assert.equal(view.targets[0].written,0);
  assert.equal(view.targets[0].review,0);
  assert(!("readonlyAt" in view.targets[0]));
  assert.equal(scanned.rows.find(r=>r.student==="s0").report.tests,1);
  assert(!scanned.rows.some((r) => r.enabled || r.mail !== "未绑定"));
  assert.doesNotMatch(JSON.stringify(scanned), /sensitive-message|人工内容|甲教授/);
  assert.equal(writes, 0);
  await write("UPDATE services SET data=? WHERE id='a0'", JSON.stringify({ phase: "completed" }));
  await write("INSERT INTO applications VALUES('pass2',?,1,'','a6')", JSON.stringify({ admitted: true }));
  const current = await api();
  assert.deepEqual(
    current.rows.filter((r) => r.file).map((r) => r.service),
    ["a1"],
  );
} finally {
  app.close();
  await storage.close();
}

const store = mailStore(":memory:", key);
try {
  for (const id of [1, 2]) {
    const box = {
      id,
      student: "s" + id,
      preferred: "a" + id,
      address: "student" + id + "@example.invalid",
      created: 0,
    };
    store.run(
      "INSERT INTO boxes(id,student,preferred,address) VALUES(?,?,?,?)",
      box.id,
      box.student,
      box.preferred,
      box.address,
    );
    const professor = "researcher@example.invalid";
    const ingest = async (uid, inbound, from, mid) => {
      const raw = [
        "From: " + from,
        "To: " + (inbound ? box.address : professor),
        "Message-ID: <" + mid + "@example.invalid>",
        ...(inbound ? ["In-Reply-To: <sent@example.invalid>"] : []),
        "Subject: application",
        "Content-Type: text/plain; charset=utf-8",
        "",
        "例示大学大学院 工学研究科\n佐藤 花子 教授\nよろしくお願いします。",
      ].join("\r\n");
      await store.ingest(
        box,
        inbound ? "in" : "out",
        inbound ? "INBOX" : "Sent",
        "1",
        uid,
        Buffer.from(raw),
        Date.now(),
        [box.preferred],
      );
    };
    await ingest(1, false, box.address, "sent");
    await ingest(2, false, box.address, "sent");
    await ingest(3, true, professor, "reply1");
    await ingest(4, true, professor, "reply2");
    await ingest(5, true, "new-address@example.invalid", "changed");
    assert.equal(store.one("SELECT count(*) n FROM messages WHERE box=? AND kind='sent'", id).n, 1);
    assert.equal(store.one("SELECT count(*) n FROM messages WHERE box=? AND kind='reply'", id).n, 2);
    assert.equal(
      store.one("SELECT kind FROM messages WHERE box=? AND sender='new-address@example.invalid'", id).kind,
      "review",
    );
  }
  assert.equal(store.one("SELECT COUNT(*) n FROM contacts").n, 2);
  assert.equal(
    store.one(
      "SELECT COUNT(*) n FROM links l JOIN messages m ON m.id=l.msg JOIN contacts c ON c.id=l.contact WHERE m.service<>c.service",
    ).n,
    0,
  );
} finally {
  store.close();
}
console.log(
  "Mail readiness OK: read-only audit, identity, deduplication, deferrals, isolation, replay, changed address, terminal phases.",
);
