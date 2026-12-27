import { digest } from "./professor-ai.mjs";
import { bindingChecks, matchBooks, periods, validId } from "./professor-match.mjs";
import { archiveWorker } from "./archive-worker.mjs";

// This exception only applies to an unactivated link. A note mentioning a
// possible extension, or a date in the future, is not proof of a deferral.
export function deferredMatch(person, book, reasons) {
  if (!person.deferred || person.history !== 1 || reasons.length !== 1 || reasons[0] !== "申请批次不符")
    return false;
  const targets = person.targets, contract = person.original || [];
  const valid = s => typeof s === "string" && /^20\d\d-(04|10)$/.test(s);
  if (!targets.length || !targets.every(valid) || !contract.every(valid)) return false;
  const earliest = [...targets].sort()[0];
  if (contract.some(t => t >= earliest)) return false;
  const dated = [book.name, ...book.path.slice(0, 2)].map(periods).filter(v => v.length);
  if (!dated.length) return false;
  const old = new Set(dated.flat());
  if ([...old].some(t=>t >= earliest)) return false;
  if (contract.length) return [...old].every(t=>contract.includes(t));
  // Without a recorded contract, require consistent labels and standard terms.
  return [...old].every(valid) && dated.every(v=>v.length === old.size);
}

const interval = 3600000;
const ensure = (ok, text) => {
  if (!ok) throw new Error("Excel " + text);
};
const validateError = "原表检查未完成，请重新检查";

// Keep the hold until a mailbox has synced and the worker rechecks the original.
export function holdBook(store, actor, row, candidate, blank, kind, enabled = false, optout = false) {
  const { run } = store;
  const at = Date.now();
  const ids = [row.service, row.student, candidate.file];
  run("INSERT INTO professor_targets(service,student,file,enabled) VALUES(?,?,?,?)", ...ids, +enabled);
  run(
    "INSERT INTO professor_confirmations(service,student,file,blank,approved) VALUES(?,?,?,?,?)",
    ...ids,
    +blank,
    at,
  );
  run(
    "INSERT INTO drive_holds(service,student,file,kind,notes,optout) VALUES(?,?,?,?,?,?)",
    ...ids,
    kind,
    JSON.stringify(candidate.issues),
    +optout,
  );
  run(
    "INSERT INTO audit(actor,at,action,detail) VALUES(?,?,?,?)",
    actor,
    at,
    "drive-link",
    JSON.stringify({
      service: row.service,
      student: row.student,
      file: candidate.file,
      kind,
      enabled,
      warnings: candidate.issues,
    }),
  );
}

