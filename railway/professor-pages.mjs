import { schoolLabel, schoolTerms, university } from "../lib/profile/universities.mjs";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { compact } from "./professor-ai.mjs";
import { formalList } from "./professor-publication.mjs";
import { affected, changedPeople, requireValue as check } from "./professor-store.mjs";

import {rulesFor} from "./professor-email-type.mjs";
const pageSize = 40;
const revision = "SELECT max(seq) AS seq FROM professor_events";
// Load the profile, all of its provenance and the edit token from one read snapshot.
export async function readProfiles(db, ids) {
  const state = { people:new Map(), sources:new Map(), files:new Map(),rules:rulesFor(db) };
  if (!ids.length) return state;
  const slots = ids.map(() => "?").join(",");
  const [rev, ...rows] = await db.batch([
    db.prepare(revision),
    db.prepare("SELECT id,data FROM professor_people WHERE id IN ("+slots+")").bind(...ids),
    db.prepare("SELECT id,data FROM professor_sources WHERE professor IN ("+slots+")").bind(...ids),
    db.prepare("SELECT id,data FROM professor_files WHERE id IN (SELECT file_id FROM professor_sources WHERE professor IN ("+slots+"))").bind(...ids),
  ]);
  state.seq = rev.results[0].seq || 0;
  ["people","sources","files"].forEach((k,i) => {
    for (const row of rows[i].results) state[k].set(row.id, JSON.parse(row.data));
  });
  return state;
}

export function sortCatalog(state) {
  for (const s of state.sources.values())
    check(s.catalog && state.files.get(s.file)?.catalog, "资料来源异常，请核对",409);
  state.sources = new Map([...state.sources].sort(([,a],[,b]) =>
    b.modified.localeCompare(a.modified) || a.file.localeCompare(b.file) || a.sheet.localeCompare(b.sheet) || a.row-b.row));
  return state;
}

// Check the effective labels used by the index, without serializing profile data.
export function coverage(names, resolved = []) {
  const seen = new Set(), groups = new Map(), missing = new Set();
  let empty = 0, known = 0, corroborated = 0;
  for (const [i, name] of names.entries()) {
    if (!name) { empty++; continue; }
    seen.add(name);
    const entry = university(name);
    const key = resolved[i] || entry?.label || name.trim();
    if (entry && key === entry.label) known++;
    else if (university(key)?.label === key) { known++; corroborated++; }
    else missing.add(name);
    if (!groups.has(key)) groups.set(key, new Set());
    groups.get(key).add(name);
  }
  const variants = [...groups.values()].filter(group => group.size > 1).length;
  return {known, empty, original:seen.size, groups:groups.size, variants, corroborated, unresolved:missing.size};
}
async function reportCoverage(db, keys) {
  const profiles = coverage(Array.from(keys.values(), p => p.original), Array.from(keys.values(), p => p.school));
  const evidence = {pending:0,universitySite:0,sourceSchool:0};
  for (const p of keys.values()) if (p.proof) evidence[p.proof]++;
  const scienceTokyo = schoolLabel("東京科学大学");
  const names = ["东京工业大学","東京工業大学","東京科学大学","Tokyo Tech"];
  const united = names.every(name=>schoolLabel(name)===scienceTokyo);
  const medical = schoolLabel("東京医科歯科大学");
  const separate = medical !== scienceTokyo && medical === schoolLabel("TMDU");
  let tokyoProfiles = 0, medicalProfiles = 0, mismatches = 0;
  for (const p of keys.values()) {
    const scienceHit = p.text.includes(compact(scienceTokyo));
    const medicalHit = p.text.includes(compact(medical));
    if (p.school === scienceTokyo) tokyoProfiles++;
    if (p.school === medical) medicalProfiles++;
    if (scienceHit !== (p.school === scienceTokyo) || medicalHit !== (p.school === medical)) mismatches++;
  }
  console.info("school-coverage professors", JSON.stringify({...profiles,evidence,united,separate,tokyoProfiles,medicalProfiles,mismatches}));
  try {
    const rows = await db.prepare("SELECT data FROM catalogs WHERE kind='school'").all();
    const schools = rows.results.map(r => JSON.parse(r.data)).filter(c => !c.deleted);
    console.info("school-coverage catalog", JSON.stringify(coverage(schools.map(c => c.name))));
  } catch { console.warn("school-coverage catalog unavailable"); }
}

