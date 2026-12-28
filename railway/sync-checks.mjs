import { mailAuthFailed } from "../lib/profile/mail-provider.mjs";
import { compact, digest } from "./professor-ai.mjs";

export const descriptions = {
  auth: ["邮箱授权失败", "更新客户端授权后等待收发检查及补拉完成"],
  storage: ["存储保护", "核查持久卷剩余空间"],
  mail: ["邮箱没有进展", "核查网络、启用状态和上次游标"],
  inbox: ["收件检查失败", "核查收件文件夹和读取权限"],
  sent: ["已发送检查失败", "核查服务器发件副本、文件夹与已知发件"],
  identity: ["发件身份待核实", "核对收件地址、教授身份及服务归属"],
  recognition: ["识别积压", "查看正式发件与 AI 处理队列"],
  drive: ["归属或候选冲突", "在 Drive 匹配中核对唯一工作簿和申请批次"],
  archive: ["建档未推进", "检查模板、目录和文件所有者"],
  binding: ["绑定未推进", "检查匹配结果和工作簿访问权限"],
  access: ["编辑权限不足", "核对服务账号的编辑权限，不覆盖原表"],
  shared: ["共用 Drive 授权异常", "核对共享目录、服务账号及受影响的文件"],
  template: ["表格结构待复核", "检查邮件发送情况工作表、必要表头及模板"],
  column: ["邮箱列冲突", "核查 H 列、公式、合并单元格及已有地址"],
  reply: ["回信受保护", "核查人工回信和原文，保留人工内容"],
  changed: ["文件版本或回读冲突", "核对原表版本与目标行，避免重复写入"],
  excel: ["未确认写表", "检查写入开关、回读结果及待处理联系人"],
  scope: ["授权目录缺少目标文件", "核对授权目录及目标工作簿归属"],
  source: ["工作进程表回读未匹配", "核对写入的工作簿版本、行号和邮件信息"],
  baseline: ["缺少有效审批基线", "核对教授库导入审批、范围与撤销记录"],
  stopped: ["定时任务无进展", "检查任务开关、最近调度与执行进度"],
};
export const bookId = (id) => (id ? digest(id).slice(0, 12) : undefined);
export function reason(input) {
  const s = String(input?.message || input || "");
  if (mailAuthFailed(s)) return "auth";
  if (/存储空间不足/.test(s)) return "storage";
  if (/服务账号配置|Google.*(?:401|根目录|授权)|授权目录/.test(s)) return "shared";
  if (/权限|只读|Google.*403|仅可查看/.test(s)) return "access";
  if (/邮箱.*(?:冲突|占用|不同|列|公式)|H 列/.test(s)) return "column";
  if (/回信|人工/.test(s)) return "reply";
  if (/回读|正在编辑|已变更|已变化|版本|公式|隐藏|合并/.test(s)) return "changed";
  if (/模板|表头|工作表|结构/.test(s)) return "template";
  if (/归属|关联|候选|批次|多份/.test(s)) return "drive";
  if (/教授|核实|核对|申请服务|身份/.test(s)) return "identity";
  return null;
}
const min = 60000;
export const testSubject = /(?:【|\[|^|\s)TEST(?:】|\]|$|\s)|测试邮件|测试专用|测试记录/i;
function versionAtLeast(a, b) {
  return !!a && !!b && (a === b || (/^\d+$/.test(a) && /^\d+$/.test(b) && BigInt(a) >= BigInt(b)));
}

