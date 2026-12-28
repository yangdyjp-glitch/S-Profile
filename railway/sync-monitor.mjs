import { DatabaseSync } from "node:sqlite";
import { bookId, collect, reason, checkImport, descriptions } from "./sync-checks.mjs";

const minute = 60000,
  trial = 48 * 60 * minute;
const levels = { review: 1, delay: 2, block: 3 };
const notes = [
  "核对授权",
  "核查服务器副本",
  "核对服务归属",
  "复核人工修改",
  "等待原任务重试",
  "观察补拉",
  "已修复配置",
];
const reject = (message, publicStatus = 409) => {
  throw Object.assign(new Error(message), { publicStatus });
};
const unavailable = { state: "unknown", at: null, notify: false };

// Independent WAL, no foreign keys or writes to any business table. Only typed
// evidence crosses this boundary. Neither an IMAP error nor a payload is logged.
export function syncMonitor(path, env, now = Date.now, logger = console) {
  let db,
    stopped = false,
    timer,
    busy = false,
    failed = false,
    connect,
    sampling = false,
    lastLog = 0;
  const enabled = env.SYNC_MONITOR_ENABLED === "1";
  const off = { state: "off", at: null, notify: false };
  const get = (q, ...args) => db.prepare(q).get(...args);
  const rows = (q, ...args) => db.prepare(q).all(...args);
  const run = (q, ...args) => db.prepare(q).run(...args);
  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (e) {
      try {
        db.exec("ROLLBACK");
      } catch {}
      throw e;
    }
  }
  const read = (k) => JSON.parse(get("SELECT data FROM evidence WHERE k=?", k)?.data || "{}");
  function put(k, v) {
    run("INSERT INTO evidence VALUES(?,?) ON CONFLICT(k) DO UPDATE SET data=excluded.data", k, JSON.stringify(v));
  }
  function setup() {
    db = new DatabaseSync(path);
    db.exec(`PRAGMA busy_timeout=100; PRAGMA journal_mode=WAL;
      CREATE TABLE IF NOT EXISTS evidence(k TEXT PRIMARY KEY,data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS incidents(id INTEGER PRIMARY KEY,object TEXT,code TEXT,level TEXT,first INT,last INT,
        closed INT,prior INT,owner TEXT,claimed INT,mute INT,attempt INT,retries INTEGER DEFAULT 0,detail TEXT,proof TEXT);
      CREATE UNIQUE INDEX IF NOT EXISTS active_case ON incidents(object,code) WHERE closed IS NULL;
      CREATE INDEX IF NOT EXISTS recent_case ON incidents(closed,last);
      CREATE TABLE IF NOT EXISTS journal(id INTEGER PRIMARY KEY,incident INT,actor TEXT,at INT,action TEXT,note TEXT);
      CREATE INDEX IF NOT EXISTS by_incident ON journal(incident,id);
      CREATE TABLE IF NOT EXISTS alerts(id INTEGER PRIMARY KEY,incident INT,at INT,kind TEXT,code TEXT,n INT);
      CREATE TABLE IF NOT EXISTS receipts(actor TEXT PRIMARY KEY,seq INT);
      CREATE TABLE IF NOT EXISTS samples(at INT PRIMARY KEY,stats TEXT);`);
  }
  if (enabled)
    try {
      setup();
    } catch {
      failed = true;
      try {
        db?.close();
      } catch {}
      db = null;
    }
  function safe(fn) {
    if (!enabled || stopped || !db) return;
    try {
      return fn();
    } catch {
      failed = true;
    }
  }
  function record(k, fields) {
    safe(() => put(k, { ...read(k), ...fields }));
  }
  function pulse(job, step, error) {
    const at = now();
    const patch = { [step]: at };
    if (step === "start") patch.progress = at;
    if (step === "success" || step === "failed")
      Object.assign(patch, { end: at, error: error ? reason(error) : null });
    record("job:" + job, patch);
  }
  function formal(batch, state, store) {
    safe(() => transaction(() => checkImport(batch, state, store, read, put)));
  }
  const log = (id, action, actor = "system", note = "") =>
    run("INSERT INTO journal(incident,actor,at,action,note) VALUES(?,?,?,?,?)", id, actor, now(), action, note);
  const alert = (id, kind, code, n) =>
    run("INSERT INTO alerts(incident,at,kind,code,n) VALUES(?,?,?,?,?)", id, now(), kind, code, n);
  function reconcile(checks, meta) {
    const at = now(),
      active = rows("SELECT * FROM incidents WHERE closed IS NULL");
    const index = new Map(checks.map((c) => [c.key, c]));
    const existing = new Map(active.map((i) => [i.object + "|" + i.code, i]));
    const live = env.SYNC_MONITOR_NOTIFY === "1" && at - meta.since >= trial;
    meta.directSince ||= at;
    const directLive=env.MAIL_DIRECT_NOTIFY==="1" && at-meta.directSince>=trial;
    const direct=c=>["extract","direct","reconcile"].includes(c.stage)||c.job==="extract"||c.key?.startsWith("ai:");
    const deliver=c=>direct(c)?directLive&&meta.directNotify:live&&meta.notify;
    const open = checks.filter((c) => levels[c.state]);
    const roots = new Set(open.map((c) => c.key));
    // A downstream delay is visible, but its notification belongs to the root.
    for (const c of open) {
      const parent = c.parent && roots.has(c.parent) ? c.parent : null;
      const old = existing.get(c.key + "|" + c.code);
      const detail = JSON.stringify({ ...c, parent });
      const count = c.impact?.length || 1;
      if (!old) {
        const prior = get(
          "SELECT id FROM incidents WHERE object=? AND code=? ORDER BY id DESC LIMIT 1",
          c.key,
          c.code,
        );
        const id = run(
          "INSERT INTO incidents(object,code,level,first,last,prior,detail) VALUES(?,?,?,?,?,?,?)",
          c.key,
          c.code,
          c.state,
          at,
          at,
          prior?.id ?? null,
          detail,
        ).lastInsertRowid;
        log(id, "首次发现");
        if (deliver(c) && !parent) alert(id, "首次发现", c.code, count);
      } else {
        const up = levels[c.state] > levels[old.level];
        const detached = JSON.parse(old.detail).parent && !parent;
        run(
          "UPDATE incidents SET last=?,level=?,detail=? WHERE id=?",
          at,
          up ? c.state : old.level,
          detail,
          old.id,
        );
        if (up || detached) {
          const kind = up ? "级别升级" : "独立跟进";
          log(old.id, kind);
          if (deliver(c) && !parent && (up || !(old.mute > at))) alert(old.id, kind, c.code, count);
        }
      }
    }
    for (const i of active) {
      const ok = index.get(i.object),
        old = JSON.parse(i.detail);
      if(/^(excel:|source:|job:excel$|directory:)/.test(i.object)||["excel","directory"].includes(old.stage)||
        ["column","reply","changed","source"].includes(i.code)){
        run("UPDATE incidents SET closed=?,proof=? WHERE id=?",at,JSON.stringify({at,method:"规则停用",result:"保留历史审计",scope:[i.object]}),i.id);
        log(i.id,"规则停用");
        continue;
      }
      // Never resolve by disappearance, acknowledgement, timeout, a preview or a
      // disabled switch. A successful sample must postdate detection.
      if (ok?.state !== "ok" || !(ok.success >= i.first) || ok.pending || ok.success <= (old.success || 0))
        continue;
      if (checks.some((c) => c.parent === i.object && ["wait", "delay", "unknown"].includes(c.state))) continue;
      if (
        i.object.startsWith("mail:") &&
        active.some(
          (d) =>
            JSON.parse(d.detail).parent === i.object &&
            !["ok", "skip", "off"].includes(index.get(d.object)?.state),
        )
      )
        continue;
      const proof = {
        at: ok.success,
        stage: ok.stage,
        scope: old.impact || [old.service || old.student || i.object],
        method: i.retries ? "指定对象重试后验证" : i.claimed ? "接手后自动验证" : "自动验证",
        row: ok.row,
        version: ok.version,
        result: ok.result,
      };
      run("UPDATE incidents SET closed=?,proof=? WHERE id=?", at, JSON.stringify(proof), i.id);
      log(i.id, "恢复");
      if (deliver(old) && !old.parent) alert(i.id, "恢复", i.code, proof.scope.length);
    }
    if (live && !meta.notify) {
      const n = rows("SELECT detail FROM incidents WHERE closed IS NULL").filter(
        (i) => !JSON.parse(i.detail).parent&&!direct(JSON.parse(i.detail)),
      ).length;
      if (n) alert(null, "存量汇总", null, n);
    }
    if(directLive&&!meta.directNotify){
      const n=open.filter(c=>direct(c)&&!c.parent).length;
      if(n)alert(null,"直连存量汇总",null,n);
    }
    meta.directNotify=directLive;
    meta.notify = live;
  }
  function save(checks, baseline = {}) {
    const at = now();
    return transaction(() => {
      const meta = read("meta");
      // A long collection gap requires a fresh silent observation window.
      if (!meta.since || at - meta.at > 5 * minute) {
        meta.directSince=at;
        meta.directNotify=false;
        meta.since = at;
        meta.notify = false;
      }
      reconcile(checks, meta);
      Object.assign(meta, { at, baseline });
      const waits = {};
      for (const c of checks) {
        if (!["wait", "delay", "block"].includes(c.state)) continue;
        const group = c.backfill ? "backfill" : c.stage;
        const w = (waits[group] ??= { count: 0, longest: 0 });
        w.count++;
        w.longest = Math.max(w.longest, at - (c.since || at));
      }
      put("meta", meta);
      put("snapshot", checks);
      run("INSERT OR REPLACE INTO samples VALUES(?,?)", at, JSON.stringify(waits));
      run("DELETE FROM samples WHERE at<?", at - 7 * 86400000);
      return { ...meta, waits };
    });
  }
  async function tick() {
    if (!enabled || stopped || sampling || !connect) return;
    sampling = true;
    try {
      if (!db) setup();
      failed = false;
      const data = await connect.load();
      if (stopped || failed) return;
      const { checks, baseline } = collect({ ...data, read, put, at: now() });
      if (failed) return;
      const meta = save(checks, baseline);
      if (!lastLog || now() - lastLog >= (now() - Math.max(meta.since,meta.directSince) < 4 * minute ? minute : 15 * minute)) {
        lastLog = now();
        const tally = {};
        for (const c of checks) {
          const k = c.stage + "_" + c.state;
          tally[k] = (tally[k] || 0) + 1;
        }
        logger.info(
          "sync-monitor",
          JSON.stringify({
            at: meta.at,
            since: meta.since,directSince:meta.directSince,directNotify:meta.directNotify,
            notify: meta.notify,
            baseline: { ...baseline, otherFiles: baseline.otherFiles.length },
            tally,
            mailIssues:checks.filter(c=>c.stage==="mail"&&c.code).map(c=>c.code),
            retired: get("SELECT count(*) n FROM journal WHERE action='规则停用'").n,
            waits: meta.waits,
            verified: {
              in: checks.filter((c) => c.incoming?.success >= meta.since).length,
              out: checks.filter((c) => c.outgoing?.success >= meta.since).length,
              direct: checks.filter((c) => c.stage === "direct" && c.state === "ok" && c.success >= meta.since)
                .length,
              reconcile: checks.filter((c) => c.stage === "reconcile" && c.state === "ok" && c.success >= meta.since)
                .length,
            },
          }),
        );
      }
    } catch {
      failed = true;
    } finally {
      sampling = false;
    }
  }
  function start(deps) {
    connect = deps;
    if (!enabled) return;
    timer = setInterval(tick, minute);
    timer.unref();
    return tick();
  }
  function report(actor, brief = false) {
    if (!enabled) return off;
    return (
      safe(() => {
        const meta = read("meta");
        if (failed || !meta.at || now() - meta.at > 3 * minute) return { ...unavailable, at: meta.at || null };
        const notify = (!!meta.notify && env.SYNC_MONITOR_NOTIFY === "1") || (!!meta.directNotify && env.MAIL_DIRECT_NOTIFY==="1");
        const notices = notify
          ? rows(
              "SELECT * FROM alerts WHERE id>coalesce((SELECT seq FROM receipts WHERE actor=?),0) ORDER BY id DESC LIMIT 100",
              actor,
            )
          : [];
        const top = { state: "on", ...meta, notify, notices };
        if (brief) return { state: top.state, at: meta.at, notify, notices };
        const events = rows(
          "SELECT * FROM incidents WHERE closed IS NULL OR id IN (SELECT id FROM incidents WHERE closed IS NOT NULL ORDER BY closed DESC LIMIT 100) ORDER BY CASE WHEN closed IS NOT NULL THEN 4 WHEN level='block' THEN 1 WHEN level='delay' THEN 2 ELSE 3 END,first",
        );
        const peak = {};
        for (const row of rows("SELECT stats FROM samples WHERE at>=?", now() - trial)) {
          for (const [k, w] of Object.entries(JSON.parse(row.stats))) {
            const s = (peak[k] ??= { count: 0, longest: 0 });
            s.count = Math.max(s.count, w.count);
            s.longest = Math.max(s.longest, w.longest);
          }
        }
        return {
          ...top,
          peak,
          notes,
          descriptions,
          checks: read("snapshot"),
          events: events.map((i) => ({
            ...i,
            detail: JSON.parse(i.detail),
            proof: JSON.parse(i.proof),
            history: rows(
              "SELECT actor,at,action,note FROM journal WHERE incident=? ORDER BY id DESC LIMIT 30",
              i.id,
            ),
          })),
        };
      }) ?? unavailable
    );
  }
  async function action(actor, input) {
    if (!enabled || failed || !db || report(actor, true).state !== "on") reject("采集暂停或状态未知");
    const { id, action, note, minutes } = input;
    if (!Number.isSafeInteger(id) || id <= 0) reject("记录编号无效", 422);
    if (action === "read") {
      if (!get("SELECT 1 FROM alerts WHERE id=?", id)) reject("通知不存在");
      run(
        "INSERT INTO receipts VALUES(?,?) ON CONFLICT(actor) DO UPDATE SET seq=max(seq,excluded.seq)",
        actor,
        id,
      );
      return { ok: true };
    }
    const i = get("SELECT * FROM incidents WHERE id=? AND closed IS NULL", id);
    if (!i) reject("事件已恢复或不存在");
    if (!notes.includes(note)) reject("请选择处理说明", 422);
    if (action === "claim" || action === "mute") {
      if (action === "mute" && ![15, 30, 60, 120].includes(minutes)) reject("静默时间无效", 422);
      transaction(() => {
        if (action === "claim") {
          if (i.owner === actor) return;
          run("UPDATE incidents SET owner=?,claimed=? WHERE id=?", actor, now(), id);
        } else run("UPDATE incidents SET mute=? WHERE id=?", now() + minutes * minute, id);
        log(id, action === "mute" ? "静默 " + minutes + " 分钟" : "接手", actor, note);
      });
      return { ok: true };
    }
    const c = read("snapshot").find((c) => c.key === i.object && c.code === i.code);
    if (
      action !== "retry" ||
      !c?.retry ||
      !connect ||
      busy ||
      i.attempt > now() - 2 * minute ||
      get("SELECT 1 FROM incidents WHERE object=? AND attempt>? LIMIT 1", i.object, now() - 2 * minute)
    )
      reject("不可重复重试，请等待原任务或先修复配置");
    transaction(() => {
      run("UPDATE incidents SET attempt=?,retries=retries+1 WHERE id=?", now(), id);
      log(id, "请求重试", actor, note);
    });
    busy = true;
    let accepted = false;
    try {
      accepted = !!(await connect.retry(c));
    } catch {
      /* never replay a business action */
    } finally {
      busy = false;
      safe(() => log(id, accepted ? "重试结束，等待验证" : "未执行或未完成", actor));
      void tick();
    }
    if (!accepted) reject("对象已变化、暂停或正在处理");
    return { ok: true };
  }
  function matches(entries, checks, at, root) {
    safe(() => {
      const previous = read("matches").rows || {},
        rows = Object.create(null);
      for (const { row, book, stamp, reasons } of entries) {
        if (row.bound || !row.candidates.length) continue;
        const old = previous[row.service];
        const conflict = !!(
          reasons?.length ||
          row.candidates.length !== 1 ||
          checks.get(stamp)?.issue ||
          !book?.ancestors?.includes(root) ||
          row.candidates[0].blocked
        );
        rows[row.service] = {
          book: bookId(book?.id),
          conflict,
          stamp,
          since: old?.stamp === stamp && old ? old.since : at,
          rounds: old && old.stamp === stamp ? old.rounds + 1 : 1,
        };
      }
      put("matches", { rows, at });
    });
  }
  return {
    enabled,
    record,
    pulse,
    formal,
    matches,
    start,
    tick,
    report,
    action,
    close() {
      stopped = true;
      clearInterval(timer);
      db?.close();
    },
  };
}
