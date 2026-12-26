import { randomUUID } from "node:crypto";
import { compact, digest } from "./professor-ai.mjs";
import { associate, summarize } from "./professor-records.mjs";
import { change, requireValue as check, snapshot } from "./professor-store.mjs";

// Labels are keyed by the exact administrator-reviewed export, never by a new scan's sort order.
const classes = [
  "合并区域可定位", "有校名候选", "原行依据不足", "同校不同写法", "校名夹杂其他信息",
  "合校沿革", "疑似简称", "姓名非个人", "有跨校履历", "建议分开保留", "疑似批量错标",
  "校名疑似错填", "跨校待核实",
];
export function approval(plan, review, scope) {
  check(review?.mode === "preview" && review.done && !review.error && review.scope === scope &&
    plan.scope === scope && plan.files === review.files.length && plan.readable === review.totals.readable &&
    plan.rows > 0 && plan.rows === review.totals.rows, "核对批次不符");
  const groups = review.nameReview.groups;
  check(typeof plan.labels === "string" && plan.labels.length === groups.length &&
    /^[A-Ma-m]*$/.test(plan.labels) && Array.isArray(plan.anchors), "核对分类不符");
  const marks = [], flags = new Map(), anchors = new Set(plan.anchors);
  let applied = 0;
  for (const [i, group] of groups.entries()) {
    const code = plan.labels[i], kind = classes[code.toUpperCase().charCodeAt(0) - 65];
    for (const school of group.schools) {
      check(school.context.length === school.sources.length, "核对来源不符");
      for (const [j, ctx] of school.context.entries()) {
        const [file, row] = school.sources[j];
        const key = file + ":" + row;
        check(!flags.has(key) && review.files[ctx.book - 1]?.id === file && ctx.row === row, "核对坐标不符");
        const flag = { reviewKind: kind, ambiguous: true };
        if (code !== code.toUpperCase()) flag.appointmentReview = true;
        if (anchors.has(marks.length)) {
          check(school.label === "〔空白〕" && !ctx.blocked && ctx.merge?.[2] &&
            ctx.merge[0] < row && row <= ctx.merge[1], "核对合并区不符");
          flag.schoolAnchor = ctx.merge;
          applied++;
        }
        flags.set(key, flag);
        marks.push([group.name, school.label, ctx.book, row]);
      }
    }
  }
  check(digest(marks) === plan.review && applied === plan.anchors.length &&
    marks.length === review.nameReview.totals.rows, "核对清单不符");
  return flags;
}

const stamp = (r) => [r.id, r.version, r.rows, r.invalid, r.excluded, r.emails, r.labs, r.replies];
// Drive version numbers can advance for metadata. Always parse a fresh read-only
// snapshot before deciding whether the previous review can be reused.
function evidence(review) {
  const rows = new Map();
  for (const group of review.groups) for (const school of group.schools) {
    for (const [i, ctx] of school.context.entries()) {
      const [id, row, page, email] = school.sources[i];
      const key = id + ":" + row;
      const peers = (col, value) => value ? group.schools.flatMap(s =>
        s.sources.filter(src => src[col] === value).map(src => src[0] + ":" + src[1])).sort() : [];
      rows.set(key, digest([compact(group.name), compact(school.label), ctx.book, ctx.row, ctx.faculty,
        ctx.domain, ctx.merge, ctx.above, ctx.below, ctx.blocked, peers(2, page), peers(3, email)]));
    }
  }
  return rows;
}
export function comparePreview(review, batch, fresh) {
  const before = evidence(review.nameReview), after = evidence(fresh);
  const files = new Map(batch.files.map(f => [f.id, f]));
  const changes = review.files.filter(old => {
    const r = files.get(old.id);
    return !r || !r.version || old.title !== r.title || old.error !== r.error ||
      old.student !== r.student || old.service !== r.service || digest(old.missing || []) !== digest(r.missing || []) ||
      digest(stamp({...old, version:r.version})) !== digest(stamp(r));
  });
  const diff = [...new Set([...before.keys(), ...after.keys()])].filter(k => before.get(k) !== after.get(k));
  const differentTotals = ["rows", "readable", "failed", "invalid", "excluded", "emails", "labs", "replyRows",
    "ambiguousRows", "sameNameDifferentSchool", "addressConflicts", "sharedEmails", "distinctSchoolNames"]
    .filter(k => review.totals[k] !== batch.totals[k]);
  return { files: changes.length, rows: diff.length, differentTotals, groups: fresh.groups.length,
    reviewedRows: after.size, matches: !changes.length && !diff.length && !differentTotals.length };
}