// Called after a committed formal scan. Compare the actual file revision and
// source, including the identity at that row. A preview never advances a round.
export function checkImport(batch, state, store, read, put) {
  if (!batch.done || batch.error || !["sync", "import"].includes(batch.mode) || !state) return;
  const at = batch.finished;
  const files = new Map(batch.files.map((f) => [f.id, f]));
  const lookup = new Map();
  for (const s of state.sources.values())
    if (!s.removed && s.professor && state.people.has(s.professor)) lookup.set(s.file + "#" + s.row, s);
  const targets = store.all("SELECT file,student,service FROM professor_targets WHERE enabled=1");
  for (const t of targets) {
    const f = files.get(t.file);
    const code = !f
      ? "scope"
      : f.error
        ? reason(f.error) || "template"
        : f.student !== t.student || f.service !== t.service
          ? "drive"
          : f.editable === false
            ? "access"
            : null;
    put("file:" + t.service, { at, book: bookId(t.file), code, version: f?.version });
  }
  for (const c of store.all(`SELECT c.id,c.name,c.address,c.school,c.student,c.service,t.file FROM contacts c
    JOIN professor_targets t USING(student,service) WHERE t.enabled=1`)) {
    const k = "write:" + c.id,
      x = read(k);
    if (!x.at || x.at > batch.started || x.book !== bookId(c.file) || x.batch === batch.id) continue;
    const f = files.get(c.file),
      b = state.files.get(c.file);
    const valid =
      f &&
      !f.error &&
      (f.imported || f.unchanged) &&
      b &&
      !b.issue &&
      b.version === f.version &&
      b.service === c.service &&
      b.student === c.student &&
      versionAtLeast(b.version, x.version);
    const s = lookup.get(c.file + "#" + x.row);
    const match = !!(
      valid &&
      s &&
      s.version === b.version &&
      s.service === c.service &&
      s.student === c.student &&
      compact(s.name) === compact(c.name) &&
      (!c.school || !s.school || compact(s.school) === compact(c.school)) &&
      (!x.email || compact(s.email) === compact(c.address)) &&
      (!x.reply || s.replied)
    );
    put(k, {
      ...x,
      batch: batch.id,
      rounds: match ? 0 : (x.rounds || 0) + 1,
      seen: at,
      missing: !f,
      matched: match ? at : null,
      importedVersion: valid ? b.version : null,
    });
  }
  put("inventory", {
    at,
    files: files.size,
    errors: batch.files
      .filter((f) => f.error && !f.active)
      .map((f) => ({ book: bookId(f.id), code: reason(f.error) || "template" })),
  });
}

