import { auditCatalog } from "./professor-catalog.mjs";
import { randomUUID } from "node:crypto";
import { compact, digest } from "./professor-ai.mjs";
import { driveCredential } from "./professor-credential.mjs";
import { driveSession, listProgressBooks, readProgressBook } from "./professor-drive.mjs";
import { matchBooks } from "./professor-match.mjs";
import { parseProgressBook, shared } from "./professor-records.mjs";
import { reviewNames } from "./professor-names.mjs";
import { approval, commitInitial, comparePreview, verifyInitial } from "./professor-initial.mjs";
import { change, importBook, snapshot, requireValue } from "./professor-store.mjs";

const safeIssue = (error) =>
  /^(Excel |Google Drive |Google 服务账号|文件原有|资料已变化|目录未配置)/.test(error.message) &&
  error.message.length < 85
    ? error.message
    : "解析或同步失败，需复核";
const count = (obj, k) => {
  obj[k] = (obj[k] || 0) + 1;
};
const sum = (rows, key) => rows.reduce((n, f) => n + (f[key] || 0), 0);

export function reportTotals(files, records) {
  const ok = files.filter((f) => !f.error),
    errors = {},
    missing = {},
    names = new Map(),
    addresses = new Map();
  for (const f of files) {
    if (f.error) count(errors, f.error);
    for (const col of f.missing || []) count(missing, col);
  }
  for (const s of records) {
    const name = compact(s.name),
      school = compact(s.school);
    if (!names.has(name)) names.set(name, new Set());
    names.get(name).add(school);
    if (s.email) {
      if (!addresses.has(s.email)) addresses.set(s.email, new Set());
      addresses.get(s.email).add(name + "|" + school);
    }
  }
  const ambiguous = (s) =>
    !s.school ||
    s.invalidEmail ||
    shared(s.email) ||
    (!s.email && !s.lab) ||
    names.get(compact(s.name)).size > 1 ||
    addresses.get(s.email)?.size > 1;
  return {
    files: files.length,
    readable: ok.length,
    failed: files.length - ok.length,
    errors,
    missing,
    bound: files.filter((f) => f.service).length,
    unbound: files.filter((f) => !f.service).length,
    uniqueNameOnly: files.filter((f) => !f.service && f.matches === 1).length,
    multiple: files.filter((f) => !f.service && f.matches > 1).length,
    unmatched: files.filter((f) => !f.service && !f.matches).length,
    editable: files.filter((f) => f.editable).length,
    active: files.filter((f) => f.active).length,
    activeReadOnly: files.filter((f) => f.active && !f.editable).length,
    readOnly: files.filter((f) => !f.editable).length,
    rows: sum(ok, "rows"),
    invalid: sum(ok, "invalid"),
    excluded: sum(ok, "excluded"),
    emails: sum(ok, "emails"),
    labs: sum(ok, "labs"),
    replyRows: sum(ok, "replies"),
    ambiguousRows: records.filter(ambiguous).length,
    sameNameDifferentSchool: [...names.values()].filter((set) => set.size > 1).length,
    addressConflicts: [...addresses.values()].filter((set) => set.size > 1).length,
    sharedEmails: records.filter((s) => shared(s.email)).length,
    distinctSchoolNames: new Set(
      records.filter((s) => s.school).map((s) => compact(s.school) + "|" + compact(s.name)),
    ).size,
    imported: files.filter((f) => f.imported).length,
    unchanged: files.filter((f) => f.unchanged).length,
  };
}
export function scanner(db, store, env = process.env, adapters = {}) {
  const roots = (env.PROFESSOR_DRIVE_ROOTS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const scope = digest(roots.sort()),
    allowImport = env.PROFESSOR_IMPORT === "1";
  const hourly = !!roots.length && allowImport && env.PROFESSOR_SYNC === "1";
  const log = (kind, details) => console.info("professor-scan", kind, JSON.stringify(details));
  let working = null,
    closed = false,
    timer;
  async function latest() {
    const r = await db.prepare("SELECT data FROM professor_runs ORDER BY started DESC LIMIT 1").first();
    return r ? JSON.parse(r.data) : null;
  }
  // A preview or interrupted sync cannot serve as authorization, nor erase the
  // prior successful import. Check its scope, journal and undo history separately.
  async function baseline() {
    const found = await db.prepare(
      "SELECT data FROM professor_runs WHERE id=(SELECT batch FROM professor_events " +
      "WHERE action='首次全量导入' OR (action='导入' AND actor<>'system') ORDER BY seq DESC LIMIT 1)"
    ).first();
    if (!found) return null;
    const run = JSON.parse(found.data);
    if (run.scope !== scope || run.mode !== "import" || !run.done || run.error) return null;
    if (await db.prepare("SELECT 1 FROM professor_events WHERE action='撤销批次' AND reason LIKE ? LIMIT 1")
      .bind(run.id + " · %").first()) return null;
    return run;
  }
  async function run(mode, actor, reviewId, tag, plan) {
    requireValue(roots.length, "目录未配置");
    const importing = mode !== "preview";
    requireValue(!importing || allowImport || (plan && mode === "import"), "正式导入未开放", 403);
    const review = await latest();
    if (mode === "import")
      requireValue(
        review?.id === reviewId &&
          review.mode === "preview" &&
          review.scope === scope &&
          review.done &&
          !review.error,
        "请先完成并核对只读试扫描",
        409,
      );
    const flags = plan && approval(plan, review, scope);
    const entries = [];
    const batch = { id: plan ? "initial-" + plan.review : randomUUID(), scope, mode, actor, tag, started: Date.now(), files: [], done: false };
    const persist = async () =>
      db
        .prepare(
          "INSERT INTO professor_runs(id,started,data) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
        )
        .bind(batch.id, batch.started, JSON.stringify(batch))
        .run();
    if (!plan) await persist();
    let committed;
    try {
      const account = adapters.account || driveCredential(store, env).account;
      if (!account) throw new Error("Google 服务账号未配置");
      const headers = await (adapters.auth || driveSession)(account, fetch, true);
      const inventory = () => (adapters.list || listProgressBooks)(roots, headers);
      let books = await inventory();
      const refresh = plan?.rescan === true;
      log("inventory", { files: books.length });
      const reviewed = new Map(review?.files?.map(f => [f.id, f]));
      if (plan) {
        const index = new Map(books.map(f => [f.id, f]));
        const missing = review.files.filter(f => !index.has(f.id)).length;
        const changed = review.files.filter(f => index.get(f.id)?.version !== f.version).length;
        const modified = books.filter(f => Date.parse(f.modifiedTime) > review.started).length;
        log("initial-inventory", { changed, missing, modified, reviewed: reviewed.size, refresh });
        requireValue(!missing && (refresh || !changed) && index.size === reviewed.size &&
          books.length === reviewed.size, "核对目录发生变化");
        // Parallel folder listing does not guarantee a stable ordering.
        books = review.files.map(f => index.get(f.id));
      }
      const services = (
        await db
          .prepare(
            `SELECT s.id,s.student_id,t.data AS student_data,s.data FROM services s JOIN students t ON t.id=s.student_id
        WHERE NOT EXISTS (SELECT 1 FROM deleted_services d WHERE d.service_id=s.id)
        AND NOT EXISTS (SELECT 1 FROM deleted_students d WHERE d.student_id=s.student_id)`,
          )
          .all()
      ).results
        .map((r) => ({
          ...JSON.parse(r.data),
          id: r.id,
          student: r.student_id,
          name: JSON.parse(r.student_data).name,
        }))
        .filter((s) => s.serviceType !== "teaching");
      const targets = new Map(
        store.all("SELECT file,student,service,enabled,test FROM professor_targets").map((t) => [t.file, t]),
      );
      let state = await snapshot(db);
      const admitted = new Set(
        (await db.prepare("SELECT service_id,data FROM applications").all()).results
          .filter((r) => {
            const a = JSON.parse(r.data);
            return a.admitted && !a.voided;
          })
          .map((r) => r.service_id),
      );
      const active = services.filter(
        (s) => ["progress", "paused", "applying"].includes(s.phase) && !admitted.has(s.id),
      );
      const activeIds = new Set(active.map((s) => s.id));
      const applicants = new Set(active.map((s) => s.student));
      // Reuse the live Drive matching rules within the authorized subtree only.
      // A suggestion never establishes a binding, even with an exact name.
      const suggestions = new Map();
      for (const entry of matchBooks(
        services.map((s) => ({
          student: s.student,
          service: s.id,
          name: s.name,
          phase: s.phase,
          targets: Array.isArray(s.targets) ? s.targets : [],
        })),
        books.map((f) => ({ ...f, editable: f.capabilities?.canEdit === true })),
      ))
        for (const c of entry.candidates) {
          if (!suggestions.has(c.file)) suggestions.set(c.file, []);
          suggestions.get(c.file).push({ id: entry.service, student: entry.student, issues: c.issues });
        }
      const byId = new Map(services.map((s) => [s.id, s.student]));
      const records = [],
        seen = new Set();
      async function inspect(f) {
        const old = state.files.get(f.id),
          t = targets.get(f.id);
        const mapped = t || old;
        const service = services.find((s) => s.id === mapped?.service && s.student === mapped.student);
        const filename = compact(f.name).replace(/(?:进学部|進学部)?工作[进進][程度]表.*$/, "");
        const matches = suggestions.get(f.id) || services.filter((s) => compact(s.name) === filename);
        const report = {
          id: f.id,
          title: f.name,
          version: f.version || "",
          editable: f.capabilities?.canEdit === true,
          active: !!service && activeIds.has(service.id),
          warnings: service ? [] : [...new Set(matches.flatMap((m) => m.issues || []))],
          service: service?.id || "",
          student: service?.student || "",
          matches: new Set(matches.map((s) => s.student)).size,
          suggestions: matches.map((s) => s.id),
        };
        if (t?.test && !t.enabled) return { report: { ...report, error: "停用的测试文件" } };
        if (plan && !refresh && reviewed.get(f.id)?.error) return { report: { ...report, error: reviewed.get(f.id).error } };
        if (t && old?.student && (old.student !== t.student || old.service !== t.service))
          report.error = "文件原有归属冲突";
        if (mode === "sync" && !t && !service && old?.historical) report.historical = true;
        if (
          mode === "import" && !refresh &&
          !review.files.some((r) => r.id === f.id && r.version === f.version && !r.error)
        )
          report.error = "版本或文件清单变化，需重新试扫描";
        if (report.error) return { report };
        if (importing && old?.version && old.version === f.version && !old.issue &&
          ((service && old.service === service.id && old.student === service.student) || (old.historical && !service)))
          return { report: { ...report, ...old.counts, unchanged: true } };
        try {
          const book = await parseProgressBook(await (adapters.read || readProgressBook)(f, headers), {
            reviewContext: !importing || refresh || !!old,
          });
          const rows = book.records;
          if (mode === "sync" && old?.counts?.rows && !rows.length)
            throw new Error("Excel 有效记录全部消失，保留上次版本");
          const counts = {
            rows: rows.length,
            excluded: book.excluded,
            invalid: book.invalid,
            missing: book.missing,
            emails: rows.filter((s) => s.email).length,
            labs: rows.filter((s) => s.lab).length,
            replies: rows.filter((s) => s.replied).length,
          };
          for (const s of rows)
            records.push({
              file: f.id,
              row: s.row,
              layout: book.layout?.get(s.row),
              faculty: s.faculty,
              name: s.name,
              school: s.school,
              lab: s.lab,
              email: s.email,
              invalidEmail: s.invalidEmail,
            });
          return { report: { ...report, ...counts }, book, counts };
        } catch (e) {
          return { report: { ...report, error: safeIssue(e) } };
        }
      }
      for (let i = 0; i < books.length; i += 4) {
        if (closed) throw new Error("stopped");
        const results = await Promise.all(books.slice(i, i + 4).map(inspect));
        for (const { report: r, book, counts } of results) {
          seen.add(r.id);
          if (plan && book) entries.push({ report: r, book, counts });
          else if (importing && book && (r.service || r.historical)) {
            try {
              if (mode === "sync" && targets.has(r.id)) {
                const live = store.one("SELECT student,service FROM professor_targets WHERE file=?", r.id);
                requireValue(live?.student === r.student && live.service === r.service, "文件原有归属已变化");
              }
              const file = { id: r.id, title: r.title, version: r.version, counts };
              await change(
                db,
                state,
                { actor, action: "导入", reason: r.id + " · " + r.version, batch: batch.id },
                (s) => importBook(s, file, book, { student: r.student, service: r.service, historical: !!r.historical }),
              );
              r.imported = true;
            } catch (e) {
              r.error = safeIssue(e);
              state = await snapshot(db);
            }
          }
          batch.files.push(r);
        }
        if(importing)store.monitor?.pulse("directory","progress");
        if (i % 40 === 0) {
          log("reading", { processed: batch.files.length, total: books.length });
          if (!plan) await persist();
        }
      }
      const missing = [...state.files.values()].filter((f) => !seen.has(f.id));
      batch.unavailable = missing.map((f) => ({ id: f.id, title: f.title }));
      if (importing && !plan) {
        const failures = new Map(
          batch.files.filter((f) => f.error || (!f.service && !f.unchanged && !f.imported)).map((f) => [f.id, f.error || "归属失效"]),
        );
        for (const f of missing) failures.set(f.id, "文件已移出、删除或无权读取");
        await change(
          db,
          state,
          { actor, batch: batch.id, action: "来源异常", reason: "核对 Drive 目录" },
          (s) => {
            for (const [id, issue] of failures)
              if (s.files.has(id)) s.files.set(id, { ...s.files.get(id), issue });
          },
        );
      }
      committed=state;
      batch.totals = reportTotals(batch.files, records);
      if (mode === "sync") {
        batch.totals.refreshedRows = records.length;
        batch.totals.directoryFiles = state.files.size;
        batch.totals.emailSources = [...state.sources.values()].filter(s => !s.removed && s.email).length;
        batch.totals.pending = batch.files.filter(f => !f.error && !f.imported && !f.unchanged).length;
      }
      if (!importing) {
        batch.nameReview = reviewNames(records, batch.files, review?.scope === scope ? review : null);
        const { counts, totals, baseline } = batch.nameReview;
        requireValue(totals.groups === batch.totals.sameNameDifferentSchool, "核对范围不一致");
        // Only aggregate counters may appear in logs, never the names or workbook links.
        batch.totals.nameReview = { counts, totals, baseline };
      }
      const coverage = new Map();
      for (const f of batch.files) {
        const student = f.service
          ? f.active
            ? f.student
            : null
          : f.matches === 1
            ? byId.get(f.suggestions.find((id) => activeIds.has(id)))
            : null;
        if (!student || !applicants.has(student)) continue;
        if (!coverage.has(student)) coverage.set(student, []);
        coverage.get(student).push(f);
      }
      const matched = [...coverage.values()];
      Object.assign(batch.totals, {
        activeStudents: applicants.size,
        activeWithFile: matched.length,
        activeReadable: matched.filter((fs) => fs.some((f) => !f.error)).length,
        activeEditable: matched.filter((fs) => fs.some((f) => !f.error && f.editable)).length,
        activeMultiFile: matched.filter((fs) => fs.length > 1).length,
      });
      batch.totals.unavailable = missing.length;
      if (plan) {
        log("initial-read", { readable: batch.totals.readable, rows: batch.totals.rows, errors: batch.totals.errors });
        requireValue(!closed && (await latest())?.id === review.id, "核对基准已变化");
        let basis = review;
        if (refresh) {
          const fresh = reviewNames(records, batch.files, review);
          const delta = comparePreview(review, batch, fresh);
          log("initial-comparison", delta);
          requireValue(delta.matches, "核对新扫描不符");
          const versions = new Map(books.map(f => [f.id, f]));
          const final = await inventory();
          const stable = final.length === versions.size && new Set(final.map(f => f.id)).size === versions.size &&
            final.every(f => {
              const prior = versions.get(f.id);
              return prior && prior.version === f.version && prior.parent === f.parent && prior.name === f.name;
            });
          log("initial-versions", { stable, files: final.length });
          requireValue(stable && !closed && (await latest())?.id === review.id, "核对期间文件已变化");
          basis = { ...review, files: structuredClone(batch.files) };
          batch.recheck = { ...delta, stable, checked: Date.now() };
        }
        await commitInitial(db, state, basis, batch, entries, flags);
        log("initial-committed", batch.totals.initial);
        log("initial-verified", await verifyInitial(db, batch.id));
        return batch;
      }
    } catch (e) {
      if (plan) throw e;
      batch.error = safeIssue(e);
    }
    batch.done = true;
    batch.finished = Date.now();
    await persist();
    if(importing)store.monitor?.formal(batch,committed,store);
    log(mode, batch.error ? { error: batch.error } : batch.totals);
    return batch;
  }
  function start(...args) {
    requireValue(!working, "已有扫描任务进行中", 409);
    const formal=args[0]!=="preview";
    if(formal)store.monitor?.pulse("directory","start");
    working = run(...args).then(batch=>{
      if(formal)store.monitor?.pulse("directory",batch.error?"failed":"success",batch.error);
      return batch;
    },e=>{
      if(formal)store.monitor?.pulse("directory","failed",e);
      throw e;
    }).finally(() => {
      working = null;
    });
    return working;
  }
  async function background() {
    if (closed || working || !roots.length) return;
    const last = await latest();
    if (!allowImport && env.PROFESSOR_INITIAL_APPROVAL) {
      try {
        const plan = JSON.parse(env.PROFESSOR_INITIAL_APPROVAL);
        requireValue(!allowImport && /^[0-9a-f]{64}$/.test(plan.review) && plan.scope === scope, "核对授权不符");
        const id = "initial-" + plan.review;
        if (await db.prepare("SELECT id FROM professor_runs WHERE id=?").bind(id).first()) {
          log("initial-replay-skipped", { committed: true });
          return;
        }
        if (await db.prepare("SELECT seq FROM professor_events LIMIT 1").first()) {
          log("initial-skipped", { existingJournal: true });
          return;
        }
        return await start("import", "system:approved", last?.id, undefined, plan);
      } catch (e) {
        const issue = e.publicStatus && /^核对|^请先完成/.test(e.message) ? e.message : safeIssue(e);
        log("initial-error", { issue, code: /^[A-Z0-9_]{3,24}$/.test(e.code) ? e.code : undefined });
        return;
      }
    }
    const tag = env.PROFESSOR_PREVIEW_ONCE;
    if (
      tag &&
      !(await db
        .prepare("SELECT id FROM professor_runs WHERE id=?")
        .bind("once-" + digest([scope, tag]))
        .first())
    ) {
      const id = "once-" + digest([scope, tag]);
      // Reserve a one-shot preview independently of subsequent manual scans.
      const reserved = await db
        .prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,0,'{}') ON CONFLICT(id) DO NOTHING")
        .bind(id)
        .run();
      if (reserved.meta.changes) return start("preview", "system", null, tag);
    }
    if (hourly && !closed && !working) {
      const approved = await baseline();
      log("hourly", { intervalMinutes: 60, approved: !!approved });
      if (approved && !closed && !working) return start("sync", "system");
    }
  }
  const tick = () => background().catch(() => log("error", { error: "扫描任务未完成" }));
  if (!adapters.manual && hourly && !adapters.account)
    auditCatalog(store,env,roots).catch(()=>console.warn("professor-catalog audit unavailable"));
  const ready = !adapters.manual && roots.length ? tick() : Promise.resolve();
  if (!adapters.manual && roots.length) {
    if (hourly) {
      timer = setInterval(tick, 3600000);
      timer.unref();
    }
  }
  return {
    ready,
    start: (mode, actor, reviewId, tag) => start(mode, actor, reviewId, tag),
    latest,
    baseline,
    hourly,
    allowImport,
    configured: !!roots.length,
    get running() {
      return !!working;
    },
    close() {
      closed = true;
      clearInterval(timer);
      return working;
    },
  };
}
