import { schoolLabel, schoolTerms, university } from "../lib/profile/universities.mjs";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { compact } from "./professor-ai.mjs";
import { affected, changedPeople, directory, requireValue as check } from "./professor-store.mjs";

const pageSize = 40;
const revision = "SELECT max(seq) AS seq FROM professor_events";
// Load the profile, all of its provenance and the edit token from one read snapshot.
export async function readProfiles(db, ids) {
  const state = { people:new Map(), sources:new Map(), files:new Map() };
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

// Only report institutional tokens and public academic domains for unresolved groups.
// Treat arbitrary text, contact details, identifiers and URLs as opaque.
function institutionHint(value) {
  const s = value.normalize("NFKC").trim();
  if (/[@:<>#\d]/.test(s) || s.length>65) return "other";
  if (/^(?:[A-Z]{2,8}|[a-zA-Z .-]*(?:university|institute|college)[a-zA-Z .-]*)$/i.test(s)) return s;
  const parts = s.split(/[()|/、,·\s]+/).filter(Boolean);
  return parts.map(part => {
    if (university(part)) return university(part).ja;
    if (/^[\p{Script=Han}ぁ-ヿa-zA-Z]{1,18}(?:大[学學]?院?|学院|研究所|学校|大学校|専門学校|学園|学园|研究院|研究科)$/u.test(part)) return part;
    const base = part.match(/^(.{1,18}?大[学學](?:院大学)?)/u);
    if (base) return base[1]+"…";
    if (/^[\p{Script=Han}ぁ-ヿ]{2,14}$/u.test(part) && university(part+"大学")) return part+"[+大学]";
    if (/^[\p{Script=Han}ぁ-ヿ]{2,14}$/u.test(part) && /(?:先端|国立|市立|公立|理工|工業|工业|技術|技术|学部|美術|美术|大学|艺术|学院|教育|科学)/.test(part)) return part;
    return "other("+[...part].length+")";
  }).join("/");
}
export function coverage(names, domains = []) {
  const seen = new Set(), groups = new Map(), missing = new Map();
  let empty = 0, known = 0;
  for (const [i, name] of names.entries()) {
    if (!name) { empty++; continue; }
    seen.add(name);
    const entry = university(name);
    if (entry) known++;
    else {
      if (!missing.has(name)) missing.set(name, {n:0, domains:new Set()});
      const group = missing.get(name);
      group.n++;
      if (domains[i]) group.domains.add(domains[i]);
    }
    const key = entry?.label || name.trim();
    if (!groups.has(key)) groups.set(key, new Set());
    groups.get(key).add(name);
  }
  const variants = [...groups.values()].filter(group => group.size > 1).length;
  const exceptions = [...missing].slice(0,35).map(([n,g])=>[institutionHint(n),g.n,...[...g.domains].slice(0,3)]);
  return { known, empty, original:seen.size, groups:groups.size, variants, unresolved:missing.size, exceptions };
}
async function reportCoverage(db, keys) {
  const profiles = coverage(Array.from(keys.values(), p => p.original), Array.from(keys.values(), p => p.campus));
  console.info("school-coverage professors", JSON.stringify(profiles));
  try {
    const rows = await db.prepare("SELECT data FROM catalogs WHERE kind='school'").all();
    const schools = rows.results.map(r => JSON.parse(r.data)).filter(c => !c.deleted);
    console.info("school-coverage catalog", JSON.stringify(coverage(schools.map(c => c.name))));
  } catch { console.warn("school-coverage catalog unavailable"); }
}

const searchable = p => compact([p.name,p.title,schoolTerms(p.school),p.faculty,p.email,p.labName,p.keywords,p.major,p.field,p.intro].join(" "));
function pageStart(input) {
  const page = Number(input.page);
  check(Number.isSafeInteger(page) && page>=0 && page<=1000000, "页码无效");
  return page * pageSize;
}

// Legacy workbooks need global email disambiguation before slicing the results.
export function legacyPage(people, input) {
  if (input.schools === "1") return {schools:[...new Set(people.map(p=>schoolLabel(p.school)).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"zh"))};
  if (input.page == null) return {people};
  const start = pageStart(input);
  const q = compact(input.q);
  const matches = people.filter(p=>(!input.school || schoolLabel(p.school)===schoolLabel(input.school)) &&
    (!input.status || p.status===input.status) && (!q || searchable(p).includes(q)));
  return {total:people.length,count:matches.length,people:matches.slice(start,start+pageSize)};
}
const today = () => new Date().toISOString().slice(0,10);

// The catalog has historical and manual sources. Their list summaries are
// independent of the viewer. Never cache source rows or student mail evidence.
export function catalogPages(db, store) {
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
      for (const {profile:p} of directory(state,store)) {
        keys.set(p.id,{school:schoolLabel(p.school),original:p.school,campus:p.email?.match(/(?:@|\.)([\w-]+\.ac\.jp|waseda\.jp|keio\.jp)$/i)?.[1],status:p.status,text:searchable(p),profile:live.has(p.id)?null:p});
      }
      await yieldTurn();
    }
    const ordered = [...keys.keys()].sort();
    const schools = [...new Set([...keys.values()].map(p=>p.school).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"zh"));
    if (!cache) void reportCoverage(db, keys).catch(() => console.warn("school-coverage unavailable"));
    const ms = Date.now()-started;
    if (!updates || ms>=500) console.info("professor-catalog search-index",JSON.stringify({
      profiles:keys.size, refreshed:ids.length, full:!updates, ms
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
    const q = compact(input.q), school = schoolLabel(input.school), status = input.status || "";
    const start = pageStart(input);
    let ids, total, count;
    if (!q && !school && !status) {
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
        if ((school && school!==p.school) || (status && status!==p.status) || (q && !p.text.includes(q))) continue;
        if (count>=start && ids.length<pageSize) ids.push(id);
        count++;
      }
      const people = ids.map(id=>keys.get(id).profile);
      if (people.every(Boolean)) return {people,total,count,seq};
    }
    const state = sortCatalog(await readProfiles(db,ids));
    const profiles = new Map(directory(state,store).map(({profile:p})=>[p.id,p]));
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
