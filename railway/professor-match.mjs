import { Converter } from "opencc-js";

let simplify;
const norm = (value) =>
  String(value ?? "")
    .normalize("NFKC")
    .replace(/[⭐★☆\uFE0F\u200b\s]/gu, "")
    .replace(/\([a-zA-ZüÜāáǎàēéěèīíǐìōóǒòūúǔù]{1,16}\)$/u, "");
const fold = (value) => (simplify ??= Converter({ from: "tw", to: "cn" }))(norm(value)).toLowerCase();
const bare = (name) => fold(name).replace(/[·•・.]/g, "");
export const nameKey = bare;
const shortName = (name) => fold(name).split(/[·•・]/)[0];
const suffix = /进学部工作(?:进程)?表/;
const dirName = (dir) =>
  fold(dir)
    .replace(/^\d+[-_.、]*/, "")
    .replace(/\(.*/, "");
export function studentFolderMatches(name, studentFolder) {
  const key = bare(name);
  return key.length >= 2 && bare(dirName(studentFolder)) === key;
}
const stripYear = (s) => s.replace(/\([^()]*\d{2}年[^()]*\)/g, "");
const fileName = (s) =>
  stripYear(fold(s).replace(/\.xlsx$/i, ""))
    .replace(suffix, "")
    .replace(/\(模板\)|^模板$/g, "")
    .replace(/^[-_—]+|[-_—]+$/g, "");
export const unnamedWorkbook = (f) =>
  /\.xlsx$/i.test(f.name) && suffix.test(fold(f.name)) && !fileName(f.name) && !f.path?.length;
export const validId = (id) => typeof id === "string" && /^[\w-]{20,120}$/.test(id);

export function fileId(url) {
  const match =
    /^https:\/\/(?:docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/|drive\.google\.com\/file\/d\/)([\w-]{20,120})(?:\/(?:edit|view|preview))?\/?(?:[?#].*)?$/.exec(
      String(url).trim(),
    );
  return match?.[1] || "";
}

export function periods(label) {
  const text = norm(label);
  const result = new Set();
  let year;
  for (const m of text.matchAll(/((?:20)?\d{2})年|((?:20)\d{2})[-./](0?[1-9]|1[0-2])(?!\d)|([01]?\d)月/g)) {
    if (m[1]) {
      year = m[1].length === 2 ? "20" + m[1] : m[1];
      continue;
    }
    if (m[2]) year = m[2];
    const month = Number(m[3] || m[4]);
    if (year && month > 0 && month <= 12) result.add(year + "-" + String(month).padStart(2, "0"));
  }
  return [...result];
}

export function legacyMatch(title, expected) {
  return !!expected && fold(title) === fold(expected);
}

// Missing dates are only tolerated for one application across the student's
// history, with three independent full-name matches in the configured tree.
export function bindingChecks(row, book, root, history) {
  const c = row.candidates[0];
  if (!c || c.blocked || row.candidates.length !== 1) return ["需要唯一可读取的工作簿"];
  const notes = ["目录未标明申请批次", "目标年月待补", "姓名存在简繁体或写法差异"];
  const problems = c.issues.filter((issue) => !notes.includes(issue));
  const key = bare(row.name);
  if (
    !root ||
    book.ancestors?.[2] !== root ||
    book.ancestors.indexOf(root) !== 2 ||
    !/^\d{2,}[-_.、]*\D/u.test(norm(book.path[1]))
  )
    problems.push("需要核对编号目录层级");
  if (
    key.length < 2 ||
    bare(fileName(book.name)) !== key ||
    [0, 1].some((i) => bare(dirName(book.path[i])) !== key)
  )
    problems.push("表名和两级目录需与学生全名一致");
  if (
    /旧版|历史|过期|归档|作废|备份|副本|测试|模板|撤销|取消|退费|结单|已合格|backup|archive|test|copy|~\$/i.test(
      fold([book.name, ...book.path.slice(0, 2)].join(" ")),
    )
  )
    problems.push("请核实工作簿是否在用");
  if (!book.version) problems.push("无法核对工作簿版本");
  if (history !== 1) problems.push("存在同名或多份申请记录");
  for (const label of [book.name, ...book.path.slice(0, 2)]) {
    const terms = periods(label);
    if (terms.length && row.targets.length && !terms.some((term) => row.targets.includes(term)))
      problems.push("申请批次不符");
  }
  return [...new Set(problems)];
}

// Titles and parent names generate suggestions only. A confirmed file ID is the sole write target.
export function matchBooks(roster, files, bound = [], { linkOnly = false } = {}) {
  const byId = new Map(bound.map((t) => [t.file, t]));
  const byService = new Map(bound.map((t) => [t.service, t]));
  const accessible = new Map(files.map((f) => [f.id, f]));
  const people = roster
    .map((r) => ({ ...r, key: bare(r.name), alias: bare(shortName(r.name)) }))
    .filter((r) => r.key);
  const byName = new Map();
  for (const p of people) byName.set(p.key, (byName.get(p.key) || 0) + 1);
  const books = [
    ...new Map(
      files
        .filter((f) => validId(f.id) && /\.xlsx$/i.test(f.name) && suffix.test(fold(f.name)))
        .map((f) => [f.id, f]),
    ).values(),
  ].map((f) => {
    const key = bare(fileName(f.name));
    const dirs = (f.path || []).map(dirName).map(bare);
    const dates = periods([f.name, ...(f.path || []).slice(0, 1)].join(" "));
    return { ...f, key, dirs, dates };
  });
  const claims = new Map();
  const result = people.map((p) => {
    const t = byService.get(p.service);
    const base = {
      student: p.student,
      service: p.service,
      name: p.name,
      targets: p.targets,
      phase: p.phase,
      mail: p.mail,
    };
    if (t && t.student === p.student) {
      const file = accessible.get(t.file);
      const access = !file
        ? "服务账号未找到已绑定的工作簿"
        : file.editable
          ? "可编辑"
          : t.enabled
            ? "只读，无法写入 Excel"
            : "只读";
      return {
        ...base,
        state: "bound",
        bound: t.file,
        enabled: !!t.enabled,
        access,
        issue: t.issue || "",
        candidates: [],
      };
    }
    const candidates = [];
    for (const b of books) {
      const viaFolder = b.dirs.includes(p.key);
      const same = b.key === p.key;
      const alias = p.alias !== p.key && b.key.length >= 2 && p.alias.startsWith(b.key);
      const possibleTypo = b.key.length === p.key.length + 1 && b.key.startsWith(p.key) && p.key.length >= 3;
      if (!same && !viaFolder && !alias && !possibleTypo) continue;
      const issues = [];
      if (!same) issues.push(!b.key ? "文件未写姓名" : alias ? "姓名为简称" : "姓名需核对");
      if (same && !norm(b.name).toLowerCase().includes(norm(p.name).toLowerCase()))
        issues.push("姓名存在简繁体或写法差异");
      if (byName.get(p.key) > 1) issues.push("同名或多份申请服务");
      const other = b.key !== p.key && byName.has(b.key);
      if (other) issues.push("文件名属于另一名学生");
      if (b.dirs.some((d) => d && d !== p.key && byName.has(d))) issues.push("上级目录指向其他学生");
      if ((b.path || []).filter((d) => /^\s*\d{2,}\s*\D/.test(d)).length > 1) issues.push("学生目录嵌套");
      if (!p.targets.length) issues.push("目标年月待补");
      else if (b.dates.length && !b.dates.some((d) => p.targets.includes(d))) issues.push("申请批次不符");
      if (!b.path?.length) issues.push("无法核对上级目录");
      else if (!viaFolder && !alias && b.dirs[0] && b.dirs[0] !== p.key) issues.push("目录姓名需核对");
      if (!b.dates.length && p.targets.length) issues.push("目录未标明申请批次");
      if (fold(b.name).includes("模板")) issues.push("请确认不是空白模板");
      const occupied = byId.has(b.id);
      if (occupied) issues.push("已被其他服务绑定");
      if (!linkOnly && !b.editable) issues.push("需要编辑权限");
      const candidate = {
        file: b.id,
        title: b.name,
        path: b.path || [],
        dates: b.dates,
        issues,
        readonly: !b.editable,
        blocked: occupied || other || (!linkOnly && !b.editable),
      };
      candidates.push(candidate);
      if (!claims.has(b.id)) claims.set(b.id, []);
      claims.get(b.id).push(candidate);
    }
    return { ...base, candidates };
  });
  for (const matches of claims.values())
    if (matches.length > 1) for (const c of matches) c.issues.push("文件对应多名学生或服务");
  for (const row of result) {
    if (row.bound) continue;
    const { candidates } = row;
    if (candidates.length > 1) for (const c of candidates) c.issues.push("找到多份候选文件");
    row.state = !candidates.length
      ? "missing"
      : candidates.some((c) => c.issues.length)
        ? "review"
        : "matched";
  }
  return result;
}
