import { setImmediate as yieldTurn } from "node:timers/promises";
import { compact } from "./professor-ai.mjs";
import { directory, requireValue as check } from "./professor-store.mjs";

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

const searchable = p => compact([p.name,p.title,p.school,p.faculty,p.email,p.labName,p.keywords,p.major,p.field,p.intro].join(" "));
function pageStart(input) {
  const page = Number(input.page);
  check(Number.isSafeInteger(page) && page>=0 && page<=1000000, "页码无效");
  return page * pageSize;
}

// Legacy workbooks need global email disambiguation before slicing the results.
export function legacyPage(people, input) {
  if (input.schools === "1") return {schools:[...new Set(people.map(p=>p.school).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"zh"))};
  if (input.page == null) return {people};
  const start = pageStart(input);
  const q = compact(input.q);
  const matches = people.filter(p=>(!input.school || p.school===input.school) &&
    (!input.status || p.status===input.status) && (!q || searchable(p).includes(q)));
  return {total:people.length,count:matches.length,people:matches.slice(start,start+pageSize)};
}
const today = () => new Date().toISOString().slice(0,10);

// Keep only search keys in memory. Pages and details always read the live records.
// Replay small edits by ID. A Drive rebuild, a large journal gap or a date rollover
// invalidates the index (paused profiles can change status at midnight).
export function catalogPages(db, store) {
  let cache, building;
  async function changed(seq, end) {
    if (end === seq) return [];
    if (end < seq || end-seq > 32) return null;
    const {results} = await db.prepare("SELECT CASE WHEN length(changes)<=262144 THEN changes END AS data FROM professor_events WHERE seq>? AND seq<=?").bind(seq,end).all();
    if (results.length !== end-seq) return null;
    const ids = new Set();
    for (const row of results) {
      const updates = row.data && JSON.parse(row.data);
      if (!Array.isArray(updates)) return null;
      for (const item of updates) {
        if (item.k === "choices") continue;
        if (item.k !== "people") return null;
        ids.add(item.id);
      }
    }
    return [...ids];
  }
  async function build() {
    const seq = (await db.prepare(revision).first()).seq || 0;
    const day = today();
    const updates = cache?.day === day ? await changed(cache.seq,seq) : null;
    if (updates && !updates.length) return cache = {...cache,seq};
    const keys = updates ? new Map(cache.keys) : new Map();
    const ids = updates ?? (await db.prepare("SELECT id FROM professor_people ORDER BY id").all()).results.map(r=>r.id);
    for (let i=0; i<ids.length; i+=480) {
      const chunk = ids.slice(i,i+480);
      const state = sortCatalog(await readProfiles(db,chunk));
      for (const id of chunk) keys.delete(id);
      for (const {profile:p} of directory(state,store))
        keys.set(p.id,{school:p.school,status:p.status,text:searchable(p)});
      await yieldTurn();
    }
    const ordered = [...keys.keys()].sort();
    const schools = [...new Set([...keys.values()].map(p=>p.school).filter(Boolean))].sort((a,b)=>a.localeCompare(b,"zh"));
    return cache = {keys, ordered, schools, seq, day};
  }
  function index() {
    return building ??= build().finally(()=>{building=undefined;});
  }
  return async function page(input) {
    if (input.schools === "1") return { schools:(await index()).schools };
    const q = compact(input.q), school = input.school || "", status = input.status || "";
    const start = pageStart(input);
    let ids, total, count;
    if (!q && !school && !status) {
      // People are JSON.stringify records; merged tombstones have a top-level merged ID.
      const active = ` FROM professor_people WHERE data NOT LIKE '%"merged":%'`;
      const [size, rows] = await db.batch([
        db.prepare("SELECT count(*) AS n"+active),
        db.prepare("SELECT id"+active+" ORDER BY id LIMIT ? OFFSET ?").bind(pageSize,start)
      ]);
      total = count = Number(size.results[0].n);
      ids = rows.results.map(r=>r.id);
    } else {
      const {keys,ordered} = await index();
      total = keys.size;
      const matches = ordered.filter(id=>{
        const p = keys.get(id);
        return (!school || school===p.school) && (!status || status===p.status) && (!q || p.text.includes(q));
      });
      count = matches.length;
      ids = matches.slice(start,start+pageSize);
    }
    const state = sortCatalog(await readProfiles(db,ids));
    const profiles = new Map(directory(state,store).map(({profile:p})=>[p.id,p]));
    const people = ids.map(id=>profiles.get(id)).filter(Boolean);
    return {people, total, count, seq:state.seq ?? ((await db.prepare(revision).first()).seq || 0)};
  };
}