export async function commitInitial(db, state, review, batch, entries, flags) {
  check(!state.seq && !state.people.size && !state.files.size && !state.sources.size && !state.choices.size,
    "核对时发现教授库已有数据");
  const readable = review.files.filter(f => !f.error);
  check(entries.length === readable.length && batch.totals.rows === review.totals.rows &&
    batch.totals.sameNameDifferentSchool === review.totals.sameNameDifferentSchool, "核对读取结果不符");
  const expected = new Map(readable.map(f => [f.id, f]));
  const rows = [], files = [], held = [];
  let tagged = 0, historical = 0, anchors = 0, historicalRows = 0;
  for (const {report: f, book, counts} of entries) {
    const old = expected.get(f.id);
    check(old?.version && digest(stamp(old)) === digest(stamp(f)) &&
      old.student === f.student && old.service === f.service, "核对版本、行数或归属不符");
    expected.delete(f.id);
    const binding = { student: f.student, service: f.service, historical: !f.service };
    const file = { id: f.id, title: f.title, version: f.version, counts, ...binding, issue: "" };
    if (!f.service) historical++;
    files.push(file);
    for (const r of book.records) {
      const flag = flags.get(f.id + ":" + r.row);
      if (flag) tagged++;
      if (flag?.reviewKind === "姓名非个人") {
        const item = { ...r, sheet: book.sheet, ...flag };
        (file.held ??= []).push(item);
        held.push({ file: f.id, row: r.row });
        continue;
      }
      if (flag?.schoolAnchor) {
        check(!r.school, "核对原校名不符");
        anchors++;
      }
      if (!f.service) historicalRows++;
      rows.push({ ...r, ...flag, ...binding, file: f.id, version: f.version, sheet: book.sheet });
    }
    f.imported = true;
    f.historical = binding.historical;
    f.heldRows = file.held?.map(s => s.row) || [];
  }
  check(!expected.size && tagged === flags.size && rows.length + held.length === review.totals.rows, "核对总数不符");
  const sources = associate(rows, [], [], randomUUID);
  const byPerson = new Map();
  for (const s of sources) {
    if (!byPerson.has(s.professor)) byPerson.set(s.professor, []);
    byPerson.get(s.professor).push(s);
  }
  const statuses = {};
  for (const [id, list] of byPerson) {
    const status = summarize({ id }, list, new Map()).profile.status;
    statuses[status] = (statuses[status] || 0) + 1;
  }
  const result = { people: byPerson.size, sources: sources.length, historical, historicalRows,
    held: held.length, tagged, anchors, statuses };
  batch.totals.initial = result;
  batch.totals.imported = files.length;
  batch.reviewId = review.id;
  batch.nameReview = review.nameReview;
  batch.done = true;
  batch.finished = Date.now();
  // The report, unique receipt, journal, files, profiles and source rows succeed or roll back together.
  const receipt = db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?)")
    .bind(batch.id, batch.started, JSON.stringify(batch));
  await change(db, state, { actor: batch.actor, batch: batch.id, action: "首次全量导入",
    reason: "已核对试扫描 " + review.id, extra: [receipt] }, (s) => {
    for (const id of byPerson.keys()) s.people.set(id, { id });
    for (const f of files) s.files.set(f.id, f);
    for (const src of sources) s.sources.set(src.id, src);
  });
}

export async function verifyInitial(db, id) {
  const saved = await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(id).first();
  const batch = JSON.parse(saved.data);
  const state = await snapshot(db);
  const { people, files, sources } = state;
  const totals = batch.totals, stats = totals.initial;
  const linked = new Set(), seen = new Set();
  let historicalRows = 0, held = 0, replies = 0, mismatched = 0, tagged = 0, anchors = 0;
  for (const file of files.values()) for (const r of file.held || []) {
    seen.add(file.id + ":" + r.row);
    if (r.replied) replies++;
    held++;
  }
  for (const s of sources.values()) {
    const f = files.get(s.file);
    if (!people.has(s.professor) || !f || f.version !== s.version || f.student !== s.student ||
      f.service !== s.service || f.historical !== s.historical || s.historical !== !s.service) mismatched++;
    if (s.replied) replies++;
    if (s.reviewKind && s.ambiguous) tagged++;
    if (s.schoolAnchor) anchors++;
    if (s.historical) historicalRows++;
    linked.add(s.professor);
    seen.add(s.file + ":" + s.row);
  }
  const audit = await db.prepare("SELECT count(*) AS n FROM professor_events WHERE batch=?").bind(id).first();
  const ok = mismatched === 0 && audit.n === 1 && files.size === totals.imported && seen.size === totals.rows &&
    linked.size === people.size && people.size === stats.people && sources.size === stats.sources &&
    historicalRows === stats.historicalRows && held === stats.held && replies === totals.replyRows &&
    tagged + held === stats.tagged && anchors === stats.anchors;
  return { ok, files: files.size, people: people.size, sources: sources.size, held, replies,
    uniqueRows: seen.size, mismatched, audit: audit.n, tagged, anchors, historicalRows, statuses: stats.statuses };
}
