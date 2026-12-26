import { Converter } from "opencc-js";
import { compact } from "./professor-ai.mjs";
import { shared } from "./professor-records.mjs";

// Preserve the original compact(name)/compact(school) population. Normalisation
// is a review hint only. Never use these keys to join people or assign a source.
let simplify;
const glyphs = {
  関: "关",
  広: "广",
  県: "县",
  浜: "滨",
  芸: "艺",
  専: "专",
  沢: "泽",
  仏: "佛",
  鉄: "铁",
  経: "经",
  実: "实",
  栄: "荣",
  桜: "樱",
  亜: "亚",
  気: "气",
  産: "产",
  徳: "德",
  獣: "兽",
  環: "环",
  団: "团",
  変: "变",
  礼: "礼",
};
const normal = (s) =>
  (simplify ??= Converter({ from: "tw", to: "cn" }))(compact(s)).replace(
    /[関広県浜芸専沢仏鉄経実栄桜亜気産徳獣環団変礼]/g,
    (x) => glyphs[x],
  );
const missing =
  /^(?:[-—–ー/／·、.。?？]+|无|不明|未定|待定|暂无|不详|未填写|同上|なし|n\/?a|null|none)$/i;
export function schoolKey(s) {
  const key = normal(s);
  if (missing.test(key)) return "";
  return key
    .replace(/^(?:国立大学法人|公立大学法人|学校法人)(?=.+大学)/, "")
    .replace(/大学院$/, "大学");
}
const uniq = (values) => [...new Set(values.filter(Boolean))].sort();
const printable = (s, limit = 96) =>
  !s || /@|https?:|[<>]|[\u0000-\u0008]/i.test(s) || s.length > limit
    ? s
      ? "〔原表核对〕"
      : ""
    : s.replace(/\s+/g, " ").trim();
