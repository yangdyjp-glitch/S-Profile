import { brotliDecompressSync } from "node:zlib";
import { compact, digest } from "./professor-ai.mjs";
import { catalogEmail, link } from "./professor-catalog.mjs";
import { requireValue as check } from "./professor-store.mjs";

const columns = [
  "school",
  "faculty",
  "major",
  "email",
  "name",
  "title",
  "keywords",
  "reference",
  "lab",
  "field",
  "labName",
];
const isHistory = (id) => id.startsWith("history:");
const valid = (text) =>
  /\p{L}/u.test(text) &&
  !/^(?:待定|未知|不明|未查得|未核实|无|暂无|null|n\/a|test)$|@|https?:|[\r\n<>]/i.test(text);
const problem = "历史教授资料未通过校验，保留上次成功版本";

// Private, immutable snapshots. No user data or credential is bundled with the app.
// A deployment can seed one batch. Subsequent scans read the committed snapshot
// even when all bootstrap variables have been removed.
export function historyBatches(env, saved) {
  const batches = { ...saved?.batches };
  const version = env.PROFESSOR_HISTORY_DIGEST;
  if (version) {
    const n = Number(env.PROFESSOR_HISTORY_COUNT);
    check(/^[a-f0-9]{64}$/.test(version) && Number.isInteger(n) && n > 0 && n <= 32, problem);
    const parts = Array.from({ length: n }, (_, i) => env["PROFESSOR_HISTORY_PART_" + i]);
    check(
      parts.every((s) => s && /^[a-zA-Z0-9+/=]{1,24000}$/.test(s)),
      problem,
    );
    const payload = parts.join("");
    check(digest(payload) === version, problem);
    batches[version] = payload;
  }
  return { batches, changed: !!version && !saved?.batches?.[version] };
}

const foldedName = (s) =>
  compact(s)
    .replace(/\([a-z\s.,/-]+\)$/i, "")
    .replaceAll("髙", "高")
    .replaceAll("﨑", "崎");
const matchKey = (s) => JSON.stringify([compact(s.school), foldedName(s.name), compact(s.email)]);
export function appendHistory(history, files, rows, previous) {
  const keys = new Map();
  const imports = [];
  for (const [version, payload] of Object.entries(history.batches)) {
    check(digest(payload) === version, problem);
    const { date, records } = JSON.parse(
      brotliDecompressSync(Buffer.from(payload, "base64"), { maxOutputLength: 4000000 }).toString(),
    );
    check(
      /^\d{4}-\d\d-\d\d$/.test(date) &&
        Number.isFinite(Date.parse(date)) &&
        new Date(date).toISOString().slice(0, 10) === date &&
        Array.isArray(records) &&
        records.length &&
        records.length <= 10000,
      problem,
    );
    const books = new Map();
    for (const [book, row, values, alias, evidence] of records) {
      check(
        [1, 2].includes(book) && Number.isInteger(row) && row > 1 && typeof alias === "string" && valid(alias),
        problem,
      );
      check(
        Array.isArray(values) &&
          values.length === columns.length &&
          values.every((v) => typeof v === "string" && v.trim() === v && v.length <= 1200),
        problem,
      );
      const s = Object.fromEntries(columns.map((k, i) => [k, values[i]]));
      check(
        valid(s.school) && valid(s.name) && valid(s.faculty) && s.email && catalogEmail(s.email) === s.email,
        problem,
      );
      for (const u of [s.reference, s.lab, evidence]) check(typeof u === "string" && link(u) === u, problem);
      const file = "history:" + version + ":" + book;
      if (!books.has(file)) {
        const title = (book === 1 ? "历史对话教授信息总库" : "教授历史信息汇总库") + " · " + date;
        const f = {
          id: file,
          title,
          version,
          modified: "",
          rows: 0,
          rejected: [],
          sheets: 1,
          mapped: true,
          unchanged: previous.has(file),
          layouts: [
            {
              sheet: title,
              cols: ["A", "B", "C", "D", "E", "F", "G", "H", "I"],
              mailMode: "历史资料复核",
              missing: "",
            },
          ],
        };
        books.set(file, f);
        files.push(f);
      }
      const item = books.get(file);
      item.foundMail = ++item.rows;
      const variants = [matchKey(s), matchKey({ ...s, school: alias })];
      for (const k of variants) if (!keys.has(k)) keys.set(k, new Map());
      imports.push({ s, variants, file, row, version, sheet: item.title, date, evidence });
    }
  }
  if (!imports.length) return;
  // Match a bilingual university label only with a matching name AND address.
  // Never merge solely on a name or an email, or collapse an administrator split.
  for (const r of rows) {
    const matches = keys.get(matchKey(r));
    if (matches) matches.set(JSON.stringify([compact(r.school), compact(r.name), compact(r.email)]), r);
  }
  for (const { s, variants, file, row, version, sheet, date, evidence } of imports) {
    const found = variants
      .map((k) => keys.get(k))
      .find((m) => m.size === 1)
      ?.values()
      .next().value;
    if (found) Object.assign(s, { school: found.school, name: found.name, email: found.email });
    const data = { ...s, extra: [], reviewDate: date, reviewUrl: evidence };
    rows.push({ ...data, catalog: true, hash: digest(data), modified: "", file, row, version, sheet });
  }
}

export function historyStats(state) {
  const drive = new Set(),
    marked = new Set(),
    checked = new Set(),
    attributes = new Map(),
    filled = new Map();
  let rows = 0;
  const optional = columns.filter((k) => !["school", "faculty", "email", "name"].includes(k));
  for (const s of state.sources.values()) {
    if (!isHistory(s.file)) {
      drive.add(s.professor);
      continue;
    }
    rows += 1 + (s.copies?.length || 0);
    marked.add(s.professor);
    if (s.reviewUrl) checked.add(s.professor);
    if (!attributes.has(s.professor)) attributes.set(s.professor, new Set());
    for (const k of optional) if (s[k]) attributes.get(s.professor).add(k);
  }
  if (!rows) return;
  for (const [id, set] of attributes) if (drive.has(id)) filled.set(id, new Set(set));
  for (const s of state.sources.values()) {
    if (isHistory(s.file) || !filled.has(s.professor)) continue;
    for (const k of optional)
      if (s[k] || state.people.get(s.professor)?.edits?.[k]) filled.get(s.professor).delete(k);
  }
  const coverage = {};
  for (const k of optional) coverage[k] = [...attributes.values()].filter((a) => a.has(k)).length;
  return {
    rows,
    people: marked.size,
    matched: filled.size,
    added: marked.size - filled.size,
    supplemented: [...filled.values()].filter((s) => s.size).length,
    official: checked.size,
    coverage,
  };
}
