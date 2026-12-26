import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileId, matchBooks, periods } from "../railway/professor-match.mjs";
import { listWorkbooks } from "../railway/professor-drive.mjs";
import { createMail } from "../railway/mail.mjs";
import { openStorage } from "../railway/storage.mjs";

const a = { student: "s1", service: "one", name: "林样本", phase: "progress", targets: ["2028-04"] };
const b = { student: "s2", service: "two", name: "测试乙", phase: "paused", targets: ["2028-04"] };
const f = {
  id: "sample000000000000000001",
  name: "⭐林 样本进学部工作进程表.xlsx",
  path: ["林样本（28年4月）", "123 林样本"],
  editable: true,
};
const g = { ...f, id: "sample000000000000000002", name: "进学部工作进程表（模板）.xlsx", path: [] };
const url = (id) => "https://docs.google.com/spreadsheets/d/" + id + "/edit?gid=55#gid=55";
const check = (file, student = a) => matchBooks([student], [file])[0];
assert.equal(fileId(url(f.id)), f.id);
assert.equal(fileId(url(f.id).replace("google.com", "google.com.invalid")), "");
assert.equal(fileId("https://drive.google.com/file/d/" + g.id + "/view"), g.id);
assert.deepEqual(periods("2027年10月28年4月10月"), ["2027-10", "2028-04", "2028-10"]);
assert.deepEqual(periods("27年4月，2028.10"), ["2027-04", "2028-10"]);
assert.equal(check(f).state, "matched");
assert.equal(check({ ...f, name: "林樣本 進學部工作進程表.xlsx" }).state, "review");
assert.equal(check({ ...f, path: ["林样本（2026年4月）"] }).state, "review");
assert.equal(check({ ...f, path: ["林样本（28年4月）", "123林样本", "124测试乙"] }).state, "review");
assert.equal(check({ ...f, editable: false }).candidates[0].blocked, true);
assert.equal(check(f, { ...a, targets: [] }).state, "review");
assert.equal(check(g).state, "missing");
assert.equal(check({ ...g, path: f.path }).state, "review");
assert.equal(
  check({ ...f, name: "测试进学部工作表.xlsx", path: [] }, { ...a, name: "测试甲·举例" }).state,
  "review",
);
assert.equal(check({ ...f, name: "林样本甲进学部工作表.xlsx", path: [] }).state, "review");
assert.equal(check({ ...f, name: "其他表.xlsx", path: [] }).state, "missing");
assert(matchBooks([a, { ...b, name: a.name }], [f]).every((x) => x.state === "review"));
assert(matchBooks([a, b], [{ ...f, name: "测试乙进学部工作表.xlsx" }])[0].candidates[0].blocked);
assert.equal(matchBooks([a], [f, { ...f, id: g.id }])[0].state, "review");
assert(matchBooks([a], [f], [{ ...b, file: f.id }])[0].candidates[0].blocked);
assert.equal(matchBooks([a], [], [{ ...a, file: f.id }])[0].state, "bound");
assert.equal(matchBooks([a], [{ ...f, name: "已更名.xlsx" }], [{ ...a, file: f.id }])[0].access, "可编辑");

const pages = [
  {
    files: [
      {
        ...f,
        parents: [g.id],
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        capabilities: { canEdit: true },
      },
    ],
    nextPageToken: "two",
  },
  { files: [{ id: g.id, name: f.path[0], mimeType: "application/vnd.google-apps.folder" }] },
];
const listed = await listWorkbooks({}, async (address, opts) => {
  assert(!opts.method);
  assert.equal(new URL(address).searchParams.get("pageToken"), pages.length === 2 ? null : "two");
  return Response.json(pages.shift());
});
assert.deepEqual(listed, [{ ...f, path: [f.path[0]], ancestors:[g.id], version:undefined }]);
await assert.rejects(
  listWorkbooks({}, async () => Response.json({ files: [], incompleteSearch: true })),
  /不完整/,
);

const dir = mkdtempSync(join(tmpdir(), "profile-test-match-"));
const storage = await openStorage(dir);
const secret = randomBytes(48).toString("hex");
const write = (q, ...args) =>
  storage.DB.prepare(q)
    .bind(...args)
    .run();
for (const p of [a, b])
  await write(
    "INSERT INTO students VALUES(?,?,1,'',?)",
    p.student,
    JSON.stringify({ name: p.name }),
    p.student,
  );
for (const p of [
  a,
  b,
  { ...a, service: "classes", serviceType: "teaching" },
  { ...a, service: "closed", phase: "completed" },
  { ...b, service: "admitted", phase: "applying" },
])
  await write(
    "INSERT INTO services(id,data,version,updated_at,student_id) VALUES(?,?,1,'',?)",
    p.service,
    JSON.stringify(p),
    p.student,
  );
await write("INSERT INTO applications VALUES('admit',?,1,'','admitted')", JSON.stringify({ admitted: true }));
await write(
  "INSERT INTO applications VALUES('void',?,1,'','two')",
  JSON.stringify({ admitted: true, voided: true }),
);
let version = "1",
  inspectCount = 0;
const files = [f, g];
const start = () =>
  createMail(dir, secret, storage.DB, undefined, {
    env: { MAIL_GOOGLE_SERVICE_ACCOUNT: JSON.stringify({ client_email: "service@example.invalid" }) },
    adapters: {
      manual: true,
      auth: async () => ({}),
      list: async () => files,
      inspect: async (id) => {
        inspectCount++;
        return { title: files.find((x) => x.id === id).name, version, blankTitle: id === g.id };
      },
    },
  });
let app = start();
const admin = { id: "admin", role: "admin" };
const api = async (input, expected = 200, actor = admin) => {
  const req = new Request("https://example.invalid/api/mail/drive", { method: input ? "POST" : "GET" });
  const res = await app.handle(req, actor, async () => input);
  const output = await res.json();
  assert.equal(res.status, expected, JSON.stringify(output));
  return output;
};
const preview = (p = a, file = f) => ({
  action: "preview",
  student: p.student,
  service: p.service,
  url: url(file.id),
});
const confirm = ({ ticket, student, service }, identity) => ({
  action: "confirm",
  ticket,
  student,
  service,
  identity,
  confirm: true,
});
try {
  await api(null, 403, { role: "user", id: "teacher" });
  await api(preview(), 403, { role: "user", id: "teacher" });
  assert.deepEqual((await api()).rows.map((x) => x.service).sort(), ["one", "two"]);
  assert.equal(inspectCount, 0);
  await api(preview(b), 422);
  await api({ ...preview(), service: "admitted", student: b.student }, 422);
  const p = await api(preview());
  assert(!(await api()).rows.some((x) => x.bound));
  await api(confirm(p), 422, { ...admin, id: "other" });
  version = "2";
  await api(confirm(p), 422);
  await api(confirm(p), 422);
  const q = await api(preview());
  await api({ ...confirm(q), confirm: false }, 422);
  await api(confirm(await api(preview())));
  await api(preview(b, f), 422);
  const manual = await api(preview(b, g));
  assert(manual.issues.some((x) => x.includes("首行标题")));
  await api(confirm(manual, "错误"), 422);
  await api(confirm(await api(preview(b, g)), b.name));
  app.close();
  files.length = 0;
  app = start();
  assert.deepEqual((await api()).rows.map((x) => x.bound).sort(), [f.id, g.id]);
} finally {
  app.close();
  storage.close();
}
console.log(
  "Drive matching OK: scope, aliases, dates, duplicates, permissions, review, file version and restart.",
);