function ref(row) {
  if (!row.lab) return {};
  try {
    const u = new URL(row.lab);
    const h = u.hostname.toLowerCase().replace(/^www\./, "");
    const domain = h.match(/(?:^|\.)([a-z0-9-]+\.ac\.jp)$/)?.[1] || "";
    const path = u.pathname.replace(/\/(?:index\.(?:html?|php))?$/i, "");
    // Query parameters have already been stripped by the workbook parser.
    // Homepages and generic indexes do not provide identity evidence.
    const url =
      domain &&
      path &&
      path !== "/" &&
      !/^\/(?:en|jp|ja|japanese|english|staff|faculty|members?|research|lab|people|profile|about|index)$/i.test(
        path,
      )
        ? h + path
        : "";
    return { domain, url };
  } catch {
    return {};
  }
}
function index(map, key, value) {
  if (!key || !value) return;
  if (!map.has(key)) map.set(key, new Set());
  map.get(key).add(value);
}
function covers(entries, count) {
  return count >= 2 && [...entries.values()].some((set) => set.size === count);
}
export function reviewNames(records, files, previous) {
  const books = new Map(files.map((file, i) => [file.id, i + 1]));
  // Only institutional labels may be copied from adjacent cells. No raw links,
  // student information, message text, mail addresses or original file IDs.
  const institution = (v) => {
    const s = printable(v, 64);
    return /大学|大學|研究所|大学校|工大$/.test(s) ? s : "";
  };
  function context(row) {
    const { merge, above, below, blocked } = row.layout || {};
    const item = {
      book: books.get(row.file),
      row: row.row,
      faculty: printable(row.faculty),
      domain: row.domain || "",
    };
    if (blocked) return { ...item, blocked: true };
    if (merge && institution(merge[2])) item.merge = [merge[0],merge[1],institution(merge[2])];
    if (above && institution(above[1])) item.above = [above[0],institution(above[1])];
    if (below && institution(below[1])) item.below = [below[0],institution(below[1])];
    return item;
  }
  const grouped = new Map(),
    urlUsers = new Map(),
    emailUsers = new Map();
  for (const s of records) {
    const key = compact(s.name),
      lab = ref(s);
    if (!grouped.has(key)) grouped.set(key, []);
    const email = !s.invalidEmail && !shared(s.email) ? s.email : "";
    index(urlUsers, lab.url, key);
    index(emailUsers, email, key);
    grouped.get(key).push({ ...s, ...lab, email });
  }
  const counts = {
    placeholder: 0,
    missing: 0,
    variant: 0,
    distinct: 0,
    linked: 0,
    unresolved: 0,
  };
  const totals = {
    groups: 0,
    rows: 0,
    blankGroups: 0,
    blankRows: 0,
    faculty: 0,
    lab: 0,
    mail: 0,
    conflictingMail: 0,
    sharedLab: 0,
    nonEmptyMultiple: 0,
    commonFaculty: 0,
    commonLab: 0,
    commonMail: 0,
  };
  const groups = [];
  const cache = new Map();
  const canonical = (s) => {
    if (!cache.has(s)) cache.set(s, schoolKey(s));
    return cache.get(s);
  };
  for (const [key, rows] of grouped) {
    const bySchool = new Map();
    for (const r of rows) {
      const orig = compact(r.school);
      if (!bySchool.has(orig)) bySchool.set(orig, []);
      bySchool.get(orig).push(r);
    }
    if (bySchool.size < 2) continue;
    const rawN = bySchool.size;
    const keys = uniq([...bySchool.keys()].map(canonical));
    const gaps = rows.filter((r) => !canonical(r.school)).length;
    const exactBlank = bySchool.get("")?.length || 0;
    const domains = new Map(),
      common = new Map(),
      mails = new Map(),
      faculties = new Map(),
      byDomain = new Map();
    const urlIds = new Map(),
      mailIds = new Map();
    let sharedUrl = false;
    for (const r of rows) {
      const orig = compact(r.school),
        s = canonical(r.school);
      if (r.url && urlUsers.get(r.url).size > 1) sharedUrl = true;
      if (!s) continue;
      index(domains, s, r.domain);
      index(byDomain, r.domain, s);
      if (r.url && urlUsers.get(r.url).size === 1) {
        index(common, r.url, orig);
        if (!urlIds.has(r.url)) urlIds.set(r.url, urlIds.size + 1);
      }
      if (r.email && emailUsers.get(r.email).size === 1) {
        index(mails, r.email, orig);
        if (!mailIds.has(r.email)) mailIds.set(r.email, mailIds.size + 1);
      }
      if (r.faculty && !missing.test(normal(r.faculty)))
        index(faculties, normal(r.faculty), orig);
    }
    const actual = [...bySchool.keys()].filter((k) => canonical(k)).length;
    const sameLab = covers(common, actual),
      sameMail = covers(mails, actual);
    const sameFaculty = covers(faculties, actual);
    const separate =
      keys.length > 1 &&
      keys.every((s) => domains.get(s)?.size > 0) &&
      [...byDomain.values()].every((x) => x.size === 1);
    const inconsistent = mails.size > 1;
    const badName =
      missing.test(normal(key)) ||
      /^(教授|教授姓名|老师|先生|未联系|未发送|待确认|待核实|姓名|学校|担当者|教授名|研究室|事务室|同上|无名|联系中|招生办|教务|教授名单|未找到|未決定|[0-9]+)$/.test(
        normal(key),
      ) ||
      printable(rows[0].name) === "〔原表核对〕";
    const category = badName
      ? "placeholder"
      : keys.length <= 1 && gaps
        ? "missing"
        : keys.length === 1
          ? "variant"
          : inconsistent
            ? "unresolved"
            : sameMail || sameLab
              ? "linked"
              : separate
                ? "distinct"
                : "unresolved";
    counts[category]++;
    totals.groups++;
    totals.rows += rows.length;
    totals.blankGroups += Number(exactBlank > 0);
    totals.blankRows += exactBlank;
    totals.nonEmptyMultiple += Number(rawN - Number(exactBlank > 0) >= 2);
    totals.faculty += Number(rows.some((r) => r.faculty));
    totals.lab += Number(rows.some((r) => r.lab));
    totals.mail += Number(rows.some((r) => r.email));
    totals.conflictingMail += Number(inconsistent);
    totals.sharedLab += Number(sharedUrl);
    totals.commonLab += Number(sameLab);
    totals.commonMail += Number(sameMail);
    totals.commonFaculty += Number(sameFaculty);
    const schools = [...bySchool.entries()]
      .map(([orig, items]) => ({
        label: printable(items[0].school) || "〔空白〕",
        canonical: printable(canonical(orig)) || "〔缺失〕",
        count: items.length,
        faculties: uniq(items.map((r) => printable(r.faculty))),
        domains: uniq(items.map((r) => r.domain)),
        labs: uniq(items.map((r) => urlIds.get(r.url))),
        context: items.map(context),
        emails: uniq(items.map((r) => mailIds.get(r.email))),
        sources: items.map((r) => [
          r.file,
          r.row,
          urlIds.get(r.url) || 0,
          mailIds.get(r.email) || 0,
        ]),
      }))
      .sort(
        (a, b) => b.count - a.count || a.label.localeCompare(b.label, "zh"),
      );
    groups.push({
      category,
      name: printable(rows[0].name),
      schools,
      count: rows.length,
      sameLab,
      sameMail,
      sameFaculty,
      inconsistent,
      sharedUrl,
      gaps,
      distinct: keys.length,
    });
  }
  groups.sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh"),
  );
  let baseline;
  if (
    previous?.mode === "preview" &&
    previous.done &&
    !previous.error &&
    previous.totals
  ) {
    const before = new Map(previous.files.map((f) => [f.id, f]));
    let added = 0,
      changed = 0,
      unverified = 0,
      changedOutcome = 0;
    for (const f of files) {
      const old = before.get(f.id);
      if (!old) {
        added++;
        continue;
      }
      before.delete(f.id);
      if (!f.version || !old.version) unverified++;
      else if (f.version !== old.version) changed++;
      if (f.error !== old.error || f.rows !== old.rows) changedOutcome++;
    }
    baseline = {
      started: previous.started,
      groups: previous.totals.sameNameDifferentSchool,
      added,
      changed,
      removed: before.size,
      unverified,
      changedOutcome,
    };
  }
  return { groups, counts, totals, baseline };
}
