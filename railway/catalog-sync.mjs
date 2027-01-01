import { address, groupBox, personKey, institution } from "./professor-address.mjs";
import { census } from "./university-census.mjs";
import { supplement } from "./university-supplement.mjs";
import { launchWindow, issue, windowKey } from "./university-window.mjs";
import { keywordsOf, keywordStats, keywordLimit } from "./professor-keywords.mjs";
import { wave } from "./university-cohort.mjs";
import { launchUniversity } from "./university-worker.mjs";
import { randomUUID } from "node:crypto";
import { compact, digest } from "./professor-ai.mjs";
import { driveCredential } from "./professor-credential.mjs";
import {
  driveSession,
  isCatalog,
  validDriveId,
  listCatalogBooks,
  readCatalogBook,
} from "./professor-drive.mjs";
import { parseCatalog, catalogEmail } from "./professor-catalog.mjs";
import { personal } from "./professor-email-type.mjs";
import { change, snapshot, sourceRows, requireValue as check } from "./professor-store.mjs";

import { historyBatches, appendHistory, historyStats } from "./catalog-history.mjs";
import { runReview } from "./professor-review.mjs";

const parserVersion = 2;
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

export function eligible(s) {
  return !!(s.catalog && s.school && s.faculty && s.email && catalogEmail(s.email) === s.email && s.name);
}

