import { DatabaseSync } from "node:sqlite";
import { randomBytes, hkdfSync, createCipheriv, createDecipheriv } from "node:crypto";
import { decode, office, ordinaryNotice, surnameOnly } from "./mail-analysis.mjs";
import { party } from "./mail-roles.mjs";

export function mailStore(path, secret) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    PRAGMA busy_timeout=3000;
    CREATE TABLE IF NOT EXISTS boxes(
      id INTEGER PRIMARY KEY, student TEXT NOT NULL, address TEXT UNIQUE, token BLOB, preferred TEXT,
      since TEXT, created INTEGER, enabled INTEGER DEFAULT 1, last INTEGER, issue TEXT, failedAt INTEGER, sentFolder TEXT);
    CREATE TABLE IF NOT EXISTS cursors(box INTEGER, folder TEXT, epoch TEXT, uid INTEGER, PRIMARY KEY(box,folder));
    CREATE TABLE IF NOT EXISTS messages(
      id INTEGER PRIMARY KEY, box INTEGER REFERENCES boxes, dir TEXT, hash TEXT, mid TEXT, at INTEGER,
      sender TEXT, recipients TEXT, subject TEXT, raw BLOB, notice INTEGER, service TEXT, kind TEXT, reason TEXT,
      manual INTEGER DEFAULT 0, parent INTEGER, partial INTEGER DEFAULT 0, UNIQUE(box,dir,hash));
    CREATE INDEX IF NOT EXISTS by_thread ON messages(box,mid);
    CREATE INDEX IF NOT EXISTS by_time ON messages(box,at);
    CREATE TABLE IF NOT EXISTS sources(box INTEGER,folder TEXT,epoch TEXT,uid INTEGER,msg INTEGER REFERENCES messages,
      PRIMARY KEY(box,folder,epoch,uid));
    CREATE TABLE IF NOT EXISTS contacts(id INTEGER PRIMARY KEY, student TEXT, service TEXT, address TEXT, name TEXT,
      school TEXT, faculty TEXT, lab TEXT, manual INTEGER DEFAULT 0, UNIQUE(student,service,address));
    CREATE TABLE IF NOT EXISTS links(msg INTEGER REFERENCES messages, contact INTEGER REFERENCES contacts,
      PRIMARY KEY(msg,contact));
    CREATE TABLE IF NOT EXISTS views(msg INTEGER REFERENCES messages, actor TEXT, at INTEGER, PRIMARY KEY(msg,actor));
    CREATE TABLE IF NOT EXISTS imap_seen(msg INTEGER PRIMARY KEY REFERENCES messages(id), observed_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, actor TEXT, at INTEGER, action TEXT, detail TEXT);
  `);
  const one = (q, ...args) => db.prepare(q).get(...args);
  const all = (q, ...args) => db.prepare(q).all(...args);
  const run = (q, ...args) => db.prepare(q).run(...args);
  const tx = (fn) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const val = fn();
      db.exec("COMMIT");
      return val;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  };
  // Backfill only unassigned notices from the original classifier, once per mail database.
  if (one("PRAGMA user_version").user_version === 0) tx(() => {
    const candidates = all(
      `SELECT m.id,m.sender,m.subject,m.reason FROM messages m JOIN boxes b ON b.id=m.box
       WHERE m.dir='in' AND m.kind='review' AND m.manual=0 AND m.partial=0 AND m.parent IS NULL
         AND m.reason='尚未确认来信身份'
         AND NOT EXISTS (SELECT 1 FROM links l WHERE l.msg=m.id)
         AND NOT EXISTS (SELECT 1 FROM contacts c WHERE c.student=b.student AND c.address=m.sender)`,
    );
    for (const m of candidates) {
      const reason = ordinaryNotice(m.sender, m.subject);
      if (!reason) continue;
      run("UPDATE messages SET kind='other',reason=? WHERE id=?", reason, m.id);
      run(
        "INSERT INTO audit(actor,at,action,detail) VALUES('system',?,'classify-notice',?)",
        Date.now(), JSON.stringify({ id: m.id, before: ["review", m.reason], after: ["other", reason] }),
      );
    }
    db.exec("PRAGMA user_version=1");
  });
  const resultMonitor = {};
  function key(purpose) {
    return hkdfSync("sha256", secret, "s-profile/mail/v1", purpose, 32);
  }
  function seal(purpose, data) {
    const iv = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", key(purpose), iv);
    const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
  }
  function read(purpose, data) {
    const cipher = createDecipheriv("aes-256-gcm", key(purpose), data.slice(0, 12));
    cipher.setAuthTag(data.slice(12, 28));
    return Buffer.concat([cipher.update(data.slice(28)), cipher.final()]);
  }
  function contact(student, service, address, fields, manual = false) {
    const values = ["name", "school", "faculty", "lab"].map((k) =>
      String(fields[k] || "")
        .trim()
        .slice(0, 400),
    );
    run(
      `INSERT INTO contacts(student,service,address,name,school,faculty,lab,manual) VALUES(?,?,?,?,?,?,?,?)
      ON CONFLICT(student,service,address) DO UPDATE SET
      name=CASE WHEN excluded.manual=1 OR contacts.name='' THEN excluded.name ELSE contacts.name END,
      school=CASE WHEN excluded.manual=1 OR contacts.school='' THEN excluded.school ELSE contacts.school END,
      faculty=CASE WHEN excluded.manual=1 OR contacts.faculty='' THEN excluded.faculty ELSE contacts.faculty END,
      lab=CASE WHEN excluded.manual=1 OR contacts.lab='' THEN excluded.lab ELSE contacts.lab END,
      manual=excluded.manual WHERE contacts.manual=0 OR excluded.manual=1`,
      student,
      service,
      address,
      ...values,
      +manual,
    );
    return one("SELECT * FROM contacts WHERE student=? AND service=? AND address=?", student, service, address);
  }
  function classify(box, id, dir, m, services) {
    const parent = m.refs
      .map((ref) => all("SELECT id,service FROM messages WHERE mid=? AND box=? AND dir='out'", ref, box.id))
      .find((rows) => rows.length === 1)?.[0];
    const allowed = (s) => services.includes(s);
    const chosen =
      parent?.service && !allowed(parent.service)
        ? null
        : [parent?.service, box.preferred, services.length === 1 ? services[0] : null].find(allowed) || null;
    const finish = (kind, reason, ids = [], service = chosen) => {
      run(
        "UPDATE messages SET kind=?,reason=?,service=?,parent=? WHERE id=?",
        kind,
        reason,
        service,
        parent?.id || null,
        id,
      );
      for (const cid of ids) run("INSERT OR IGNORE INTO links VALUES(?,?)", id, cid);
    };
    const prior = all(
      `SELECT DISTINCT c.* FROM contacts c JOIN links l ON c.id=l.contact JOIN messages m ON m.id=l.msg
      WHERE m.box=? AND m.dir='out' AND c.student=? AND m.kind='sent'`,
      box.id,
      box.student,
    ).filter((c) => allowed(c.service));
    if (dir === "in") {
      const thread = parent ? all("SELECT contact FROM links WHERE msg=?", parent.id).map((r) => r.contact) : [];
      const pool = prior.filter((c) => (parent ? thread.includes(c.id) : !chosen || c.service === chosen));
      if (m.flags === "bounce") {
        const failed = pool.filter((c) => (m.failed ? c.address === m.failed : pool.length === 1));
        return finish("bounce", "投递失败", parent && failed.length === 1 ? [failed[0].id] : []);
      }
      const systemSender = m.flags === "office" && /^(?:no-?reply|support)[-_.@]/i.test(m.from);
      if (!m.refs.length && (!m.flags || systemSender)) {
        const reason = ordinaryNotice(m.from, m.subject);
        if (reason && !one("SELECT 1 FROM contacts WHERE student=? AND address=?", box.student, m.from))
          return finish("other", reason);
      }
      if (m.flags) return finish(m.flags, m.flags === "auto" ? "自动应答" : "事务或秘书来信");
      if (party(m,dir).staffSeen) return finish("review","待核对学校经办人");
      const found = pool.filter((c) => c.address === m.from);
      if (found.length === 1 && (parent || !m.refs.length))
        return finish(
          "reply",
          parent ? "原邮件与地址一致" : "同邮箱历史往来地址一致",
          [found[0].id],
          found[0].service,
        );
      return finish("review", parent ? "回信地址与原收件人不一致" : "尚未确认来信身份");
    }
    const x = m.identity;
    if (party(m,dir).staffSeen) return finish("review","待核对学校经办人");
    if (x.addressed && m.to.some(office)) return finish("review","公共邮箱，请核对实际联系人");
    if ((x.office && !x.addressed) || (m.to.length && m.to.every(office))) return finish("office", "学校事务");
    if (!chosen) return finish("review", "请确认申请服务");
    if (!m.to.length || m.from !== box.address) return finish("review", "请核对发件人及收件人");
    if(m.to.length>1)return finish("review","请逐一确认教授收件人");
    // A shortened follow-up may reuse an already verified direct link. The
    // professor directory still checks mailbox uniqueness on every publication.
    const knownSurname = c => surnameOnly(x.name,c.name) && (!x.school || x.school===c.school) &&
      !office(c.address) && one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='direct_jobs'") &&
      one("SELECT 1 FROM direct_jobs WHERE contact=? AND state='done' AND issue IS NULL AND professor IS NOT NULL AND proof IS NOT NULL",c.id);
    const candidates = [];
    for (const addr of m.to) {
      if (office(addr)) continue;
      const existing = prior.find((c) => c.address === addr && c.service === chosen);
      if (!existing && (!x.addressed || !x.name || m.to.length > 1))
        return finish("review", "请确认教授身份和收件人");
      if (
        x.name &&
        prior.some(
          (c) =>
            c.service === chosen &&
            ((c.address !== addr && c.name === x.name) ||
              (c.address === addr && c.name && !c.manual && c.name !== x.name &&
                !knownSurname(c))),
        )
      )
        return finish("review", "姓名或邮箱存在冲突");
      candidates.push(addr);
    }
    if (!candidates.length) return finish("review", "未识别教授");
    finish(
      "sent",
      x.addressed ? "正文称呼与收件地址" : "已确认的往来地址",
      candidates.map((addr) => contact(box.student, chosen, addr, x).id),
    );
  }
  // A shared inbox cannot identify the reader. Never forge a personal view
  // or reopen a dismissed reminder when a mail client removes the Seen flag.
  const markSeen = (msg) => run("INSERT OR IGNORE INTO imap_seen(msg,observed_at) VALUES(?,?)", msg, Date.now());
  async function ingest(box, dir, folder, epoch, uid, raw, received, services, partial = false, seen = false) {
    const m = await decode(raw);
    const id = tx(() => {
      const insert = run(
        `INSERT OR IGNORE INTO messages(box,dir,hash,mid,at,sender,recipients,subject,raw,notice,kind,reason,service)
        VALUES(?,?,?,?,?,?,?,?,?,?,'pending','等待识别',?)`,
        box.id,
        dir,
        m.hash,
        m.mid,
        dir === "in" ? received : m.at || received,
        m.from,
        JSON.stringify(m.to),
        m.subject,
        seal("original:" + box.address, raw),
        +(dir === "in" && received >= box.created),
        services.includes(box.preferred) ? box.preferred : services.length === 1 ? services[0] : null,
      );
      const id = insert.changes
        ? insert.lastInsertRowid
        : one("SELECT id FROM messages WHERE box=? AND dir=? AND hash=?", box.id, dir, m.hash).id;
      run("INSERT OR IGNORE INTO sources VALUES(?,?,?,?,?)", box.id, folder, epoch, uid, id);
      if (dir === "in" && seen && received >= box.created) markSeen(id);
      run("INSERT OR REPLACE INTO cursors VALUES(?,?,?,?)", box.id, folder, epoch, uid);
      if (insert.changes && partial)
        run(
          "UPDATE messages SET partial=1,kind='review',reason='超出 24 MB，仅保存信头，请到原邮箱查看原信' WHERE id=?",
          id,
        );
      return insert.changes ? id : null;
    });
    if(id&&dir==="out"&&!partial)resultMonitor.monitor?.record("message:"+id,{since:Date.now(),fresh:true});
    // The notification has committed independently of matching. Retry interrupted work on the next pass.
    if (id && !partial)
      try {
        tx(() => classify(box, id, dir, m, services));
      } catch {
        /* pending */
      }
    return id;
  }
  async function retry(box, services, hasNewSent) {
    for (const row of all(
      "SELECT id,dir FROM messages WHERE box=? AND manual=0 AND partial=0 AND (kind='pending' OR (?=1 AND dir='in' AND kind IN ('review','bounce') AND parent IS NULL)) ORDER BY (kind='pending') DESC,id DESC LIMIT 100",
      box.id,
      +hasNewSent,
    )) {
      const m = await decode(
        read("original:" + box.address, one("SELECT raw FROM messages WHERE id=?", row.id).raw),
      );
      if (!one("SELECT manual FROM messages WHERE id=?", row.id).manual)
        tx(() => classify(box, row.id, row.dir, m, services));
    }
  }
  // Never read raw mail, addresses of students, attachments or private notes for the directory.
  function professorEvidence() {
    return all(`SELECT DISTINCT c.student,c.service,c.address,c.school,c.name,m.id,m.at,m.kind
      FROM contacts c JOIN links l ON l.contact=c.id JOIN messages m ON m.id=l.msg
      JOIN boxes b ON b.id=m.box AND b.student=c.student
      WHERE m.service=c.service AND m.partial=0 AND m.kind IN ('sent','reply')
        AND ((m.kind='sent' AND m.dir='out') OR (m.kind='reply' AND m.dir='in' AND m.sender=c.address))
        AND upper(coalesce(m.subject,'')) NOT LIKE '%TEST%' AND coalesce(m.subject,'') NOT LIKE '%测试%'
        AND NOT EXISTS (SELECT 1 FROM links x WHERE x.msg=m.id AND x.contact<>c.id)`);
  }
  return Object.assign(resultMonitor,{one, all, run, tx, seal, read, contact, ingest, markSeen, retry, professorEvidence, close: () => db.close()});
}
