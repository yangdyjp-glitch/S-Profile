import { deflateRawSync, inflateRawSync } from "node:zlib";
import { randomUUID } from "node:crypto";
import { verification } from "./faculty-identity.mjs";
import { annotate, personal, rulesFor } from "./professor-email-type.mjs";
import { compact } from "./professor-ai.mjs";
import { associate, emailOf, summarize } from "./professor-records.mjs";

const tables = ["people", "files", "sources", "choices"];
const encode = JSON.stringify;
// Only keep IDs, never the journal payloads. Other processes can still use the
// durable journal when they encounter a revision that was not committed here.
const recent = new WeakMap();
export function affected(db, seq) {
  return recent.get(db)?.get(seq);
}
export function changedPeople(changes) {
  const ids = new Set();
  for (const {k,id,old,row} of changes) {
    if (k === "choices") continue;
    if (k === "people") ids.add(id);
    else if (k === "sources") {
      if (old) ids.add(old.professor);
      if (row) ids.add(row.professor);
    } else return null;
    if (ids.size > 2048) return null;
  }
  return [...ids];
}
// Identical catalog rows share their field values, but keep independent provenance and IDs.
export function* sourceRows(state, sources=state.sources.values()) {
  for (const row of sources) {
    if (!row.copies) { yield row; continue; }
    const { copies,...base } = row;
    yield base;
    for (const [id,file,sheet,n] of copies) {
      const f = state.files.get(file);
      yield {...base,id,file,sheet,row:n,version:f?.version,modified:f?.modified||""};
    }
  }
}
// Keep the atomic journal small enough for a full catalog refresh.
function journal(changes) {
  if(changes.length<1500) return encode(changes);
  const parts=[];
  for(let i=0;i<changes.length;i+=1000)parts.push(deflateRawSync(encode(changes.slice(i,i+1000)),{level:2}).toString("base64"));
  return encode({deflate:parts});
}
export function* readChanges(data) {
  const value=JSON.parse(data);
  if(Array.isArray(value))yield* value;
  else for(const chunk of value.deflate)yield* JSON.parse(inflateRawSync(Buffer.from(chunk,"base64")).toString());
}
export function requireValue(ok, message, status = 422) {
  if (!ok) throw Object.assign(new Error(message), { publicStatus: status });
}
export async function snapshot(db) {
  const [rev, ...rows] = await db.batch([
    db.prepare("SELECT max(seq) AS seq FROM professor_events"),
    ...tables.map((name) => db.prepare("SELECT id,data FROM professor_" + name)),
  ]);
  const state = { seq: rev.results[0].seq || 0, rules:rulesFor(db) };
  tables.forEach((name, i) => {
    state[name] = new Map(rows[i].results.map((r) => [r.id, JSON.parse(r.data)]));
  });
  return state;
}

// Use one journal sequence as a compare-and-swap guard. Every file, its new version,
// and the exact before/after links are committed in the same business transaction.
export async function change(db, state, { actor, action, reason, batch = randomUUID(), extra = [] }, edit) {
  const before = Object.fromEntries(tables.map((k) => [k, new Map(state[k])]));
  const changes = [],
    upserts = [],
    deletes = [];
  edit(state);
  for (const k of tables) {
    const rows = [], removed = [];
    for (const id of new Set([...before[k].keys(), ...state[k].keys()])) {
      const old = before[k].get(id) || null,
        row = state[k].get(id) || null;
      if (old === row || encode(old) === encode(row)) continue;
      changes.push({ k, id, old, row });
      if (!row) removed.push(id);
      else rows.push(k === "sources" ? [id, row.professor, row.file, encode(row)] : [id, encode(row)]);
    }
    // Keep statements under 999 parameters and commit the entire journal atomically.
    const source = k === "sources";
    const columns = source ? "(id,professor,file_id,data)" : "(id,data)";
    const update = source ? "professor=excluded.professor,file_id=excluded.file_id,data=excluded.data" : "data=excluded.data";
    for (let i = 0; i < rows.length; i += 200) {
      const chunk = rows.slice(i, i + 200);
      const slots = chunk.map(() => source ? "(?,?,?,?)" : "(?,?)").join(",");
      upserts.push(db.prepare("INSERT INTO professor_" + k + columns + " VALUES " + slots +
        " ON CONFLICT(id) DO UPDATE SET " + update).bind(...chunk.flat()));
    }
    for (let i = 0; i < removed.length; i += 500) {
      const chunk = removed.slice(i, i + 500);
      deletes.unshift(db.prepare("DELETE FROM professor_" + k + " WHERE id IN (" +
        chunk.map(() => "?").join(",") + ")").bind(...chunk));
    }
  }
  if (!changes.length) return;
  const log = db
    .prepare("INSERT INTO professor_events(seq,batch,actor,at,action,reason,changes) VALUES(?,?,?,?,?,?,?)")
    .bind(state.seq + 1, batch, actor, Date.now(), action, reason, journal(changes));
  try {
    await db.batch([log, ...upserts, ...deletes, ...extra]);
    state.seq++;
    if (!recent.has(db)) recent.set(db,new Map());
    const events = recent.get(db);
    events.set(state.seq,changedPeople(changes));
    if (events.size > 256) events.delete(events.keys().next().value);
  } catch (e) {
    if (/unique|duplicate/i.test(e.message)) requireValue(false, "资料已变化，请刷新核对", 409);
    throw e;
  }
}