export function driveAutomation({
  store,
  roots,
  account,
  authorize,
  list,
  inspect,
  roster,
  targets,
  adapters,
}) {
  const { one, all, run, tx } = store;
  run(
    "CREATE TABLE IF NOT EXISTS drive_holds (service TEXT PRIMARY KEY,student TEXT NOT NULL,file TEXT UNIQUE NOT NULL,kind TEXT NOT NULL,notes TEXT NOT NULL)",
  );
  if (!all("PRAGMA table_info(drive_holds)").some((column) => column.name === "optout"))
    run("ALTER TABLE drive_holds ADD COLUMN optout INTEGER NOT NULL DEFAULT 0");
  run("CREATE TABLE IF NOT EXISTS drive_write_policy (root TEXT PRIMARY KEY,active INTEGER NOT NULL)");
  run("CREATE TABLE IF NOT EXISTS drive_excluded (service TEXT PRIMARY KEY)");
  run(
    "CREATE TABLE IF NOT EXISTS drive_schedule (id INTEGER PRIMARY KEY,root TEXT,active INTEGER,report TEXT)",
  );
  run(
    "CREATE TABLE IF NOT EXISTS drive_inspections (file TEXT PRIMARY KEY,version TEXT NOT NULL,issue TEXT NOT NULL)",
  );
  const root = roots.length === 1 && validId(roots[0]) ? roots[0] : "";
  const available = !!(root && account && roster && adapters.directoryFiles);
  const scope = digest(root);
  let task = null,
    closed = false,
    generation = 0,
    progress,
    timer;
  const saved = () => one("SELECT * FROM drive_schedule WHERE id=1");
  const policy = () => one("SELECT active FROM drive_write_policy WHERE root=?", root);
  const writeDefault = () => !!(available && policy()?.active);
  const archive = archiveWorker({
    store, root, account, roster, adapters, query: adapters.archiveQuery,
    available: available && !!adapters.archiveQuery, writeDefault,
    bind: (row, file) => holdBook(store, "system", row, { file, issues: [] }, false, "auto", true),
  });
  // Only the first activation can include existing links. Never reset a per-student pause.
  function batch(people) {
    if (!available || policy() || (saved()?.root && saved().root !== root)) return [];
    const current = new Map(people.map((r) => [r.service, r.student]));
    return all(`SELECT h.service,h.student,h.file FROM drive_holds h
      JOIN professor_targets t USING(service,student,file)
      JOIN professor_confirmations p USING(service,student,file)
      WHERE h.optout=0 AND t.enabled=0 AND t.test=0
        AND NOT EXISTS (SELECT 1 FROM boxes b WHERE b.student=h.student)
      ORDER BY h.service`).filter((h) => current.get(h.service) === h.student);
  }
  const enabled = () => {
    const s = saved();
    return !!(available && s?.root === root && s.active);
  };
  const status = () => {
    const s = saved();
    return {
      available,
      scope,
      writeDefault: writeDefault(),
      active: enabled(),
      running: !!task,
      progress,
      report: s?.root === root && s.report ? JSON.parse(s.report) : null,
    };
  };
  const audit = (actor, action, detail) =>
    run(
      "INSERT INTO audit(actor,at,action,detail) VALUES(?,?,?,?)",
      actor,
      Date.now(),
      action,
      JSON.stringify(detail),
    );
  function release(actor, input) {
    return tx(() => {
      const ids = [input.service, input.student, input.file];
      ensure(
        one("SELECT 1 FROM drive_holds WHERE service=? AND student=? AND file=?", ...ids) &&
          one(
            "SELECT 1 FROM professor_targets WHERE service=? AND student=? AND file=? AND enabled=0",
            ...ids,
          ),
        "只能撤销尚未启用的工作簿关联",
      );
      for (const table of ["drive_holds", "professor_confirmations", "professor_targets"])
        run("DELETE FROM " + table + " WHERE service=? AND student=? AND file=?", ...ids);
      run("INSERT OR IGNORE INTO drive_excluded(service) VALUES(?)", input.service);
      audit(actor, "drive-release", { service: input.service, student: input.student, file: input.file });
      return { ok: true };
    });
  }

  function plan(people, files, directory) {
    const byFile = new Map(files.map((b) => [b.id, b]));
    const byService = new Map(people.map((p) => [p.service, p]));
    const excluded = new Set(all("SELECT service FROM drive_excluded").map((x) => x.service));
    return matchBooks(people, files, targets(), { linkOnly: true }).map((row) => {
      const c = row.candidates[0],
        book = byFile.get(c?.file);
      if (!book || row.candidates.length !== 1) return { row };
      const person = byService.get(row.service);
      const history = person.history;
      const reasons = bindingChecks(row, book, root, history);
      if (excluded.has(row.service)) reasons.push("已撤销自动绑定，需手动确认");
      if (
        directory.some(
          (d) => d.id === book.id && d.student && (d.student !== row.student || d.service !== row.service),
        )
      )
        reasons.push("教授库中已有其他归属");
      if (row.mail && !writeDefault()) reasons.push("邮箱已启用，需人工确认");
      if (deferredMatch(person, book, reasons)) {
        reasons.length = 0;
        c.issues = c.issues.filter(v=>v!=="申请批次不符");
        c.issues.push("已核对延期记录，原批次早于现目标");
      }
      const stamp = digest([row, book.version, book.ancestors, history, person.original, person.deferred, reasons]);
      return { row, book, c, reasons, stamp };
    });
  }

  function present(people, files, directory) {
    const holds = new Map(all("SELECT * FROM drive_holds").map((t) => [t.service, t]));
    const checks = new Map(all("SELECT * FROM drive_inspections").map((i) => [i.file, i]));
    const active = enabled();
    const rows = plan(people, files, directory).map(({ row, book, c, reasons }) => {
      const hold = holds.get(row.service);
      if (row.bound && row.bound === hold?.file && hold?.student === row.student) {
        row.link = hold.kind;
        row.notes = JSON.parse(hold.notes);
      }
      if (book && available) {
        const result = checks.get(book.id);
        if (result && result.version === book.version) {
          if (result.issue) reasons.push(result.issue);
          else c.inspected = true;
        }
        if (active && reasons.length) {
          c.issues = [...new Set([...c.issues, ...reasons])];
          row.state = "review";
        }
      }
      return row;
    });
    const pending = batch(people);
    return { rows, archive: archive.status(people), auto: { ...status(), count: pending.length, batch: digest(pending) } };
  }

  async function execute(actor, token) {
    const stopped = () => closed || generation !== token || !enabled();
    const headers = await authorize(account, fetch, false);
    let readHeaders;
    const snapshot = async () => {
      const files = await list(headers);
      if (stopped()) return [];
      ensure(
        files.some((f) => f.ancestors?.includes(root)),
        "指定档案目录下未找到工作簿",
      );
      const [people, directory] = await Promise.all([roster(), adapters.directoryFiles()]);
      return stopped() ? [] : plan(people, files, directory);
    };
    const first = await snapshot();
    if (stopped()) return;
    const pending = first.filter((p) => p.book?.ancestors?.includes(root) && !p.c.blocked && p.book.version);
    progress = { done: 0, total: pending.length };
    const checks = new Map();
    for (let i = 0; i < pending.length; i += 3) {
      if (stopped()) return;
      await Promise.all(
        pending.slice(i, i + 3).map(async ({ book, stamp }) => {
          const known = one(
            "SELECT issue FROM drive_inspections WHERE file=? AND version=?",
            book.id,
            book.version,
          );
          let issue = known?.issue;
          if (issue === undefined || issue === validateError) {
            try {
              readHeaders ??= authorize(account, fetch, true);
              const info = await inspect(book.id, headers, fetch, await readHeaders);
              issue =
                info.title !== book.name || String(info.version) !== book.version
                  ? validateError
                  : info.blankTitle
                    ? "首行标题为空，需确认原表"
                    : "";
            } catch (e) {
              issue = /^Excel (结构与邮件模板不一致|缺少邮件发送情况工作表|有多个候选工作表)$/.test(e.message)
                ? e.message
                : validateError;
            }
          }
          checks.set(stamp, { file: book.id, version: book.version, issue });
          progress.done++;
        }),
      );
    }
    if (stopped()) return;
    const latest = await snapshot();
    if (stopped()) return;
    const report = { at: Date.now(), checked: 0, passed: 0, added: 0, changed: 0 };
    tx(() => {
      for (const { row, c, stamp, reasons } of latest) {
        const result = checks.get(stamp);
        if (!result) continue;
        report.checked++;
        run(
          "INSERT OR REPLACE INTO drive_inspections(file,version,issue) VALUES(?,?,?)",
          result.file,
          result.version,
          result.issue,
        );
        if (result.issue) continue;
        report.passed++;
        if (
          reasons.length ||
          one("SELECT 1 FROM archive_tasks WHERE file=? AND state NOT IN ('done','linked')", c.file) ||
          one("SELECT 1 FROM professor_targets WHERE service=? OR file=?", row.service, c.file)
        )
          continue;
        holdBook(store, actor, row, c, false, "auto", writeDefault());
        report.added++;
      }
      report.changed = pending.length - report.checked;
      run("UPDATE drive_schedule SET report=? WHERE id=1", JSON.stringify(report));
      audit(actor, "drive-check", report);
    });
    store.monitor?.matches(latest,checks,report.at,root);
  }
  function start(actor) {
    if (task || closed || !enabled()) return;
    const token = generation;
    store.monitor?.pulse("binding","start");
    task = execute(actor, token)
      .then(()=>{if(!closed&&token===generation)store.monitor?.pulse("binding","success")})
      .catch((error) => {
        store.monitor?.pulse("binding","failed",error);
        if (!closed && token === generation) {
          const report = { at: Date.now(), error: "自动匹配未完成，请核对档案目录和访问权限后重试" };
          run("UPDATE drive_schedule SET report=? WHERE id=1", JSON.stringify(report));
        }
      })
      .finally(() => {
        task = null;
        progress = undefined;
      });
  }
  async function control(actor, input) {
    if (input.action === "status") return status();
    if (input.action === "release") return release(actor, input);
    if (input.action === "auto-off") {
      generation++;
      tx(() => {
        run("UPDATE drive_schedule SET active=0 WHERE id=1");
        audit(actor, "drive-stop", {});
      });
      return status();
    }
    ensure(available && input.scope === scope && !task, "配置已变化或正在检查，请刷新后再试");
    if (input.action === "write-on" || input.action === "write-off") {
      const on = input.action === "write-on";
      const people = on ? await roster() : [];
      tx(() => {
        ensure(!closed && !task && input.confirm === true && writeDefault() !== on,
          "配置已变化，请刷新后再确认");
        const pending = on ? batch(people) : [];
        ensure(!on || input.batch === digest(pending), "在办申请已变化，请刷新后再确认");
        for (const { service, student, file } of pending)
          run("UPDATE professor_targets SET enabled=1 WHERE service=? AND student=? AND file=?", service, student, file);
        run("INSERT OR REPLACE INTO drive_write_policy(root,active) VALUES(?,?)", root, +on);
        audit(actor, input.action, { scope, services: pending.map((r) => r.service) });
      });
      return status();
    }
    if (input.action === "auto-on") {
      ensure(input.driveOnly === !writeDefault(), "默认写入设置已变化，请刷新后再确认");
      tx(() => {
        run("INSERT OR REPLACE INTO drive_schedule(id,root,active,report) VALUES(1,?,1,NULL)", root);
        audit(actor, "drive-start", { scope });
      });
    }
    ensure(enabled(), "自动匹配未启用");
    start(actor);
    return status();
  }
  if (!adapters.manual && available) {
    timer = setInterval(() => start("system"), interval);
    timer.unref();
    if (enabled()) start("system");
  }
  return {
    present,
    control,
    writeDefault,
    archive,
    close() {
      closed = true;
      archive.close();
      clearInterval(timer);
    },
  };
}