// Match complete rows by school, name and email. Preserve administrator edits
// and explicit splits only within the new dataset and a stable identity.
export function assemble(state, files, rows, bindings) {
  const variants=new Map();
  const variant=p=>{
    const mail=address(p.email);
    if(!mail||!personal(mail,state.rules)||groupBox(mail)||!p.school||!p.name)return;
    const key=personKey(p.name),school=institution(p);
    if(key&&school&&!/^x+$/.test(school))return JSON.stringify([mail,school,key]);
  };
  const remember=(p,id)=>{const k=variant(p);if(k)add(variants,k,id)};
  const prior = new Map(),
    ids = new Map(),
    names = new Map(),
    addresses = new Map();
  for (const s of sourceRows(state))
    if (s.catalog) {
      add(ids, identity(s), s.professor);
      remember({...s,...state.people.get(s.professor)?.edits},s.professor);
      const key = JSON.stringify([s.file, s.sheet, identity(s)]);
      if (!prior.has(key)) prior.set(key, []);
      prior.get(key).push(s);
    }
  const groups = new Map();
  const next = { files: new Map(bindings), sources: new Map(), people: new Map(), choices: new Map() };
  for (const [id, person] of state.people) {
    if(person.merged && person.addressArchive)next.people.set(id,person);
    if (person.merged || (!person.manual && !person.mailFields && !person.mailEvents?.length)) continue;
    next.people.set(id, person);
    const effective={...person.mailIdentity,...person.mailFields,...person.manual,...person.edits};
    add(ids, identity(effective), id);
    remember(effective,id);
  }
  for (const f of files)
    if (!f.error)
      next.files.set(f.id, {
        id: f.id,
        title: f.title,
        catalog: true,
        version: f.version,
        modified: f.modified || "",
      });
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
    // Never override an existing binding or collapse a previous manual split.
    const known = personal(s.email,state.rules) ? ids.get(key) || variants.get(variant(s)) : undefined;
    const professor = prev?.professor || (known?.size === 1 ? [...known][0] : randomUUID());
    add(ids, key, professor);
    if(!state.people.has(professor))remember(s,professor);
    const ambiguous =
      names.get(compact(s.name)).size > 1 || addresses.get(compact(s.email)).size > 1 || !personal(s.email,state.rules);
    const id = prev?.id || randomUUID();
    next.people.set(professor, state.people.get(professor) || { id: professor });
    const k = professor + "|" + s.hash;
    if (groups.has(k)) {
      const first = groups.get(k);
      (first.copies ??= []).push([id, s.file, s.sheet, s.row]);
    } else {
      // Keep the original evidence and its digest for identity, deduplication
      // and rollback. Apply the same rule to cached, history and new rows.
      const short = s.keywords?.length>keywordLimit && Array.from(s.keywords).length>keywordLimit
        ? {originalKeywords:s.keywords,keywords:keywordsOf(s.keywords)} : {};
      const first = { ...s, ...short, professor, id, ambiguous, historical: true };
      groups.set(k, first);
      next.sources.set(id, first);
    }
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
  let reviewAttempted=false;
  const hourly = !!(roots.length && allowImport && env.PROFESSOR_SYNC === "1");
  let universityTask;
  let windowTask, recovery;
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
  async function startWindow(saved){
    if (!env.PROFESSOR_TEN_HOUR_SEEDS || closed || windowTask) return;
    const retry=()=>{
      if(closed||recovery)return;
      recovery=setTimeout(async()=>{
        recovery=null;
        if(closed||windowTask)return;
        try{
          if(await db.prepare("SELECT id FROM professor_runs WHERE id=?").bind(windowKey+":complete").first())return;
          if(working){retry();return}
          await startWindow(await snapshot(db));
        }catch{retry()}
      },180000);
      recovery.unref();
    };
    try {
      const job=await launchWindow(db,saved,env,info,()=>closed,()=>!!working);
      if(!job){
        if (!await db.prepare("SELECT id FROM professor_runs WHERE id=?").bind(windowKey+":complete").first()) retry();
        return;
      }
      windowTask=job.run().catch(e=>{info("deep-hold",{reason:issue(e)});retry()}).finally(()=>{windowTask=null});
    }catch(e){info("deep-hold",{reason:issue(e)});if(issue(e)==="transient")retry()}
  }
  async function run(mode, actor, reviewId) {
    const formal = mode !== "preview";
    const batch = {
      catalog: true,
      parserVersion,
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
      const history = historyBatches(env, await read("catalog:history:" + scope));
      batch.historyVersion = digest(Object.keys(history.batches));
      const review = mode === "import" ? await latest() : null;
      if (mode === "import")
        check(
          review?.id === reviewId && review.mode === "preview" && review.done && !review.error,
          "请重新试扫描",
        );
      // Only compare a selected workbook on migration. Never write IDs or cell contents to logs.
      const auditKey = env.PROFESSOR_CATALOG_VERIFY;
      const compare =
        formal && previous && previous.parserVersion !== parserVersion && /^[a-f0-9]{24}$/.test(auditKey || "");
      const selected = compare && previous.files.find((f) => digest(["review", f.id]).slice(0, 24) === auditKey);
      function stats(file, data) {
        const src = [...sourceRows(data)].filter((s) => s.catalog && s.file === file.id);
        const skipped = file.rejected || [];
        return {
          readable: !file.error,
          headerProblem: file.bad || "",
          sheets: file.sheets || 0,
          scanned: file.rows + skipped.length,
          accepted: file.rows,
          stored: src.length,
          people: new Set(src.map((s) => s.professor)).size,
          onlyI: skipped.filter((r) => r[2] === "I").length,
          missingD: skipped.filter((r) => r[2].includes("D")).length,
          issues: file.issues,
          blankLab: src.filter((s) => !s.lab).length,
        };
      }
      if (compare) info("workbook-before", selected ? stats(selected, await snapshot(db)) : { found: false });
      const account = adapters.account || driveCredential(store, env).account;
      const auth = () => (adapters.auth || driveSession)(account, fetch, true);
      const headers = await auth();
      const targets = store.all("SELECT file,student,service FROM professor_targets");
      const progressIds = new Set(targets.map((t) => t.file));
      const inventory = (h) => (adapters.list || listCatalogBooks)(roots, h, fetch, progressIds);
      const all = await inventory(headers);
      // Retire only named Drive IDs from the catalog. Progress sheets and Drive originals stay untouched.
      const excluded = new Set((env.PROFESSOR_CATALOG_EXCLUDED_IDS || "").split(",").map(id => id.trim()).filter(Boolean));
      check([...excluded].every(validDriveId), "教授库排除文件编号无效");
      const include = (f) => isCatalog(f.name) && !excluded.has(f.id);
      const books = all.filter(include).sort((a, b) => a.id.localeCompare(b.id));
      check(books.length && new Set(books.map((f) => f.id)).size === books.length, "申请校信息库文件清单异常");
      batch.manifest = manifest(books);
      if (review) check(review.parserVersion === parserVersion, "字段规则有变，请重新试扫描");
      if (review) check(batch.historyVersion === review.historyVersion, "历史资料已变化，请重新试扫描");
      if (review) check(batch.manifest === review.manifest, "文件版本已变化，请重新试扫描");
      const state = await snapshot(db);
      const old = new Map();
      const oldCount = state.people.size;
      for (const s of sourceRows(state))
        if (s.catalog) {
          if (!old.has(s.file)) old.set(s.file, []);
          old.get(s.file).push(s);
        }
      const cache = new Map(previous?.files?.map((f) => [f.id, f]));
      check([...excluded].every(id => !old.has(id) && !cache.get(id)?.rows),
        "排除清单包含已入库的教授资料，保留原版本");
      const payloads = new Map();
      const rows = [],
        issues = {},
        mismatches = {};
      let processed = 0,
        transientErrors = 0;
      info("inventory", { files: books.length, mode, initial: !previous,
        excluded: all.filter(f => isCatalog(f.name) && excluded.has(f.id)).length });
      await parallel(books, async (f, i) => {
        check(!closed, "扫描已停止");
        const item = { id: f.id, title: f.name, version: f.version, rows: 0, rejected: [] };
        item.modified = f.modifiedTime || "";
        const prior = cache.get(f.id);
        item.legacy = prior?.legacy ?? !!prior?.bad;
        if (
          mode === "sync" &&
          previous?.parserVersion === parserVersion &&
          prior &&
          prior.version === f.version &&
          prior.title === f.name &&
          prior.modified === item.modified &&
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
            item.layouts = book.layouts;
            item.foundMail = book.foundMail;
            item.emailFixed = book.emailFixed;
            item.mapped = book.layouts.some((x) => !x.missing);
            if (!book.sheets) {
              item.error = "未能定位教授资料表头";
              item.bad = book.bad;
            } else {
              item.rows = book.records.length;
              item.rejected = book.rejected;
              item.issues = book.issues;
              item.sheets = book.sheets;
              for (const s of book.records) {
                const previousPayload = payloads.get(s.hash);
                if (!previousPayload) payloads.set(s.hash, s);
                rows.push({
                  ...(previousPayload || s),
                  sheet: s.sheet,
                  row: s.row,
                  catalog: true,
                  file: f.id,
                  version: f.version,
                  modified: f.modifiedTime || "",
                });
              }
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
      payloads.clear();
      const driveRows = rows.length,
        driveUnchanged = batch.files.filter((f) => f.unchanged).length;
      appendHistory(history, batch.files, rows, cache);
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
        files: batch.files.length,
        driveFiles: books.length,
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
      const legacy = batch.files.filter((f) => f.legacy);
      const splitStats = (set) => ({
        files: set.length,
        mapped: set.filter((f) => f.mapped).length,
        recognized: set.filter((f) => !f.error).length,
        contributed: set.filter((f) => f.rows > 0).length,
        rows: set.reduce((n, f) => n + f.rows, 0),
        noMailField: set.filter((f) => !f.error && !f.layouts?.some((x) => x.cols[3])).length,
        noUsableMail: set.filter((f) => !f.error && !f.foundMail).length,
        withUsableMail: set.filter((f) => f.foundMail > 0).length,
        validEmails: set.reduce((n, f) => n + (f.foundMail || 0), 0),
        emailFixed: set.reduce((n, f) => n + (f.emailFixed || 0), 0),
        dOnly: set.reduce((n, f) => n + f.rejected.filter((r) => r[2] === "D").length, 0),
      });
      totals.legacy = splitStats(legacy);
      info("coverage", { old: totals.legacy, all: splitStats(batch.files) });
      info("validated", { ...totals, mismatches, withRows: batch.files.filter((f) => f.rows).length });
      check(!closed && !transientErrors, "部分文件在读取期间变化或暂时不可访问，保留上次成功版本");
      check(driveRows > 0 || (previous && totals.readable && !totals.failed), "没有可发布的完整记录，保留原版本");
      pulse("progress");
      // Keep Drive binding metadata only. No personal workbook contents are read.
      const bindings=new Map([...state.files].filter(([,f])=>!f.catalog&&f.student&&f.service));
      const visible=new Map(all.map(f=>[f.id,f]));
      for(const t of targets){
        const f=visible.get(t.file),prior=bindings.get(t.file);
        if(prior&&(t.student!==prior.student||t.service!==prior.service))continue;
        bindings.set(t.file,{id:t.file,student:t.student,service:t.service,mailOnly:true,
          title:f?.name||prior?.title||"",version:f?.version||"",issue:f?"":"授权目录未找到工作进程表"});
      }
      const next = assemble(state, batch.files, rows, bindings);
      const perBook = new Map();
      for (const src of sourceRows(next)) add(perBook, src.file, src.professor);
      for (const f of batch.files) f.people = perBook.get(f.id)?.size || 0;
      const archived = [...next.people.values()].filter(p=>p.merged).length;
      totals.people = next.people.size-archived;
      info("assembled", { people: totals.people, rows: rows.length, groups: next.sources.size });
      if (selected) {
        const src = batch.files.find((f) => f.id === selected.id);
        if (src) info("workbook-eligible", stats(src, next));
      }
      // Standalone manual profiles have no workbook row to count against.
      totals.duplicates = rows.length - new Set(Array.from(next.sources.values(), s => s.professor)).size;
      batch.done = true;
      batch.finished = Date.now();
      if (!formal) {
        await save("report", batch).run();
        return batch;
      }
      if (!previous || mode === "import" || driveUnchanged < books.length || history.changed) {
        const after = (await inventory(await auth())).filter(include);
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
      if (history.changed) extra.push(save("history:" + scope, { scope, batches: history.batches }));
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

      // Remember one expected catalog row before releasing the in-memory index.
      const probe = sourceRows(next).next().value;
      let sourceMatched = false;
      const expected = rows.length;
      rows.length = 0;
      const prevIds = new Set();
      for (const prior of old.values()) for (const row of prior) prevIds.add(row.professor);
      old.clear();
      next.sources.clear();
      const saved = await snapshot(db);
      const supplemental = historyStats(saved);
      if (supplemental) info("history", { ...supplemental, seeded: history.changed });
      let invalidSources = 0,
        restored = 0,
        invalidMail = 0,
        blankLab = 0,
        withExtras = 0;
      const oldFiles = new Set(legacy.map((f) => f.id)),
        oldPeople = new Set(),
        fileRows = new Map();
      for (const src of sourceRows(saved)) {
        restored++;
        if (probe && src.id === probe.id && src.file && src.sheet && src.row > 0 && src.version && src.professor &&
            ["file","sheet","row","version","hash","professor"].every(k => src[k] === probe[k])) sourceMatched=true;
        const file = saved.files.get(src.file);
        if (!eligible(src) || !file?.catalog || file.version !== src.version || !saved.people.has(src.professor))
          invalidSources++;
        if (!src.email || !catalogEmail(src.email)) invalidMail++;
        if (!src.lab) blankLab++;
        if (src.extra?.some((x) => x.value)) withExtras++;
        if (oldFiles.has(src.file)) oldPeople.add(src.professor);
        fileRows.set(src.file, (fileRows.get(src.file) || 0) + 1);
      }
      const verified =
        restored === expected &&
        saved.people.size === totals.people+archived &&
        invalidSources === 0 &&
        batch.files.every((f) => (fileRows.get(f.id) || 0) === f.rows);
      const differentSchools = new Map();
      for (const s of saved.sources.values()) add(differentSchools, compact(s.name), compact(s.school));
      const selectedNow = selected && batch.files.find((f) => f.id === selected.id);
      if (selectedNow)
        info("workbook-after", {
          ...stats(selectedNow, saved),
          sameVersion: selected.version === selectedNow.version,
        });
      info("readback", {
        legacyPeople: oldPeople.size,
        retained: [...saved.people.keys()].filter((id) => prevIds.has(id)).length,
        blankLab,
        invalidMail,
        verified,
        people: saved.people.size,
        rows: restored,
        previous: oldCount,
        invalidSources,
        sameNameAcrossSchools: [...differentSchools.values()].filter((v) => v.size > 1).length,
        withExtras,
        mailChecks: 0,
        interval: hourly ? 60 : null,
      });
      check(verified, "入库回读异常");
      info("keyword-audit",keywordStats(saved));
      pulse("success");
      store.monitor?.formal({...batch,sourceMatched},saved,store);
      for(const t of targets){
        const f=saved.files.get(t.file);
        store.monitor?.record("file:"+t.service,{at:Date.now(),book:digest(t.file).slice(0,12),
          version:f?.version,code:!f||f.issue?"scope":null});
      }
      store.directoryVerified=Date.now();
      store.onDirectoryVerified?.();
      if(mode==="sync"&&!adapters.manual&&env.PROFESSOR_TEN_HOUR_SEEDS)await startWindow(saved);
      if(mode==="sync"&&!adapters.manual&&!closed&&hourly){
        try {
          const {runAddressReview}=await import("./professor-consolidate.mjs");
          await runAddressReview({db,state:saved,store,info,env,closed:()=>closed});
        }catch(e){info("address-hold",{reason:/^(scope|count|identity|journal|missing|readback|source|choice|verify)$/.test(e.message)?e.message:e.publicStatus===409?"revision":"processing"})}
        try{await census(db,saved,env,info)}
        catch(e){info("followup-hold",{stage:1,reason:e.message==="scope"?"scope":"census"})}
        if(!reviewAttempted&&Date.now()>=Date.parse("2026-12-31T08:40:00Z")&&Date.now()<Date.parse("2027-01-01T04:00:00Z")){
          reviewAttempted=true;
          try{
            const {publish33}=await import("./university-approved33.mjs");
            await publish33({db,state:saved,store,env,closed:()=>closed,info});
          }catch(e){info("approved33-hold",{reason:/^(scope|selection|precheck|journal|readback|publication)$/.test(e.message)?e.message:e.publicStatus===409?"revision":"processing"})}
        }
      }
      if(mode==="sync"&&!adapters.manual&&!closed&&hourly&&Date.now()<Date.parse("2027-01-01T04:00:00Z")){
        try{
          const {audit}=await import("./professor-address-audit.mjs");
          await audit({db,state:saved,store,env,info,closed:()=>closed});
        }catch(e){info("address-review-hold",{reason:["scope","revision","readback"].includes(e.message)?e.message:"processing"})}
      }
      if(mode==="sync"&&!adapters.manual&&!closed&&hourly&&Date.now()<Date.parse("2027-01-01T04:00:00Z")){
        try{
          const {reviewCells}=await import("./professor-cell-review.mjs");
          await reviewCells({db,state:saved,store,env,info,books,closed:()=>closed,read:f=>readCatalogBook(f,headers)});
        }catch(e){info("cell-review-hold",{reason:["scope","revision","readback"].includes(e.message)?e.message:"processing"})}
      }
      if (!closed && mode === "sync" && env.UNIVERSITY_IMPORT_TAG) {
        try {
          await supplement(db,saved,env,info);
        } catch(e) {
          info("supplement-hold",{reason:["size","digest","scope","row","readback","guard"].includes(e.message)?e.message:"batch"});
        }
      }
      if (!closed && !universityTask && mode === "sync" && env.PROFESSOR_UNIVERSITY_WAVE === "20261228-22629") {
        try {
          if (await db.prepare("SELECT id FROM professor_runs WHERE id=?").bind(wave).first()) {
            const task=await launchUniversity(db,saved,info,()=>closed);
            if(task) universityTask=task.run().catch(e=>{
              info("university-hold",{reason:["scope","guard","readback"].includes(e.message)?e.message:"batch"});
            }).finally(()=>{universityTask=undefined});
          }
        } catch {
          info("university-hold",{reason:"scope"});
        }
      }
      if (!closed && mode === "sync" && env.PROFESSOR_REVIEW_ONCE) {
        try {
          await runReview(db, saved, env, info);
        } catch (error) {
          const allowed = ["expired","record","parts","digest","date","guard"];
          info("review-skipped", { reason: allowed.includes(error.message) ? error.message : "transaction" });
        }
      }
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
  // Run the private read-only verifier independently of imports and address decisions.
  let fourTimer;
  async function startFour(){
    if(closed||Date.now()>=Date.parse("2027-01-03T14:00:00Z"))return;
    try{
      const {verifyFour}=await import("./university-four.mjs");
      await verifyFour({load:()=>snapshot(db),store,env,closed:()=>closed,info});
    }catch(e){
      info("faculty-four-hold",{reason:/^(scope|lease|checkpoint|journal|stale)$/.test(e.message)?e.message:"processing"});
      if(!closed){fourTimer=setTimeout(startFour,180000);fourTimer.unref()}
    }
  }
  if(hourly&&!adapters.manual){
    fourTimer=setTimeout(startFour,12000);
    fourTimer.unref();
  }
  let identityTimer,identityWork;
  function scheduleIdentity(delay){
    if(closed||!hourly||adapters.manual)return;
    clearTimeout(identityTimer);
    identityTimer=setTimeout(()=>{
      if(closed)return;
      if(working||identityWork){scheduleIdentity(15000);return}
      identityWork=import("./university-regrade.mjs")
        .then(({regrade})=>regrade({db,env,info,closed:()=>closed}))
        .catch(e=>{
          info("identity-hold",{reason:e.publicStatus===409?"revision":
            /^(scope|snapshot|priority|readback|receipt|totals|shutdown)$/.test(e.message)?e.message:"processing"});
          if(e.publicStatus===409)scheduleIdentity(30000);
        }).finally(()=>{identityWork=undefined});
    },delay);
    identityTimer.unref();
  }
  scheduleIdentity(25000);
  let refreshTimer;
  async function startRefresh(){
    if(closed||Date.now()>=Date.parse("2027-01-08T16:00:00Z"))return;
    try{
      const {runRefresh}=await import("./faculty-refresh-run.mjs");
      await runRefresh({db,store,env,closed:()=>closed,info,busy:()=>!!working||!!identityWork});
    }catch(e){
      info("faculty-refresh-hold",{reason:e.publicStatus===409?"revision":
        /^(lease|checkpoint|scope|visibility|shutdown|readback)$/.test(e.message)?e.message:"processing"});
      if(!closed){refreshTimer=setTimeout(startRefresh,130000);refreshTimer.unref()}
    }
  }
  if(hourly&&!adapters.manual){
    refreshTimer=setTimeout(startRefresh,10000);
    refreshTimer.unref();
  }
  let individualTimer;
  async function startIndividual(){
    if(closed||Date.now()>=Date.parse("2027-01-08T16:00:00Z"))return;
    try{
      const {runIndividual}=await import("./university-individual.mjs");
      const finished=await runIndividual({load:()=>snapshot(db),store,env,closed:()=>closed,info});
      if(finished)scheduleIdentity(1000);
    }catch(e){
      info("individual-hold",{reason:/^(scope|lease|checkpoint|journal|stale|source)$/.test(e.message)?e.message:"processing"});
      if(!closed){individualTimer=setTimeout(startIndividual,200000);individualTimer.unref()}
    }
  }
  if(hourly&&!adapters.manual){
    individualTimer=setTimeout(startIndividual,15000);
    individualTimer.unref();
  }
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
      clearTimeout(fourTimer);
      clearTimeout(individualTimer);
      clearTimeout(refreshTimer);
      clearTimeout(identityTimer);
      clearTimeout(recovery);
      return identityWork?Promise.all([working,identityWork]):working;
    },
  };
}