const searchable = p => compact([p.name,p.title,schoolTerms(p.schoolDisplay || p.school,p.email),p.faculty,p.email,p.publicEmail,p.labName,p.keywords,p.major,p.field,p.intro].join(" "));
function pageStart(input) {
  const page = Number(input.page);
  check(Number.isSafeInteger(page) && page>=0 && page<=1000000, "页码无效");
  return page * pageSize;
}

// Legacy workbooks need global email disambiguation before slicing the results.
export function legacyPage(people, input) {
  if (input.schools === "1") return {schools:[...new Set(people.map(p=>schoolLabel(p.schoolDisplay || p.school,p.email)).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"zh"))};
  if (input.page == null) return {people};
  const start = pageStart(input);
  const q = compact(university(input.q)?.label || input.q);
  const matches = people.filter(p=>(!input.school || schoolLabel(p.schoolDisplay || p.school,p.email)===schoolLabel(input.school)) &&
    (!input.status || p.status===input.status) && (!input.emailType || p.emailType===input.emailType || !!p.publicEmail&&input.emailType==='personal') && (!input.personalRoute || p.personalRoute===input.personalRoute) && (!input.identityState || p.identityState===input.identityState) && (!input.emailState || p.emailState===input.emailState || !!p.publicEmail&&input.emailState==='verified') && (!q || searchable(p).includes(q)));
  return {total:people.length,count:matches.length,people:matches.slice(start,start+pageSize)};
}
const today = () => new Date().toISOString().slice(0,10);

