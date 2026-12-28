import assert from "node:assert/strict";
import { brotliCompressSync } from "node:zlib";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { digest } from "../railway/professor-ai.mjs";
import { change, snapshot, rollback } from "../railway/professor-store.mjs";
import { openStorage } from "../railway/storage.mjs";
import { prepareReview, runReview, unpackReview } from "../railway/professor-review.mjs";
import { summarize } from "../railway/professor-records.mjs";
const day = "2026-12-28",
  now = Date.parse(day + "T13:00:00Z");
const school = "架空大学",
  name = "見本 一郎",
  url = "https://sample.ac.jp/person?a=1";
const record = {
  school: [school],
  name,
  url,
  values: { reference: url, lab: "https://sample.ac.jp/group", title: "教授", field: "情報科学" },
};
const payload = brotliCompressSync(JSON.stringify({ date: day, records: [record] })).toString("base64");
const env = {
  PROFESSOR_REVIEW_PARTS: 1,
  PROFESSOR_REVIEW_DATA_0: payload,
  PROFESSOR_REVIEW_ONCE: digest(payload),
};
const dir = await mkdtemp(join(tmpdir(), "university-review-"));
const storage = await openStorage(dir),
  db = storage.DB;
try {
  const state = await snapshot(db);
  const s = {
    id: "s",
    file: "f",
    professor: "a",
    name,
    school,
    faculty: "工学研究科／情報学専攻",
    major: "",
    email: "sample@dept.sample.ac.jp",
    title: "准教授",
    modified: "",
    catalog: true,
    sheet: "表",
    row: 2,
  };
  await change(db, state, { actor: "test", action: "test", reason: "fixture" }, (t) => {
    t.files.set("f", { id: "f", catalog: true });
    for (const [id, values] of Object.entries({
      a: {},
      b: { school: "他大学", keywords: "教学设计" },
      c: { name: "別人", keywords: "物理学、光学" },
      d: {
        name: "氏名",
        extra: [
          { label: "研究室名称", value: "材料研究室" },
          { label: "研究室名称", value: "地学研究室" },
        ],
      },
      e: { name: "同名", email: "x@other.ac.jp" },
    })) {
      t.people.set(id, { id, edits: id === "a" ? { status: "停止联系", note: "保留", title: "講師" } : {} });
      t.sources.set(id, {
        ...s,
        id,
        professor: id,
        faculty: id === "a" ? s.faculty : "工学研究科",
        ...values,
      });
    }
  });
  const fresh = await snapshot(db);
  const plan = prepareReview(fresh, [record, { ...record, name: "同名" }], day);
  assert.equal(plan.changes.size, 2);
  assert.equal(plan.stats.official, 1);
  assert.equal(plan.changes.get("a").academicReview.values.major, "情報学専攻");
  assert.equal(plan.changes.get("c").academicReview.values.field, "物理学");
  assert.equal(plan.changes.get("a").academicReview.values.title, undefined);
  assert.equal(
    prepareReview(fresh, [record, { ...record, values: { field: "心理学" } }], day).stats.conflicts,
    1,
  );
  assert.throws(() => prepareReview(fresh, [{ ...record, url: "javascript:alert(1)" }], day));
  assert.throws(() => unpackReview({ ...env, PROFESSOR_REVIEW_DATA_0: "A" }));
  const events = [],
    log = (k, v) => events.push([k, v]);
  await assert.rejects(runReview(db, fresh, env, log, now + 86400000));
  await runReview(db, fresh, env, log, now);
  assert.equal(events[0][0], "review-preview");
  assert.equal((await snapshot(db)).seq, fresh.seq);
  env.PROFESSOR_REVIEW_APPLY = events[0][1].approval;
  await runReview(db, fresh, env, log, now);
  assert.equal(events[1][1].verified, true);
  const saved = await snapshot(db);
  const p = saved.people.get("a");
  const one = summarize(p, [s], new Map()).profile;
  assert.equal(one.reviewDate, day);
  assert.equal(one.reviewUrl, url);
  assert.equal(one.note, "保留");
  assert.equal(one.status, "停止联系");
  assert.equal(one.title, "講師");
  assert.equal(one.lab, record.values.lab);
  assert.equal(
    summarize(p, [{ ...s, lab: "https://sample.ac.jp/live" }], new Map()).profile.lab,
    "https://sample.ac.jp/live",
  );
  await rollback(db, saved, "test", events[1][1].batch, "test");
  await runReview(db, saved, env, log, now);
  assert.equal(events[2][0], "review-existing");
  assert.deepEqual((await snapshot(db)).people, state.people);
  console.log("OK: preview, matching, status, locks, provenance, digest, readback, rollback, replay");
} finally {
  await storage.close();
  await rm(dir, { recursive: true, force: true });
}