export function collect({ store, people, approved, hourly, configured, roots, inspect, read, put, at, flags }) {
  const { all, one } = store;
  const checks = [];
  function add(stage, key, refs, state, code, more = {}) {
    const c = { stage, key, ...refs, state, ...more };
    if (code) c.code = code;
    checks.push(c);
    return c;
  }
  function clock(key, stamp) {
    const k = "since:" + key;
    const old = read(k);
    if (old.stamp === stamp && old.at) return old.at;
    put(k, { stamp, at });
    return at;
  }
  function timed(stage, key, refs, since, code, more = {}, warn = 15, block = 45) {
    const age = (at - since) / min;
    const state = age >= block ? "block" : age >= warn ? "delay" : "wait";
    return add(stage, key, refs, state, state === "wait" ? null : code, { since, ...more });
  }
  const roster = new Map(people.map((p) => [p.service, p]));
  const byStudent = new Map();
  for (const p of people) {
    if (!byStudent.has(p.student)) byStudent.set(p.student, []);
    byStudent.get(p.student).push(p.service);
  }
  const boxes = all("SELECT id,student,enabled,created,last,failedAt,issue FROM boxes");
  const active = new Set(),
    mailFault = new Map();
  const byBox = new Map(boxes.map((b) => [b.id, b]));
  const headers = new Map(
    all("SELECT box,count(*) n FROM messages WHERE partial=1 GROUP BY box").map((b) => [b.box, b.n]),
  );
  for (const b of boxes) {
    const key = "mail:" + b.id,
      routes = byStudent.get(b.student);
    const refs = { student: b.student, box: b.id, impact: routes, headers: headers.get(b.id) || 0 };
    if (!b.enabled || !routes) {
      add("mail", key, refs, b.enabled ? "skip" : "off");
      continue;
    }
    active.add(b.student);
    const m = read(key),
      start = Math.max(b.created || 0, m.enabledAt || 0);
    const incoming = read("in:" + b.id),
      outgoing = read("out:" + b.id);
    const progress = Math.max(incoming.progress || 0, outgoing.progress || 0);
    const since = Math.max(start, b.last || 0, progress) || clock(key, "enabled");
    const success = b.last || null;
    const code = reason(b.issue);
    const backfill = !!(incoming.remaining || outgoing.remaining || b.issue?.includes("正在补拉"));
    const more = {
      success,
      since,
      incoming,
      outgoing,
      backfill,
      failed: b.failedAt,
      started: m.start,
      finished: m.end,
      pending: backfill,
      retry: "mail",
    };
    let c;
    if (code === "auth" || code === "storage") c = add("mail", key, refs, "block", code, { ...more, retry: null });
    else if (
      b.failedAt &&
      ((!outgoing.ok && outgoing.end) ||
        (!incoming.ok && incoming.end) ||
        /已发送文件夹|发件：|收件：/.test(b.issue))
    ) {
      const out = (!outgoing.ok && outgoing.end) || /已发送文件夹|发件：/.test(b.issue);
      c = add("mail", key, refs, at - since >= 30 * min ? "block" : "review", out ? "sent" : "inbox", more);
    } else if (at - since >= 10 * min) c = timed("mail", key, refs, since, "mail", more, 10, 30);
    else if (backfill || !success || success < start || b.failedAt || !incoming.ok || !outgoing.ok)
      c = add("mail", key, refs, "wait", null, more);
    else c = add("mail", key, refs, "ok", null, { ...more, result: "收发均已检查，补拉完成" });
    if (c.code) mailFault.set(b.student, key);
  }
  const targetMap = new Map(
    all(`SELECT t.*,p.approved,h.optout,h.kind FROM professor_targets t
    LEFT JOIN professor_confirmations p USING(service,student,file)
    LEFT JOIN drive_holds h USING(service,student,file)`).map((t) => [t.service, t]),
  );
  const jobs = {};
  const root = roots.length === 1 ? roots[0] : "";
  const archive = one("SELECT active,checked,issue FROM archive_settings WHERE root=?", root);
  const matching = one("SELECT active FROM drive_schedule WHERE root=?", root);
  const inventory = read("inventory");
  const enabledTargets = [...targetMap.values()].filter((t) => t.enabled && roster.has(t.service));
  for (const [name, enabled, period] of [
    ["mail", true, 10],
    ["excel", flags.ai || flags.email, 10],
    ["archive", archive?.active, 4],
    ["binding", matching?.active, 130],
    ["directory", hourly, 130],
  ]) {
    const key = "job:" + name,
      job = (jobs[name] = read(key));
    const refs = { job: name, ...job };
    const waiting = clock(key, String(!!enabled));
    if (!enabled) {
      add("task", key, refs, "off");
      continue;
    }
    if (name === "directory" && !approved) {
      add("task", key, refs, "review", "baseline");
      continue;
    }
    const running = job.start > (job.end || 0);
    const since = Math.max(
      waiting,
      (name === "directory" ? job.success : Math.max(job.end || 0, job.progress || 0)) || 0,
    );
    const late = at - since >= period * min;
    const moving = running && at - job.progress < 5 * min;
    if (late && !moving) add("task", key, refs, "block", "stopped", { since });
    else if (running || !job.success || job.failed > job.success)
      add("task", key, refs, "wait", null, { since, slow: late });
    else add("task", key, refs, "ok", null, { result: "任务已完成" });
  }
  const shared = [jobs.directory, jobs.binding, jobs.archive].some((job) =>
    ["shared", "access"].includes(job.error),
  );
  const tasks = new Map(
    all(
      "SELECT service,state,issue,at,number,parent IS NOT NULL parent,child IS NOT NULL child,file IS NOT NULL file FROM archive_tasks WHERE root=?",
      root,
    ).map((t) => [t.service, t]),
  );
  const excluded = new Set(all("SELECT service FROM drive_excluded").map((e) => e.service));
  const multi = read("matches");
  const affected = new Set();
  const ready = new Map(all("SELECT service,file,at,report FROM mail_readiness").map((v) => [v.service, v]));
  for (const p of people) {
    const t = targetMap.get(p.service),
      a = tasks.get(p.service),
      f = read("file:" + p.service),
      candidate = multi.rows?.[p.service];
    const refs = { student: p.student, service: p.service, book: bookId(t?.file) || candidate?.book };
    const key = "drive:" + p.service;
    const available = f.book === refs.book ? f : {};
    const audit = ready.get(p.service);
    const inspected =
      audit && audit.file === t?.file && audit.at > (available.at || 0) ? JSON.parse(audit.report) : null;
    const paused = p.phase === "paused" || excluded.has(p.service) || t?.optout;
    if (paused) {
      add("drive", key, refs, "off");
      continue;
    }
    if (!t && a && !["done", "linked"].includes(a.state)) {
      const token = [a.number, a.parent, a.child, a.file].join("/");
      const since = clock(key, token);
      const code = reason(a.issue);
      const rounds = read("round:" + key);
      const n =
        rounds.token !== token ? 0 : (rounds.n || 0) + Number(!!archive?.checked && archive.checked > rounds.at);
      put("round:" + key, { token, n, at: archive?.checked || 0 });
      const state = !archive?.active ? "off" : a.state === "review" || code ? "review" : n >= 2 ? "delay" : "wait";
      add("drive", key, refs, state, state === "review" || state === "delay" ? code || "archive" : null, {
        since,
        rounds: n,
        step: token,
        failed: a.issue ? a.at : null,
      });
    } else if (!t) {
      const state = !matching?.active
        ? "off"
        : !candidate
          ? "skip"
          : candidate.conflict
            ? "review"
            : candidate.rounds >= 2
              ? "delay"
              : "wait";
      add("drive", key, refs, state, state === "review" ? "drive" : state === "delay" ? "binding" : null, {
        rounds: candidate?.rounds,
        since: candidate?.since,
      });
    } else {
      const code =
        t.student !== p.student
          ? "drive"
          : reason(t.issue) ||
            (inspected
              ? inspected.editable === false
                ? "access"
                : inspected.error
                  ? "template"
                  : null
              : available.code);
      const since = clock(key, refs.book + ":" + Boolean(t.kind) + ":" + Boolean(active.has(p.student)));
      const wait = t.enabled && t.kind && active.has(p.student);
      const noProof = !t.approved || wait || (!available.at && !inspected) || Boolean(t.issue);
      const bad = t.enabled && code;
      const rounds = read("round:" + key);
      const n = rounds.since !== since ? 0 : (rounds.n || 0) + Number(!!t.checked && t.checked > rounds.at);
      put("round:" + key, { since, n, at: t.checked || 0 });
      add(
        "drive",
        key,
        refs,
        bad ? "review" : !t.enabled ? "off" : noProof ? (wait && n >= 2 ? "delay" : "wait") : "ok",
        bad ? code : wait && n >= 2 ? "binding" : null,
        {
          since,
          rounds: n,
          success: !bad && !noProof ? (inspected ? audit.at : available.at) : null,
          version: available.version,
        },
      );
    }
  }
  for (const m of all(
    "SELECT m.id,m.service,m.kind,m.subject,m.box FROM messages m JOIN boxes b ON b.id=m.box WHERE b.enabled=1 AND m.dir='out' AND m.partial=0 AND m.kind IN ('pending','review','other','office','sent')",
  )) {
    const student = byBox.get(m.box)?.student;
    if (!active.has(student) || (m.service && !roster.has(m.service)) || testSubject.test(m.subject)) continue;
    const key = "message:" + m.id,
      refs = { student, service: m.service, box: m.box, message: m.id };
    const seen = read(key);
    if (m.kind === "sent" || m.kind === "other" || m.kind === "office") {
      if (seen.tracked || seen.fresh) {
        add("identify", key, refs, "ok", null, {
          success: seen.resolved || at,
          result: m.kind === "sent" ? "正式发件已关联" : "已归类为其他邮件",
        });
        if (!seen.resolved) put(key, { ...seen, resolved: at });
      }
      continue;
    }
    if (!seen.tracked || seen.resolved) put(key, { tracked: true, since: seen.fresh ? seen.since : at });
    if (m.kind === "review") add("identify", key, refs, "review", "identity", { since: seen.since || at });
    else timed("identify", key, refs, seen.since || at, "recognition", { parent: mailFault.get(student) });
  }
  for (const c of inspect()) {
    const t = targetMap.get(c.service),
      p = roster.get(c.service);
    if (!p || !active.has(c.student) || !t?.enabled || c.student !== p.student || p.phase === "paused" || c.test)
      continue;
    const refs = { student: c.student, service: c.service, contact: c.id, book: bookId(t.file) };
    const k = "ai:" + c.id,
      key = "excel:" + c.id,
      x = read("write:" + c.id),
      parent = mailFault.get(c.student);
    const eligible = !t.kind && c.enabled && flags.ai;
    const since = clock(k, c.fp + eligible);
    const code = reason(c.issue);
    const extra = { since, success: c.processed || null, retryAt: c.retry || null, parent, retry: "contact" };
    if (!eligible) add("identify", k, refs, flags.ai ? "wait" : "off", null, { parent });
    else if (c.identified) add("identify", k, refs, "ok", null, { success: c.processed, result: "已识别联系人" });
    else if (code) add("identify", k, refs, "review", code, extra);
    else timed("identify", k, refs, since, "recognition", extra);
    const canWrite = eligible && flags.drive && c.identified && c.ready;
    const start = clock(key, c.fp + refs.book + canWrite + String(c.emailDue));
    const same = x.fp === c.fp && x.book === refs.book;
    const more = {
      since: start,
      parent,
      retry: "contact",
      retryAt: c.retry || null,
      success: x.success || null,
      row: x.row,
      version: x.version,
      email: x.email,
      reply: x.reply,
    };
    const error = reason(c.emailIssue) || code;
    if (!canWrite) add("excel", key, refs, flags.drive ? "wait" : "off", null, { parent });
    else if (error) add("excel", key, refs, "review", error, more);
    else if (c.exported && !c.emailDue && same && x.success && x.version)
      add("excel", key, refs, "ok", null, { ...more, result: x.changed ? "写入后回读一致" : "原有内容一致" });
    else if (c.exported && !c.emailDue && !same)
      add("excel", key, refs, "unknown", null, { result: "存量记录缺少版本证据" });
    else timed("excel", key, refs, start, "excel", more);
    if (same && x.version && x.success) {
      const meta = {
        row: x.row,
        version: x.version,
        since: x.at,
        rounds: x.rounds || 0,
        success: x.matched,
        importedVersion: x.importedVersion,
      };
      const id = "source:" + c.id;
      if (!configured || !hourly) add("directory", id, refs, "off");
      else if (!approved) add("directory", id, refs, "wait", null, meta);
      else if (x.matched) add("directory", id, refs, "ok", null, { ...meta, result: "工作进程表版本和邮件写入行一致" });
      else if (x.missing) add("directory", id, refs, "review", "scope", meta);
      else if (x.rounds >= 2) add("directory", id, refs, "delay", "source", meta);
      else add("directory", id, refs, "wait", null, meta);
    }
  }
  const denied = checks.filter((c) => c.code === "access" || c.code === "shared");
  const common =
    shared ||
    (new Set(denied.map((c) => c.book).filter(Boolean)).size > 1 && denied.some((c) => c.code === "shared"));
  if (common) {
    for (const c of denied) {
      c.parent = "drive:shared";
      if (c.book) affected.add(c.book);
    }
    if (shared) for (const t of enabledTargets) affected.add(bookId(t.file));
    add("task", "drive:shared", { impact: [...affected] }, "block", "shared");
  } else if (jobs.directory.success || jobs.binding.success) {
    add("task", "drive:shared", {}, "ok", null, {
      success: Math.max(jobs.directory.success || 0, jobs.binding.success || 0),
    });
  }
  for (const c of checks) {
    if (c.code === "mail" && checks.some((q) => q.key === "job:mail" && q.code)) c.parent = "job:mail";
    if (c.code === "source" && checks.some((q) => q.key === "job:directory" && q.code)) c.parent = "job:directory";
  }
  return {
    checks,
    baseline: {
      services: people.length,
      mailboxes: checks.filter((c) => c.stage === "mail" && !["off", "skip"].includes(c.state)).length,
      workbooks: enabledTargets.length,
      approvedRoots: approved ? roots.length : 0,
      archive: !!archive?.active,
      binding: !!matching?.active,
      ai: flags.ai,
      email: flags.email,
      hourly,
      inventory: inventory.files,
      otherFiles: inventory.errors || [],
    },
  };
}