// The catalog has historical and manual sources. Their list summaries are
// independent of the viewer. Never cache source rows or student mail evidence.
export function catalogPages(db, store, formal=false) {
  let cache, building, closed = false, timer;
  async function changed(seq, end) {
    if (end === seq) return [];
    if (end < seq || end-seq > 256) return null;
    const ids = new Set();
    for (let n=seq+1; n<=end; n++) {
      const delta = affected(db,n);
      if (delta === null) return null;
      if (delta === undefined) {
        // A different process committed this batch. Read only bounded events.
        const {results} = await db.prepare("SELECT CASE WHEN length(changes)<=262144 THEN changes END AS data FROM professor_events WHERE seq>? AND seq<=?").bind(n-1,end).all();
        if (results.length !== end-n+1) return null;
        for (const row of results) {
          const updates = row.data && JSON.parse(row.data);
          const next = Array.isArray(updates) && changedPeople(updates);
          if (!next) return null;
          for (const id of next) ids.add(id);
        }
        break;
      }
      for (const id of delta) ids.add(id);
    }
    return [...ids];
  }
  async function build(seq, day) {
    const started = Date.now();
    const updates = cache ? await changed(cache.seq,seq) : null;
    if (updates && cache.day !== day) {
      // Re-evaluate expiring pauses without invalidating unrelated professors.
      for (const [id,p] of cache.keys) if (p.status==="暂停联系") updates.push(id);
    }
    if (updates && !updates.length) return cache = {...cache,seq,day};
    const keys = updates ? new Map(cache.keys) : new Map();
    const ids = updates ?? (await db.prepare("SELECT id FROM professor_people ORDER BY id").all()).results.map(r=>r.id);
    for (let i=0; i<ids.length; i+=900) {
      if (closed) throw Error("Directory closed");
      const chunk = ids.slice(i,i+900);
      const state = sortCatalog(await readProfiles(db,chunk));
      const live = new Set();
      for (const s of state.sources.values()) if (!s.historical) live.add(s.professor);
      for (const id of chunk) keys.delete(id);
      for (const {profile:p} of formalList(state,store,formal)) {
        keys.set(p.id,{school:schoolLabel(p.schoolDisplay || p.school,p.email),original:p.school,proof:p.schoolProof,hasPersonal:!!p.publicEmail,emailType:p.emailType,emailState:p.emailState,personalRoute:p.personalRoute,identityState:p.identityState,status:p.status,text:searchable(p),profile:live.has(p.id)?null:p});
      }
      await yieldTurn();
    }
    const ordered = [...keys.keys()].sort();
    const schools = [...new Set([...keys.values()].map(p=>p.school).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"zh"));
    if (!cache) void reportCoverage(db, keys).catch(() => console.warn("school-coverage unavailable"));
    const ms = Date.now()-started;
    if (!updates || ms>=500) console.info("professor-catalog search-index",JSON.stringify({
      pool:formal==="pending"?"pending":formal?"official":"all", profiles:keys.size, refreshed:ids.length, full:!updates, ms
    }));
    return cache = {keys, ordered, schools, seq, day};
  }
  async function index() {
    const seq = (await db.prepare(revision).first()).seq || 0;
    // A change made while an earlier build is running must be replayed too.
    while (!closed) {
      const day = today();
      if (cache && cache.seq>=seq && cache.day===day) return cache;
      if (building) { await building; continue; }
      building = build(Math.max(seq,cache?.seq ?? 0),day).finally(()=>{building=undefined;});
      return building;
    }
    throw Error("Directory closed");
  }
  async function page(input) {
    if (input.schools === "1") return { schools:(await index()).schools };
    const q = compact(university(input.q)?.label || input.q), school = schoolLabel(input.school), status = input.status || "";
    const start = pageStart(input);
    let ids, total, count;
    if (!formal && !q && !school && !status && !input.emailType && !input.identityState && !input.emailState && !input.personalRoute) {
      // The first page must be available even before the index is warm.
      const active = ` FROM professor_people WHERE data NOT LIKE '%"merged":%'`;
      const [size, rows] = await db.batch([
        db.prepare("SELECT count(*) AS n"+active),
        db.prepare("SELECT id"+active+" ORDER BY id LIMIT ? OFFSET ?").bind(pageSize,start)
      ]);
      total = count = Number(size.results[0].n);
      ids = rows.results.map(r=>r.id);
    } else {
      const {keys,ordered,seq} = await index();
      total = keys.size;
      ids = [];
      count = 0;
      for (const id of ordered) {
        const p = keys.get(id);
        if(input.emailType&&input.emailType!==p.emailType&&!(p.hasPersonal&&input.emailType==='personal'))continue;
        if(input.emailState&&input.emailState!==p.emailState&&!(p.hasPersonal&&input.emailState==='verified'))continue;
        if(input.identityState&&input.identityState!==p.identityState)continue;
        if(input.personalRoute&&input.personalRoute!==p.personalRoute)continue;
        if ((school && school!==p.school) || (status && status!==p.status) || (q && !p.text.includes(q))) continue;
        if (count>=start && ids.length<pageSize) ids.push(id);
        count++;
      }
      const people = ids.map(id=>keys.get(id).profile);
      if (people.every(Boolean)) return {people,total,count,seq};
    }
    const state = sortCatalog(await readProfiles(db,ids));
    const profiles = new Map(formalList(state,store,formal).map(({profile:p})=>[p.id,p]));
    const people = ids.map(id=>profiles.get(id)).filter(Boolean);
    return {people, total, count, seq:state.seq ?? ((await db.prepare(revision).first()).seq || 0)};
  }
  page.candidates = async () => {
    const {keys,ordered} = await index();
    const contacted = new Set(), list = [];
    for (const id of ordered) {
      const profile = keys.get(id).profile;
      if (!profile) return null;
      list.push({profile,contacted});
    }
    return list;
  };
  page.start = (baseline) => {
    const warm = async () => {
      try {
        if (!closed && (cache || await baseline())) await index();
      } catch {
        if (!closed) console.warn("professor-catalog index refresh deferred");
      } finally {
        if (!closed) timer = setTimeout(warm,15000).unref();
      }
    };
    void warm();
  };
  page.close = () => { closed=true; clearTimeout(timer); };
  return page;
}
