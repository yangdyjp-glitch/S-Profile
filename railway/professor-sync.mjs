import { bindingManager } from "./professor-bindings.mjs";
import { decode } from "./mail-analysis.mjs";
import { compact, digest, evidence, extractProfessor, model, newText } from "./professor-ai.mjs";
import { driveCredential, mailCredential } from "./professor-credential.mjs";
import { driveSession, writeContact } from "./professor-drive.mjs";

import { bookId, testSubject } from "./sync-checks.mjs";
const check = (test, msg) => {
  if (!test) throw new Error(msg);
};
const signature = (c, rows) =>
  digest([
    model,
    c.address,
    c.manual,
    c.name,
    c.school,
    c.faculty,
    c.lab,
    rows.map((r) => [r.id, r.kind, r.hash]),
  ]);
const inJapan = (at) => new Date(at + 32400000).toISOString().slice(0, 19).replace("T", " ");
const safeIssue = (e) =>
  /^(?:Excel |已有人工|回信已被|Google |OpenAI |AI |教授|测试与|单元格|邮件|申请服务)/.test(e.message) &&
  e.message.length < 60
    ? e.message
    : "处理失败，稍后重试";

export function professorSync(store, validate, env = process.env, adapters = {}) {
  const { all, run, one, tx } = store;
  for (const sql of [
    "CREATE TABLE IF NOT EXISTS professor_targets (service TEXT PRIMARY KEY,student TEXT NOT NULL,file TEXT UNIQUE NOT NULL, enabled INTEGER DEFAULT 1, test INTEGER DEFAULT 0, issue TEXT, checked INTEGER)",
    "CREATE TABLE IF NOT EXISTS professor_profiles (contact INTEGER PRIMARY KEY, fingerprint TEXT, fields TEXT, processed INTEGER, exported TEXT, reply_hash TEXT, row_number INTEGER, issue TEXT, retry INTEGER DEFAULT 0)",
    "CREATE TABLE IF NOT EXISTS professor_confirmations (service TEXT PRIMARY KEY,student TEXT NOT NULL,file TEXT UNIQUE NOT NULL,blank INTEGER NOT NULL,approved INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS mail_contact_links ON links(contact,msg)",
    "CREATE TABLE IF NOT EXISTS professor_email_exports(contact INTEGER PRIMARY KEY, stamp TEXT, issue TEXT)",
  ])
    run(sql);
  let credential = {};
  try {
    credential = mailCredential(store, env);
  } catch {
    console.warn("Mail AI credential unavailable");
  }
  let drive = {};
  try {
    drive = driveCredential(store, env);
  } catch {
    console.warn("Mail Drive credential unavailable");
  }
  const ai = adapters.ai || extractProfessor;
  const send = adapters.write || writeContact;
  const auth = adapters.auth || driveSession;
  const getTarget = (service) => one("SELECT * FROM professor_targets WHERE service=?", service);
  const profile = (id) => one("SELECT * FROM professor_profiles WHERE contact=?", id);
  const emailFiles = new Set((env.PROFESSOR_EMAIL_FILES || "").split(",").map(x => x.trim()).filter(Boolean));
  const autoEmail = env.PROFESSOR_EMAIL_AUTO === "1";
  // Use the same confirmed, active binding as the mail exporter, including newly matched workbooks.
  // A filename match or a Drive folder permission never authorizes a write.
  // The original pilot flag allowed TEST messages on a live application.
  // Only an independently imported, matching production workbook may also
  // receive real addresses. A test-only file has no such directory binding.
  async function liveBinding(t) {
    const f = await adapters.directoryFile?.(t.file);
    return !!(f && f.id === t.file && f.student === t.student && f.service === t.service &&
      !f.historical && !f.issue && f.version && f.title && !/测试|\btest\b/i.test(f.title));
  }
  const automatic = (t) => autoEmail && (!t.test || t.liveBinding) && !!one(
    "SELECT 1 FROM professor_targets t JOIN professor_confirmations p USING(service,student,file) " +
    "WHERE t.service=? AND t.student=? AND t.file=? AND t.enabled=1 AND t.test=? " +
    "AND NOT EXISTS(SELECT 1 FROM drive_holds h WHERE h.service=t.service)",
    t.service, t.student, t.file, Number(!!t.test));
  const permitsEmail = (t) => (!t.test && emailFiles.has(t.file)) || automatic(t);
  const emailStamp = (t,c) => digest(["email-v1",t.file,c.address]);
  const needsEmail = (t,c) => permitsEmail(t) &&
    one("SELECT stamp FROM professor_email_exports WHERE contact=?",c.id)?.stamp !== emailStamp(t,c);
  // A deployment may seed one existing application. Never retarget a saved binding.
  if (env.MAIL_PROFESSOR_TARGET) {
    try {
      const { student, service, file, test } = JSON.parse(env.MAIL_PROFESSOR_TARGET);
      if (student && service && /^[\w-]{20,120}$/.test(file))
        run(
          "INSERT OR IGNORE INTO professor_targets(student,service,file,test) VALUES(?,?,?,?)",
          student,
          service,
          file,
          +(test === true),
        );
    } catch {
      console.warn("Mail professor target invalid");
    }
  }
  // A legacy target that has already exported a contact has passed the
  // previous strict identity check. Preserve that proven association.
  run(`INSERT OR IGNORE INTO professor_confirmations(service,student,file,blank,approved)
    SELECT t.service,t.student,t.file,0,? FROM professor_targets t
    WHERE EXISTS (SELECT 1 FROM professor_profiles p JOIN contacts c ON c.id=p.contact
      WHERE c.student=t.student AND c.service=t.service AND p.exported IS NOT NULL)`,Date.now());
  const matches=bindingManager(store,drive.account,adapters.roster,adapters,()=>scan(),env);
  let closed = false,
    running = false,
    timer;
  const source = (c) =>
    all(
      "SELECT m.id,m.hash,m.subject,m.at,m.kind,m.box,b.address,b.enabled,b.last,b.failedAt FROM messages m JOIN links l ON l.msg=m.id JOIN boxes b ON b.id=m.box " +
        "WHERE l.contact=? AND m.service=? AND b.student=? AND m.partial=0 AND m.kind IN ('sent','reply') ORDER BY m.at,m.id",
      c.id,
      c.service,
      c.student,
    );
  const contact = (id) => one("SELECT * FROM contacts WHERE id=?", id);
  const same = (target, c, fingerprint) => {
    if (closed) return false;
    const t = getTarget(target.service);
    const now = contact(c.id);
    return !!(
      t?.enabled &&
      t.file === target.file &&
      t.student === target.student &&
      now &&
      now.service === target.service &&
      now.student === target.student &&
      signature(now, source(now)) === fingerprint &&
      source(now).every((m) => m.enabled)
    );
  };
  async function collect(c, rows) {
    const out = [],
      signed = [],
      replies = [];
    for (const row of rows) {
      if (closed) throw new Error("stopped");
      const raw = one("SELECT raw FROM messages WHERE id=?", row.id).raw;
      const m = await decode(store.read("original:" + row.address, raw));
      if (row.kind === "sent") {
        if (m.to.length === 1 && m.to[0] === c.address) out.push(evidence(m.body, "out", c.name));
      } else {
        check(!m.flags || m.flags === "office", "邮件类型待确认");
        check(m.body && m.body !== "请下载原信查看 HTML 内容。", "邮件正文需人工核实");
        if (m.from === c.address) signed.push(evidence(m.body, "in", c.name));
        const body = newText(m.body);
        check(body, "邮件正文需人工核实");
        replies.push({ time: inJapan(row.at) + " #" + row.id, body });
      }
    }
    return {
      snippets: {
        out: [...new Set(out.filter(Boolean))].slice(0, 2),
        signature: [...new Set(signed.filter(Boolean))].slice(-2),
      },
      replies,
    };
  }

  // Reuse the exporter's own fingerprint and eligibility rules. No raw mail.
  function inspect(){
    const result=[];
    for(const c of all(`SELECT c.* FROM contacts c JOIN professor_targets t USING(service,student)
      WHERE t.enabled=1 AND EXISTS(SELECT 1 FROM links l JOIN messages m ON m.id=l.msg
        WHERE l.contact=c.id AND m.kind='sent' AND m.service=c.service)`)){
      const t=getTarget(c.service), rows=source(c);
      if(!rows.some(r=>r.kind==="sent")||rows.some(r=>testSubject.test(r.subject)))continue;
      const fp=signature(c,rows), p=profile(c.id);
      const same=p?.fingerprint===fp;
      const email=one("SELECT stamp,issue FROM professor_email_exports WHERE contact=?",c.id);
      if(t.test)t.liveBinding=!!email;
      result.push({id:c.id,student:c.student,service:c.service,fp,enabled:rows.every(r=>r.enabled),
        ready:!automatic(t)||rows.every(r=>r.last&&!r.failedAt),
        identified:same&&!!p.fields,processed:p?.processed,
        exported:same&&p.exported===fp,issue:same?p.issue:null,retry:p?.retry,
        emailDue:needsEmail(t,c),emailIssue:email?.stamp===emailStamp(t,c)?email.issue:null});
    }
    return result;
  }

  async function processOne(t, c, rows, getHeaders, retry=false) {
    let fp = signature(c, rows);
    let cache = profile(c.id);
    if (!retry && cache?.exported === fp && cache.fingerprint === fp && !cache.issue && !needsEmail(t,c)) return;
    if (!retry && cache?.retry > Date.now() && cache.fingerprint === fp) return;
    const test = rows.some((r) => testSubject.test(r.subject));
    if (test && !t.test) return;
    check(!test || rows.every((r) => testSubject.test(r.subject)), "测试与正式邮件混合，请核对");
    if (!rows.every((m) => m.enabled) || !rows.some((m) => m.kind === "sent")) return;
    if (cache?.fingerprint === fp && cache.fields && !drive.account) return;
    const emailOnly = cache?.exported === fp && cache?.fingerprint === fp && !!cache?.fields;
    const { snippets, replies } = emailOnly ? { replies: [] } : await collect(c, rows);
    if (!same(t, c, fp)) return;
    let fields;
    if (cache?.fingerprint !== fp || !cache.fields) {
      check(snippets.out.length || snippets.signature.length, "教授信息不足，请核对发件");
      const p = await ai(snippets, credential.key);
      if (!same(t, c, fp)) return;
      check(p.name && compact(p.name) === compact(c.name), "教授姓名待核实");
      check(!p.school || !c.school || compact(c.school) === compact(p.school), "教授学校待核实");
      check(!p.faculty || !c.faculty || compact(c.faculty) === compact(p.faculty), "教授所属学院待核实");
      check(!p.lab || !c.lab || c.lab === p.lab, "教授官网待核实");
      check(p.school || c.school, "教授学校缺失");
      fields = { major: p.major || "", title: p.title || "", labName: p.labName || "" };
      tx(() => {
        if (!c.manual) store.contact(c.student, c.service, c.address, p);
        c = contact(c.id);
        fp = signature(c, rows);
        run(
          "INSERT INTO professor_profiles(contact,fingerprint,fields,processed) VALUES(?,?,?,?) " +
            "ON CONFLICT(contact) DO UPDATE SET fingerprint=excluded.fingerprint,fields=excluded.fields,processed=excluded.processed,issue=NULL,retry=0",
          c.id,
          fp,
          JSON.stringify(fields),
          Date.now(),
        );
        run(
          "INSERT INTO audit(actor,at,action,detail) VALUES('system',?,'professor-ai',?)",
          Date.now(),
          JSON.stringify({ contact: c.id, model }),
        );
      });
    } else fields = JSON.parse(cache.fields);
    if (!drive.account || !same(t, c, fp)) return;
    const headers = await getHeaders();
    const includeEmail = !test && permitsEmail(t);
    if (emailOnly && !includeEmail) return;
    const active = async () => (await validate(t)) === t.title &&
      (!includeEmail || !t.test || await liveBinding(t)) && same(t, c, fp) &&
      (!includeEmail || (permitsEmail(t) && (!autoEmail || source(c).every(r => r.last != null && !r.failedAt))));
    if (!(await active())) return;
    const proof=one("SELECT blank FROM professor_confirmations WHERE service=? AND student=? AND file=?",t.service,t.student,t.file);
    t.confirmed=!!proof;
    t.allowBlankTitle=!!proof?.blank;
    const result = await send(
      t,
      {
        ...fields,
        school: c.school,
        faculty: c.faculty,
        lab: c.lab,
        name: c.name,
        email: includeEmail ? c.address : undefined,
        emailOnly,
        test,
        replies,
        previousReply: cache?.reply_hash,
        trackVersion:store.monitor?.enabled&&!test,
      },
      headers,
      active,
    );
    if (!same(t, c, fp)) return;
    tx(() => {
      if (includeEmail)
        run("INSERT INTO professor_email_exports(contact,stamp,issue) VALUES(?,?,?) ON CONFLICT(contact) DO UPDATE SET stamp=excluded.stamp,issue=excluded.issue",
          c.id,emailStamp(t,c),result.emailIssue || null);
      if(!proof)run("INSERT OR IGNORE INTO professor_confirmations(service,student,file,blank,approved) VALUES(?,?,?,0,?)",t.service,t.student,t.file,Date.now());
      run(
        "UPDATE professor_profiles SET exported=?,reply_hash=?,row_number=?,issue=NULL,retry=0 WHERE contact=?",
        fp,
        emailOnly ? cache.reply_hash : result.hash,
        result.row,
        c.id,
      );
      run(
        "INSERT INTO audit(actor,at,action,detail) VALUES('system',?,'professor-excel',?)",
        Date.now(),
        JSON.stringify({ contact: c.id, row: result.row, emailIssue: result.emailIssue }),
      );
    });
    if(!test&&store.monitor?.enabled){
      const at=Date.now();
      store.monitor.record("write:"+c.id,{at,book:bookId(t.file),fp,row:result.row,version:result.version||null,
        changed:!!result.changed,email:includeEmail&&!result.emailIssue,
        reply:rows.some(r=>r.kind==="reply"),success:result.emailIssue?null:at,
        rounds:0,batch:null,matched:null,missing:false,importedVersion:null});
    }
  }
  let lastSummary;
  function reportEmail(stats) {
    if (!autoEmail || adapters.manual) return;
    const summary = JSON.stringify({
      automatic: true, drive: !!drive.account, extraction: !!credential.key,
      ...stats,
      ...one("SELECT count(*) AS enabled, count(*) FILTER(WHERE test=1) AS allowsTests " +
        "FROM professor_targets WHERE enabled=1"),
      ...one("SELECT count(*) AS confirmed, count(*) FILTER(WHERE EXISTS (" +
        "SELECT 1 FROM boxes b WHERE b.student=t.student AND b.enabled=1 AND b.last IS NOT NULL AND b.failedAt IS NULL" +
        ")) AS mailboxReady FROM professor_targets t JOIN professor_confirmations p USING(service,student,file) " +
        "WHERE t.enabled=1"),
      ...one("SELECT count(*) FILTER(WHERE e.issue IS NULL) AS verified, count(*) FILTER(WHERE e.issue IS NOT NULL) AS conflicts " +
        "FROM professor_email_exports e JOIN contacts c ON c.id=e.contact JOIN professor_targets t " +
        "ON t.student=c.student AND t.service=c.service WHERE t.enabled=1"),
    });
    if (summary !== lastSummary) console.info("professor-email", summary);
    lastSummary = summary;
  }
  async function scan(only) {
    if (closed || running || !credential.key) return;
    running = true;
    let attempted=false;
    if(!only)store.monitor?.pulse("excel","start");
    let headers;
    const getHeaders = () => (headers ??= auth(drive.account));
    const stats = { readyInBatch: 0, officialContacts: 0, excludedTests: 0 };
    try {
      // A pre-enabled workbook without a mailbox must not consume a worker slot.
      const eligible = `FROM professor_targets t LEFT JOIN drive_holds h ON h.service=t.service
        WHERE t.enabled=1 AND EXISTS (SELECT 1 FROM boxes b WHERE b.student=t.student
          AND b.enabled=1 AND (h.service IS NULL OR (b.last IS NOT NULL AND b.failedAt IS NULL)))`;
      const queue=only?all("SELECT t.*,h.service AS pending "+eligible+" AND t.service=? AND t.student=? AND h.service IS NULL",only.service,only.student):
        all("SELECT t.*,h.service AS pending " + eligible + " ORDER BY t.checked,t.service LIMIT 30");
      for (const t of queue) {
        if(only&&bookId(t.file)!==only.book)continue;
        if(!only)store.monitor?.pulse("excel","progress");
        if (closed) return;
        let issue = null;
        try {
          t.title = await validate(t);
          check(t.title, "申请服务无效，已停止处理");
          if (closed) return;
          if (t.pending) {
            const active = () => !closed && !!one("SELECT 1 " + eligible +
              " AND t.service=? AND t.student=? AND t.file=?", t.service, t.student, t.file);
            if (!active()) continue;
            await matches.activate(t, active);
            if (!active() || one("SELECT 1 FROM drive_holds WHERE service=?", t.service)) continue;
          }
          if (autoEmail && t.test) t.liveBinding = await liveBinding(t);
          if (automatic(t)) stats.readyInBatch++;
          const people = all(
            "SELECT c.* FROM contacts c WHERE c.student=? AND c.service=? AND EXISTS " +
              "(SELECT 1 FROM links l JOIN messages m ON m.id=l.msg WHERE l.contact=c.id AND m.kind='sent' AND m.service=c.service)",
            t.student,
            t.service,
          );
          let count = 0;
          for (const c of people) {
            if(only&&c.id!==only.contact)continue;
            if (closed) return;
            const rows = source(c);
            const testing = rows.some(r => testSubject.test(r.subject));
            if(only&&testing)continue;
            if (testing) stats.excludedTests++;
            else if (automatic(t) && rows.some(r => r.kind === "sent")) stats.officialContacts++;
            const old = profile(c.id);
            const fp = signature(c, rows);
            if (
              !only && old?.fingerprint === fp &&
              (old.retry > Date.now() || (old.exported === fp && (testing || !needsEmail(t,c))) || (old.fields && !drive.account))
            )
              continue;
            if (!rows.every((m) => m.enabled) || (!t.test && rows.some((r) => testSubject.test(r.subject))))
              continue;
            if (++count > 6) break;
            try {
              check(
                !people.some(
                  (p) =>
                    p.id !== c.id &&
                    compact(p.name) === compact(c.name) &&
                    compact(p.school) === compact(c.school),
                ),
                "教授同名，请核实邮箱",
              );
              attempted=true;
              await processOne(t, c, rows, getHeaders,!!only);
            } catch (e) {
              if (closed) return;
              const now = profile(c.id);
              if (!contact(c.id)) continue;
              const next = signature(contact(c.id), source(c));
              if (next !== fp && now?.fingerprint !== next) continue;
              run(
                "INSERT INTO professor_profiles(contact,fingerprint,issue,retry) VALUES(?,?,?,?) " +
                  "ON CONFLICT(contact) DO UPDATE SET fields=CASE WHEN fingerprint=excluded.fingerprint THEN fields END,fingerprint=excluded.fingerprint,issue=excluded.issue,retry=excluded.retry",
                c.id,
                next,
                safeIssue(e),
                Date.now() + (String(e.message).startsWith("教授") ? 86400000 : 600000),
              );
            }
          }
        } catch (e) {
          issue = safeIssue(e);
        }
        if (!closed)
          run("UPDATE professor_targets SET issue=?,checked=? WHERE enabled=1 AND service=? AND student=? AND file=?",
            issue, Date.now(), t.service, t.student, t.file);
      }
      if(only)return attempted;
      reportEmail(stats);
      store.monitor?.pulse("excel","success");
    } catch {
      if(!only)store.monitor?.pulse("excel","failed");
      if (!closed) console.warn("Professor synchronization unavailable");
    } finally {
      running = false;
    }
  }
  function settings(student, ids) {
    const box = one("SELECT MAX(enabled) AS active, COUNT(*) AS total FROM boxes WHERE student=?", student);
    return all("SELECT * FROM professor_targets WHERE student=?", student)
      .filter((t) => ids.includes(t.service))
      .map((t) => {
        const totals = one(
          "SELECT COUNT(p.fields) AS extracted, COUNT(CASE WHEN p.exported=p.fingerprint THEN 1 END) AS written, MAX(coalesce(p.issue,(SELECT e.issue FROM professor_email_exports e WHERE e.contact=c.id))) AS issue " +
            "FROM professor_profiles p JOIN contacts c ON c.id=p.contact WHERE c.student=? AND c.service=? " +
            "AND EXISTS (SELECT 1 FROM links l JOIN messages m ON m.id=l.msg WHERE l.contact=c.id AND m.kind='sent')",
          student,
          t.service,
        );
        const pending = !!one("SELECT 1 FROM drive_holds WHERE service=? AND file=?",t.service,t.file);
        const driveOnly = pending && !t.enabled;
        return {
          service: t.service,
          enabled: !!t.enabled,
          file: t.file,
          checked: t.checked,
          driveOnly,
          confirmed: !!one("SELECT 1 FROM professor_confirmations WHERE service=? AND student=? AND file=?",t.service,t.student,t.file),
          extracted: totals.extracted,
          written: totals.written,
          status: !t.enabled
            ? driveOnly ? "仅绑定工作簿" : "已暂停"
            : !box.active
              ? box.total ? "自动写入已开启，邮箱已暂停" : "自动写入已开启，等待绑定邮箱"
            : !credential.key
              ? "等待 OpenAI 授权"
              : t.issue ||
                totals.issue ||
                (!drive.account ? "等待 Google Drive 授权" : pending ? "自动写入已开启，等待邮箱同步和原表复核" : !t.checked ? "等待处理" : "已启用"),
        };
      });
  }
  function details(c) {
    const p = profile(c.id);
    if (!p || p.fingerprint !== signature(c, source(c))) return {};
    return {
      info: p.fields ? JSON.parse(p.fields) : undefined,
      excelRow: p.exported === p.fingerprint ? p.row_number : null,
      profileIssue: p.issue || one("SELECT issue FROM professor_email_exports WHERE contact=?",c.id)?.issue,
    };
  }
  function configure(student, service, action, url) {
    const t = getTarget(service);
    if (action === "bind") {
      check(!t, "申请服务已绑定");
      const id = /^https:\/\/docs\.google\.com\/spreadsheets\/d\/([\w-]{20,120})\/edit(?:[?#].*)?$/.exec(
        url,
      )?.[1];
      check(id, "Excel 链接无效");
      check(!one("SELECT 1 FROM professor_targets WHERE file=?", id), "Excel 已绑定其他申请服务");
      throw new Error("Excel 绑定前请先检查文件并确认归属");
    } else {
      check(t?.student === student && ["pause", "resume", "retry"].includes(action), "申请服务绑定无效");
      if (action === "retry") check(t.enabled, "Excel 写入已暂停，请先恢复");
      else tx(() => {
        run("UPDATE drive_holds SET optout=? WHERE service=? AND student=? AND file=?",
          +(action === "pause"), service, student, t.file);
        run("UPDATE professor_targets SET enabled=? WHERE service=?", +(action === "resume"), service);
      });
      if (action === "retry") {
        run("DELETE FROM professor_email_exports WHERE issue IS NOT NULL AND contact IN (SELECT id FROM contacts WHERE service=? AND student=?)",service,student);
        run(
          "UPDATE professor_profiles SET retry=0 WHERE contact IN (SELECT id FROM contacts WHERE service=? AND student=?)",
          service,
          student,
        );
      }
    }
    if (action !== "pause") void scan();
  }
  if (!adapters.manual && credential.key) {
    timer = setInterval(scan, 120000);
    timer.unref();
    void scan();
  }
  if (!adapters.manual && !credential.key && autoEmail)
    console.warn("professor-email", JSON.stringify({ automatic: true, extraction: false }));
  return {
    scan, inspect, flags:{ai:!!credential.key,drive:!!drive.account,email:autoEmail},
    matches,
    configure,
    settings,
    details,
    publicKey: drive.publicKey || credential.publicKey,
    close() {
      closed = true;
      matches.close();
      clearInterval(timer);
    },
  };
}
