import { randomUUID } from "node:crypto";
import { compact, digest } from "./professor-ai.mjs";
import { driveCredential } from "./professor-credential.mjs";
import {
  driveSession,
  isCatalog,
  listCatalogBooks,
  readCatalogBook,
  readProgressBook,
} from "./professor-drive.mjs";
import { parseCatalog, link, inventoryFormats } from "./professor-catalog.mjs";
import { emailOf, shared, parseProgressBook } from "./professor-records.mjs";
import { change, snapshot, requireValue as check } from "./professor-store.mjs";

const schema = "application-school-v1";
const scopeKey = (roots) => digest([schema, ...roots]);
const identity = (s) => JSON.stringify([compact(s.school), compact(s.name), compact(s.email)]);
const info = (stage, data) => console.info("professor-catalog", stage, JSON.stringify(data));
const byFile = (f) => [f.id, f.version, f.name, f.parent];
const manifest = (files) => digest(files.map(byFile).sort((a, b) => a[0].localeCompare(b[0])));
const add = (map, k, v) => {
  if (!map.has(k)) map.set(k, new Set());
  map.get(k).add(v);
};
async function parallel(files, fn) {
  let i = 0;
  async function worker() {
    while (i < files.length) {
      const n = i++;
      await fn(files[n], n);
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
}

// The mail monitor checks only enabled progress workbooks. Its comparison rows
// are ephemeral. Only binding metadata is kept, never a catalog record.
async function verifyWrites(files, targets, state, headers, adapters) {
  const inventory = new Map(files.filter((f) => !isCatalog(f.name)).map((f) => [f.id, f]));
  const transient = { files: new Map(), people: new Map(), sources: new Map() };
  const reports = [];
  for (const old of state.files.values()) {
    if (old.catalog || !old.student || !old.service) continue;
    const { id, student, service, title, version, issue } = old;
    transient.files.set(id, { id, student, service, title, version, issue, mailOnly: true });
  }
  await parallel(targets, async (t) => {
    const id = t.file,
      f = inventory.get(id),
      prior = transient.files.get(id);
    const item = {
      id,
      student: t.student,
      service: t.service,
      mailOnly: true,
      title: f?.name || prior?.title || "",
      version: f?.version || "",
      editable: !!f?.capabilities?.canEdit,
    };
    if (prior && (prior.student !== t.student || prior.service !== t.service)) {
      reports.push({ id, error: "文件原有归属冲突" });
      return;
    }
    if (!f) item.issue = "授权目录未找到工作进程表";
    else
      try {
        const book = await parseProgressBook(await (adapters.readProgress || readProgressBook)(f, headers));
        for (const row of book.records) {
          const key = id + "#" + row.row;
          transient.people.set(key, true);
          transient.sources.set(key, {
            ...row,
            file: id,
            professor: key,
            student: t.student,
            service: t.service,
            version: f.version,
          });
        }
      } catch {
        item.issue = "Excel 读取或模板异常";
      }
    transient.files.set(id, item);
    reports.push({ ...item, error: item.issue, imported: !item.issue });
  });
  return { transient, reports };
}

export function eligible(s) {
  return !!(
    s.catalog &&
    s.school &&
    s.faculty &&
    s.major &&
    emailOf(s.email) &&
    s.name &&
    s.title &&
    s.keywords &&
    link(s.reference) &&
    link(s.lab)
  );
}

// Match complete rows by school, name and email. Preserve administrator edits
// and explicit splits only within the new dataset and a stable identity.
export function assemble(state, files, rows, bindings) {
  const prior = new Map(),
    ids = new Map(),
    names = new Map(),
    addresses = new Map();
  for (const s of state.sources.values())
    if (s.catalog) {
      add(ids, identity(s), s.professor);
      const key = JSON.stringify([s.file, s.sheet, identity(s)]);
      if (!prior.has(key)) prior.set(key, []);
      prior.get(key).push(s);
    }
  const next = { files: new Map(bindings), sources: new Map(), people: new Map(), choices: new Map() };
  for (const f of files)
    if (!f.error) next.files.set(f.id, { id: f.id, title: f.title, catalog: true, version: f.version });
  for (const s of rows) {
    check(eligible(s) && next.files.get(s.file)?.catalog, "申请校信息库来源校验失败");
    add(names, compact(s.name), identity(s));
    add(addresses, compact(s.email), identity(s));
  }
  for (const s of rows) {
    const key = identity(s);
    const pool = prior.get(JSON.stringify([s.file, s.sheet, key])) || [];
    const idx = pool.findIndex((x) => x.hash === s.hash);
    const prev = idx >= 0 ? pool.splice(idx, 1)[0] : pool.length === 1 ? pool.pop() : undefined;
    const known = ids.get(key);
    const professor = prev?.professor || (known?.size === 1 ? [...known][0] : randomUUID());
    add(ids, key, professor);
    const ambiguous =
      names.get(compact(s.name)).size > 1 || addresses.get(compact(s.email)).size > 1 || shared(s.email);
    const id = prev?.id || randomUUID();
    next.people.set(professor, state.people.get(professor) || { id: professor });
    next.sources.set(id, { ...s, professor, id, ambiguous, historical: true });
  }
  for (const [id, c] of state.choices) {
    const valid = c.ids.filter((k) => next.people.has(k));
    if (valid.length) next.choices.set(id, { ...c, ids: valid });
  }
  return next;
}

export function catalogScanner(db, store, env = process.env, adapters = {}) {
  const roots = (env.PROFESSOR_DRIVE_ROOTS || "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .sort();
  const scope = scopeKey(roots),
    allowImport = env.PROFESSOR_IMPORT === "1";
  const hourly = !!(roots.length && allowImport && env.PROFESSOR_SYNC === "1");
  let working,
    closed = false,
    timer;
  const read = async (id) => {
    const row = await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(id).first();
    const result = row && JSON.parse(row.data);
    return result?.scope === scope ? result : null;
  };
  const latest = () => read("catalog:report"),
    baseline = () => read("catalog:live");
  const save = (key, data) =>
    db
      .prepare(
        "INSERT INTO professor_runs(id,started,data) VALUES(?,0,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
      )
      .bind("catalog:" + key, JSON.stringify(data));
  async function run(mode, actor, reviewId) {
    const formal = mode !== "preview";
    const batch = {
      catalog: true,
      id: randomUUID(),
      mode,
      scope,
      actor,
      started: Date.now(),
      files: [],
      done: false,
    };
    const pulse = (step, error) => {
      if (formal) store.monitor?.pulse("directory", step, error);
    };
    pulse("start");
    let published = false;
    try {
      check(roots.length && (!formal || allowImport), "未开启教授库导入");
      const previous = await read("catalog:active");
      const review = mode === "import" ? await latest() : null;
      if (mode === "import")
        check(
          review?.id === reviewId && review.mode === "preview" && review.done && !review.error,
          "请重新试扫描",
        );
      // Only compare a selected workbook on migration. Never write IDs or cell contents to logs.
      const auditKey=env.PROFESSOR_CATALOG_VERIFY;
      const compare = formal && previous && !previous?.checkedLinks && /^[a-f0-9]{24}$/.test(auditKey||"");
      const selected=compare && previous.files.find(f=>digest(["review", f.id]).slice(0,24)===auditKey);
      function stats(file,data) {
        const src=[...data.sources.values()].filter(s=>s.catalog&&s.file===file.id);
        const skipped=file.rejected||[];
        return {readable:!file.error,headerProblem:file.bad||"",sheets:file.sheets||0,
          scanned:file.rows+skipped.length,accepted:file.rows,stored:src.length,
          people:new Set(src.map(s=>s.professor)).size,onlyI:skipped.filter(r=>r[2]==="I").length,
          missingD:skipped.filter(r=>r[2].includes("D")).length,issues:file.issues,
          blankLab:src.filter(s=>!s.lab).length};
      }
      if (compare) info("workbook-before", selected ? stats(selected,await snapshot(db)):{found:false});
      const account = adapters.account || driveCredential(store, env).account;
      const auth = () => (adapters.auth || driveSession)(account, fetch, true);
      const headers = await auth();
      const targets = formal
        ? store.all("SELECT file,student,service FROM professor_targets WHERE enabled=1")
        : [];
      const progressIds = new Set(targets.map((t) => t.file));
      const inventory = (h) => (adapters.list || listCatalogBooks)(roots, h, fetch, progressIds);
      const all = await inventory(headers);
      const books = all.filter((f) => isCatalog(f.name)).sort((a, b) => a.id.localeCompare(b.id));
      check(books.length && new Set(books.map((f) => f.id)).size === books.length, "申请校信息库文件清单异常");
      batch.manifest = manifest(books);
      if (review) check(batch.manifest === review.manifest, "文件版本已变化，请重新试扫描");
      const state = await snapshot(db);
      const old = new Map();
      const oldCount = state.people.size;
      for (const s of state.sources.values())
        if (s.catalog) {
          if (!old.has(s.file)) old.set(s.file, []);
          old.get(s.file).push(s);
        }
      const cache = new Map(previous?.files?.map((f) => [f.id, f]));
      if (mode==="sync" && !adapters.manual && !adapters.account && !previous?.checkedLinks) {
        const probe=inventoryFormats();
        const sorted=[...books].sort((a,b)=>Number(!!cache.get(b.id)?.bad)-Number(!!cache.get(a.id)?.bad));
        let count=0,failures=0;
        info("examining",{files:books.length});
        await parallel(sorted,async f=>{
          if(closed||!cache.get(f.id)?.bad && f.id!==selected?.id)return;
          try{await parseCatalog(await readCatalogBook(f,headers),wb=>probe.inspect(wb,!!cache.get(f.id)?.bad,f.id===selected?.id))}
          catch{failures++}
          if(++count%100===0){pulse("progress");info("examining",{count,failures})}
        });
        if(!closed){probe.dump();info("examined",{count,failures});batch.checkedLinks=!failures}
      } else if(previous?.checkedLinks)batch.checkedLinks=true;
      const rows = [],
        issues = {},
        mismatches = {};
      let processed = 0,
        transientErrors = 0;
      info("inventory", { files: books.length, mode, initial: !previous });
      await parallel(books, async (f, i) => {
        check(!closed, "扫描已停止");
        const item = { id: f.id, title: f.name, version: f.version, rows: 0, rejected: [] };
        const prior = cache.get(f.id);
        if (
          mode === "sync" &&
          prior &&
          prior.version === f.version &&
          prior.title === f.name &&
          ((prior.bad && !state.files.has(f.id)) ||
            (!prior.error &&
              state.files.get(f.id)?.catalog &&
              state.files.get(f.id).version === f.version &&
              prior.rows === (old.get(f.id)?.length || 0)))
        ) {
          Object.assign(item, prior, { unchanged: true });
          for (const s of old.get(f.id) || []) rows.push({ ...s, modified: f.modifiedTime || "" });
        } else
          try {
            const book = await parseCatalog(await (adapters.read || readCatalogBook)(f, headers));
            if (!book.sheets) {
              item.error = "表头不匹配 · " + book.bad;
              item.bad = book.bad;
            } else {
              item.rows = book.records.length;
              item.rejected = book.rejected;
              item.issues = book.issues;
              item.sheets = book.sheets;
              for (const s of book.records)
                rows.push({ ...s, catalog: true, file: f.id, version: f.version, modified: f.modifiedTime || "" });
            }
          } catch (e) {
            item.error = "文件读取失败，请核对格式或访问权限";
            if (
              prior?.rows ||
              /^Google Drive|^Excel 位置|^fetch failed|^The operation was aborted/.test(e.message) ||
              e.name === "TimeoutError"
            )
              transientErrors++;
          }
        if (item.bad) mismatches[item.bad] = (mismatches[item.bad] || 0) + 1;
        for (const [key, n] of Object.entries(item.issues || {})) issues[key] = (issues[key] || 0) + n;
        batch.files[i] = item;
        if (++processed % 60 === 0) {
          pulse("progress");
          info("reading", { processed, accepted: rows.length });
        }
      });
      rows.sort(
        (a, b) =>
          b.modified.localeCompare(a.modified) ||
          a.file.localeCompare(b.file) ||
          a.sheet.localeCompare(b.sheet) ||
          a.row - b.row,
      );
      const rejected = batch.files.reduce((n, f) => n + f.rejected.length, 0);
      const incomplete = batch.files.reduce((n, f) => n + f.rejected.filter((r) => r[3]).length, 0);
      const totals = (batch.totals = {
        files: books.length,
        incomplete,
        formatOnly: rejected - incomplete,
        readable: batch.files.filter((f) => !f.error).length,
        failed: batch.files.filter((f) => f.error).length,
        rows: rows.length,
        rejected,
        unchanged: batch.files.filter((f) => f.unchanged).length,
        issues,
        transientErrors,
      });
      info("validated", { ...totals, mismatches, withRows: batch.files.filter((f) => f.rows).length });
      check(!closed && !transientErrors, "部分文件在读取期间变化或暂时不可访问，保留上次成功版本");
      check(
        rows.length > 0 || (previous && totals.readable && !totals.failed),
        "没有可发布的完整记录，保留原版本",
      );
      pulse("progress");
      const audit = formal ? await verifyWrites(all, targets, state, headers, adapters) : null;
      const next = assemble(state, batch.files, rows, audit?.transient.files);
      totals.people = next.people.size;
      totals.duplicates = rows.length - totals.people;
      batch.done = true;
      batch.finished = Date.now();
      if (!formal) {
        await save("report", batch).run();
        return batch;
      }
      if (!previous || mode === "import" || totals.unchanged < books.length) {
        const after = (await inventory(await auth())).filter((f) => isCatalog(f.name));
        check(manifest(after) === batch.manifest, "扫描期间文件发生变化，将重新核对");
      }
      check(!closed, "扫描已停止");
      const first = !previous;
      const receipt = { ...batch, cutover: first ? state.seq + 1 : previous.cutover };
      const extra = [
        save("active", receipt),
        save("report", batch),
        save("live", { id: batch.id, scope, started: batch.started, cutover: receipt.cutover }),
      ];
      const revision = state.seq;
      await change(
        db,
        state,
        {
          actor,
          action: first ? "切换申请校信息库" : "同步申请校信息库",
          batch: batch.id,
          reason: totals.people + " 份档案 · " + rows.length + " 行",
          extra,
        },
        (s) => Object.assign(s, next),
      );
      if (state.seq === revision) await db.batch(extra);
      published = true;
      store.monitor?.formal({ ...batch, files: audit.reports }, audit.transient, store);
      const saved = await snapshot(db);
      const verified =
        saved.sources.size === rows.length &&
        saved.people.size === totals.people &&
        [...saved.sources.values()].every(
          (s) => eligible(s) && saved.files.get(s.file)?.catalog && saved.people.has(s.professor),
        );
      const invalidSources = [...saved.sources.values()].filter(
        (s) => !eligible(s) || !saved.files.get(s.file)?.catalog,
      ).length;
      const differentSchools = new Map();
      for (const s of saved.sources.values()) add(differentSchools, compact(s.name), compact(s.school));
      info("readback", {
        verified,
        people: saved.people.size,
        rows: saved.sources.size,
        previous: oldCount,
        invalidSources,
        sameNameAcrossSchools: [...differentSchools.values()].filter((v) => v.size > 1).length,
        withExtras: [...saved.sources.values()].filter((s) => s.extra?.some((x) => x.value)).length,
        mailChecks: audit.reports.length,
        mailIssues: audit.reports.filter((r) => r.error).length,
        interval: hourly ? 60 : null,
      });
      check(verified, "入库回读异常");
      pulse("success");
    } catch (e) {
      batch.done = true;
      batch.error = e.publicStatus ? e.message : "扫描或提交失败，请核查授权和文件版本";
      batch.finished = Date.now();
      info("failed", {
        published,
        issue: batch.error,
        code: /^[A-Z0-9_]{3,22}$/.test(e.code) ? e.code : undefined,
      });
      pulse("failed", batch.error);
      batch.files = batch.files.filter(Boolean);
      if (!closed) await save("report", batch).run();
    }
    return batch;
  }
  function start(...args) {
    check(!working && !closed, "已有扫描任务进行中", 409);
    working = run(...args).finally(() => {
      working = null;
    });
    return working;
  }
  const tick = () =>
    !working && !closed ? start("sync", "system").catch(() => info("error", {})) : Promise.resolve();
  const ready = hourly && !adapters.manual ? tick() : Promise.resolve();
  if (hourly && !adapters.manual) {
    timer = setInterval(tick, 3600000);
    timer.unref();
  }
  return {
    catalog: true,
    ready,
    latest,
    baseline,
    start,
    get running() {
      return !!working;
    },
    configured: !!roots.length,
    hourly,
    allowImport,
    close() {
      closed = true;
      clearInterval(timer);
      return working;
    },
  };
}