export async function rollback(db, state, actor, batch, reason) {
  const rows = (
    await db.prepare("SELECT changes FROM professor_events WHERE batch=? ORDER BY seq DESC").bind(batch).all()
  ).results;
  requireValue(rows.length, "未找到批次");
  await change(db, state, { actor, action: "撤销批次", reason: batch + " · " + reason }, (s) => {
    for (const event of rows)
      for (const { k, id, old, row } of readChanges(event.changes)) {
        requireValue(encode(s[k].get(id) || null) === encode(row), "关联已有后续修改，请核对后再操作", 409);
        if (old) s[k].set(id, old);
        else s[k].delete(id);
      }
    for (const src of s.sources.values())
      requireValue(s.people.has(src.professor), "该档案已有其他来源，需先拆分", 409);
    for (const list of s.choices.values())
      for (const id of list.ids) requireValue(s.people.has(id), "该档案已被收藏，请先核对", 409);
  });
}

export function merge(state, id, from) {
  const p = state.people.get(id),
    other = state.people.get(from);
  requireValue(p && other && id !== from && !p.merged && !other.merged, "请选择两份有效档案");
  const { mailEvents: transferred, ...archived } = other;
  state.people.set(from, { ...archived, merged: id });
  const edits = { ...other.edits, ...p.edits };
  const prior = [p.edits?.status, other.edits?.status];
  edits.status = prior.includes("停止联系") ? "停止联系" : "待核实";
  state.people.set(id, { ...p,
    ...(!p.mailIdentity&&other.mailIdentity&&{mailIdentity:other.mailIdentity}),
    ...(other.mailFields && {mailFields:{...other.mailFields,...p.mailFields}}),
    ...(transferred && {mailEvents:[...new Map([...(p.mailEvents||[]),...transferred].map(e=>[e.key,e])).values()]}),
    ...(!p.manual && other.manual ? {manual:other.manual} : {}), edits, verified: false });
  for (const [key, s] of state.sources)
    if (s.professor === from) state.sources.set(key, { ...s, professor: id });
  for (const [key, c] of state.choices)
    if (c.ids.includes(from))
      state.choices.set(key, { ...c, ids: [...new Set(c.ids.map((x) => (x === from ? id : x)))] });
}

export function split(state, id, source) {
  for(const s of state.sources.values()) {
    if(s.professor===id && s.copies && (s.id===source || s.copies.some(c=>c[0]===source))){
      for(const row of sourceRows(state,[s]))state.sources.set(row.id,row);
      break;
    }
  }
  const src = state.sources.get(source);
  requireValue(
    src?.professor === id &&
      !src.removed &&
      [...state.sources.values()].some((s) => s.professor === id && !s.removed && s.id !== source),
    "请选择需要拆出的来源",
  );
  const next = randomUUID();
  state.people.set(next, { id: next });
  state.sources.set(source, { ...src, professor: next, ambiguous: true });
  return next;
}

export function importBook(state, file, book, binding) {
  const previous = [],
    known = [];
  for (const src of state.sources.values()) {
    if (src.file === file.id) previous.push(src);
    else if (!src.removed && !state.files.get(src.file)?.issue) known.push(src);
  }
  const current = state.files.get(file.id);
  const held = new Set((current?.held || []).map(r => compact(r.name)));
  const records = book.records.filter(r => !held.has(compact(r.name)));
  const rows = associate(records, previous, known, randomUUID, state.rules);
  const changed = new Set(rows.map((s) => s.id));
  for (const old of previous)
    if (!changed.has(old.id) && !old.removed) state.sources.set(old.id, { ...old, removed: true });
  requireValue(
    !current?.student || (current.student === binding.student && current.service === binding.service),
    "文件原有归属不一致，需核实",
  );
  state.files.set(file.id, { ...file, ...binding, issue: "", ...(held.size && {
    held: book.records.filter(r => held.has(compact(r.name))).map(r => ({ ...r, sheet: book.sheet, reviewKind: "姓名非个人" })),
  }) });
  for (const row of rows) {
    const person = state.people.get(row.professor) || { id: row.professor };
    const old = state.sources.get(row.id);
    const restricted = row.restriction && row.restriction !== old?.restriction;
    if (restricted || (old && (row.email !== old.email || row.lab !== old.lab))) {
      const edits = { ...person.edits };
      if (edits.status === "可联系") delete edits.status;
      state.people.set(row.professor, { ...person, edits, verified: false });
    } else state.people.set(row.professor, person);
    state.sources.set(row.id, {
      ...(old?.reviewKind && {reviewKind: old.reviewKind, appointmentReview: old.appointmentReview}),
      ...(old?.schoolAnchor && !row.school && old.row === row.row &&
        (old.version === file.version || encode(book.layout?.get(row.row)?.merge) === encode(old.schoolAnchor)) &&
        {schoolAnchor: old.schoolAnchor}),
      ...row,
      ...binding,
      file: file.id,
      sheet: book.sheet,
      version: file.version,
    });
  }
}

// Project a label only. Never treat a placeholder as a reusable university alias.
// Require an independent institutional source in addition to the email domain.
export function placeholderSchool(profile, person, sources, files) {
  const pending = {schoolDisplay:"学校待核实（所属大学未確認）",schoolProof:"pending"};
  if (Object.hasOwn(person.edits || {}, "school") ||
      !/@(?:[a-z0-9-]+\.)*tohoku\.ac\.jp$/i.test(profile.email || "")) return pending;
  const active = sources.filter(s=>s.catalog && !s.removed && !s.unavailable);
  if (!active.length) return pending;
  const pages = [profile.reference,profile.lab,person.academicReview?.url,
    ...active.flatMap(s=>[s.reference,s.lab,s.reviewUrl])];
  let proof = "";
  for (const page of pages.filter(Boolean)) {
    const host = /^https?:\/\/([a-z0-9.-]+)(?:[/?#]|$)/i.exec(String(page).trim())?.[1];
    if (!host) continue;
    if (/(^|\.)tohoku\.ac\.jp$/i.test(host)) proof = "universitySite";
    else if (/\.ac\.jp$/i.test(host)) return pending;
  }
  const labels = active.flatMap(s=>[files.get(s.file)?.title,s.sheet,s.faculty,s.major,s.labName,s.schoolAnchor?.[2]]);
  for (const value of labels) {
    const token = compact(value).replace(/東/g,"东").replace(/學/g,"学");
    if (/东北大学|tohokuuniversity/.test(token) &&
        !/大学|university/.test(token.replace(/东北大学|tohokuuniversity/g,""))) proof ||= "sourceSchool";
  }
  return proof ? {schoolDisplay:"東北大学",schoolProof:proof} : pending;
}

export function directory(state, store) {
  const byPerson = new Map(),
    mail = new Map(),
    index = new Map();
  const contactKey = (x) => encode([x.student, x.service, emailOf(x.email || x.address)]);
  for (const s of state.sources.values()) {
    if (!byPerson.has(s.professor)) byPerson.set(s.professor, []);
    byPerson.get(s.professor).push({ ...s, unavailable: !!state.files.get(s.file)?.issue });
    if (
      s.removed ||
      s.historical ||
      !s.email ||
      !personal(s.email,state.rules) ||
      s.invalidEmail ||
      (s.ambiguous && !state.people.get(s.professor)?.verified)
    )
      continue;
    const key = contactKey(s);
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(s);
  }
  if (index.size)
    for (const m of store.professorEvidence()) {
      const sources = index.get(contactKey(m));
      if (!sources || new Set(sources.map((s) => s.professor)).size !== 1) continue;
      for (const s of sources) {
        if (
          !m.name ||
          compact(m.name) !== compact(s.name) ||
          (m.school && compact(s.school) !== compact(m.school))
        )
          continue;
        if (!mail.has(s.id)) mail.set(s.id, []);
        mail.get(s.id).push({ id: m.id, at: m.at, kind: m.kind });
      }
    }
  const list = [];
  for (const p of state.people.values())
    if (!p.merged) {
      const sources = byPerson.get(p.id) || [];
      // Manual records live with the person, not in the Drive file inventory.
      if (p.manual) sources.push({ ...p.manual, id:"manual:" + p.id, file:"", sheet:"学管补录", row:1,
        professor:p.id, historical:true, ambiguous:true, manual:true });
      const summary = summarize(p, sources, mail);
      if (compact(summary.profile.school) === "xxxx")
        Object.assign(summary.profile, placeholderSchool(summary.profile, p, sources, state.files));
      list.push({
        ...summary,
        sources: sources.map((s) => ({ ...s, mail: mail.get(s.id) || [] })),
      });
    }
  annotate(list,state.rules);
  for(const {profile:p} of list){
    if(p.emailType==="personal"&&state.people.get(p.id)?.facultyContact?.next===p.email)
      p.emailBasis="依据校方名录更正，未验证投递";
    verification(p,state.people.get(p.id));
  }
  return list;
}
