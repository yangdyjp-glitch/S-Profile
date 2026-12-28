import { join } from "node:path";
import { mailAuthFailed, mailProvider } from "../lib/profile/mail-provider.mjs";
import { managesAcademics } from "../lib/profile/account-access.mjs";
import { responsibleTeacher, teacherLinks } from "../lib/profile/teacher-links.mjs";
import { checkpoint } from "./sync-preflight.mjs";
import { syncMonitor } from "./sync-monitor.mjs";
import { mailStore } from "./mail-store.mjs";
import { synchronizer } from "./mail-sync.mjs";
import { professorSync } from "./professor-sync.mjs";
import { nameKey } from "./professor-match.mjs";
import { createDirectory } from "./professor-directory.mjs";
import { decode } from "./mail-analysis.mjs";

const fail = (message = "没有邮件访问权限", status = 403) => {
  throw Object.assign(new Error(message), { publicStatus: status });
};
const check = (v, msg = "参数无效") => {
  if (!v) fail(msg, 422);
};
const noStore = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const json = (data) => Response.json(data, { headers: noStore });
const unpack = (row) => JSON.parse(row.data);
const servicesSQL = `SELECT s.id,s.student_id,s.data FROM services s
  WHERE NOT EXISTS (SELECT 1 FROM deleted_services d WHERE d.service_id=s.id)
    AND NOT EXISTS (SELECT 1 FROM deleted_students d WHERE d.student_id=s.student_id)`;
export function createMail(directory, secret, db, client, matchOptions = {}) {
  const store = mailStore(join(directory, "application-mail.sqlite"), secret);
  const { one, all, run, tx } = store;
  const env=matchOptions.env??process.env;
  const linksByAccount = matchOptions.teacherLinks ?? teacherLinks(env.APP_TEACHER_LINKS);
  if(env.RAILWAY_ENVIRONMENT_ID && env.SYNC_MONITOR_ENABLED==="0")
    void checkpoint(directory).then(result=>console.info("sync-monitor checkpoint",JSON.stringify(result)))
      .catch(()=>console.warn("sync-monitor checkpoint unavailable"));
  const monitor=syncMonitor(join(directory,"sync-monitor.sqlite"),env);
  store.monitor=monitor;
  const query = async (q, ...args) =>
    (
      await db
        .prepare(q)
        .bind(...args)
        .all()
    ).results;
  async function services(students) {
    if (!students.length) return [];
    const rows = await query(
      servicesSQL + " AND s.student_id IN (" + students.map(() => "?").join(",") + ")",
      ...students,
    );
    return rows
      .map((r) => ({ ...unpack(r), id: r.id, student: r.student_id }))
      .filter((s) => s.serviceType !== "teaching");
  }
  async function roster(){
    const [available,students,applications]=await Promise.all([
      query(servicesSQL),
      query("SELECT id,data FROM students WHERE NOT EXISTS (SELECT 1 FROM deleted_students d WHERE d.student_id=students.id)"),
      query("SELECT service_id,data FROM applications")
    ]);
    const names=new Map(students.map(s=>[s.id,unpack(s).name?.trim()]));
    const admitted=new Set(applications.filter(r=>{const a=unpack(r);return a.admitted&&!a.voided}).map(r=>r.service_id));
    const mailboxes=new Set(all("SELECT DISTINCT student FROM boxes WHERE enabled=1").map(b=>b.student));
    const history = new Map();
    for (const s of available) {
      if (unpack(s).serviceType === "teaching") continue;
      const key=nameKey(names.get(s.student_id));
      history.set(key,(history.get(key)||0)+1);
    }
    return available.flatMap(s=>{
      const a=unpack(s),name=names.get(s.student_id);
      if(!name||a.serviceType==="teaching"||!["progress","paused","applying"].includes(a.phase)||admitted.has(s.id))return [];
      const paused = a.phase === "paused" && Array.isArray(a.pauses) && a.pauses.at(-1);
      const deferred = a.phase === "paused" ? !!paused && !paused.end && paused.status === "延期" : a.status === "延期";
      const original = Array.isArray(a.original) ? a.original : [];
      return [{student:s.student_id,service:s.id,name,history:history.get(nameKey(name)),phase:a.phase,
        deferred,original,targets:Array.isArray(a.targets)?a.targets.filter(v=>typeof v==="string"):[],mail:mailboxes.has(s.student_id)}];
    }).sort((a,b)=>a.name.localeCompare(b.name,"zh-CN")||a.service.localeCompare(b.service));
  }
  const professors = professorSync(store, async (target) => {
    if (!(await services([target.student])).some((s) => s.id === target.service && ["progress","applying","paused"].includes(s.phase))) return null;
    const applications = await query("SELECT data FROM applications WHERE service_id=?",target.service);
    if (applications.some(r => {const a = unpack(r);return a.admitted && !a.voided;})) return null;
    const [student] = await query("SELECT data FROM students WHERE id=?", target.student);
    const name = student && unpack(student).name?.trim();
    return name ? name + " 进学部工作进程表.xlsx" : null;
  }, matchOptions.env ?? process.env, {
    ...matchOptions.adapters, roster, archiveQuery: query,
    directoryFiles: async () => (await query("SELECT id,data FROM professor_files")).map(r=>({...unpack(r),id:r.id})).filter(f=>!f.catalog),
    directoryFile: async (id) => {
      const [row] = await query("SELECT data FROM professor_files WHERE id=?", id);
      const file = row && unpack(row);
      return file?.catalog ? undefined : file;
    },
  });
  const sync = synchronizer(
    store,
    directory,
    async (student) => (await services([student])).map((s) => s.id),
    client,
    monitor,
  );
  async function scope(actor, student) {
    const manager = managesAcademics(actor);
    const students = student ? [student] : all("SELECT DISTINCT student FROM boxes").map((b) => b.student);
    const list = await services(students);
    if (manager || !list.length) return { manager, list };
    const [members, teachers] = await Promise.all([
      query('SELECT id,name FROM "user" WHERE coalesce(banned,0)=0 AND name=?', actor.name),
      query("SELECT id,data FROM catalogs WHERE kind='teacher'"),
    ]);
    const catalog = teachers.map(r => ({ ...unpack(r), id: r.id }));
    const id = responsibleTeacher(linksByAccount, actor, members, catalog, true);
    const activeTeacher = !!id && catalog.some(t => t.id === id && t.active !== false && !t.deleted);
    return { manager, activeTeacher, total: list.length, list: list.filter((s) => id && s.teacher === id) };
  }
  // Only a service's current teacher can clear its notices for management.
  // Reuse the access resolver, including fixed account links and ambiguous-name checks.
  async function serviceReaders(list) {
    const [members, rows] = await Promise.all([
      query('SELECT id,name FROM "user" WHERE coalesce(banned,0)=0'),
      query("SELECT id,data FROM catalogs WHERE kind='teacher'"),
    ]);
    const catalog = rows.map(r => ({ ...unpack(r), id: r.id }));
    const byName = Map.groupBy(members, u => u.name);
    const readers = new Map();
    for (const user of members) {
      const teacher = responsibleTeacher(linksByAccount, user, byName.get(user.name), catalog, true);
      if (teacher && catalog.some(t => t.id === teacher && t.active !== false)) readers.set(teacher, user.id);
    }
    return JSON.stringify(Object.fromEntries(list.map(s => [s.id, readers.get(s.teacher)])));
  }
  // A student's 学管 can prepare contacts without gaining access to their mailbox.
  async function queueScope(actor, student, service) {
    const access = await scope(actor, student);
    const assigned = access.list.find(s => s.id === service);
    if (assigned && (access.manager || access.activeTeacher)) return assigned;
    if (actor.role !== "user" || !actor.name?.trim()) return;
    const [users, managers, [row]] = await Promise.all([
      query('SELECT id FROM "user" WHERE coalesce(banned,0)=0 AND name=?', actor.name),
      query("SELECT id,data FROM catalogs WHERE kind='manager'"),
      query("SELECT data FROM students WHERE id=?", student),
    ]);
    const id = responsibleTeacher(new Map(), actor, users, managers.map(m => ({...unpack(m), id:m.id})));
    if (row && id && unpack(row).manager === id)
      return (await services([student])).find(s => s.id === service);
  }
  const directoryService=createDirectory(db,store,scope,env,{queueScope});
  const {scan}=directoryService;
  const roots=(env.PROFESSOR_DRIVE_ROOTS||"").split(",").map(s=>s.trim()).filter(Boolean);
  async function load(){
    const [people,approval]=await Promise.all([roster(),scan.configured?scan.baseline():null]);
    return {store,people,approved:!!approval,hourly:scan.hourly,configured:scan.configured,roots,
      inspect:professors.inspect,flags:professors.flags};
  }
  monitor.start({load,async retry(c){
    const people=await roster();
    if (c.retry === "mail" && people.some(p => p.student === c.student)) {
      const box = one("SELECT issue FROM boxes WHERE id=? AND student=? AND enabled=1", c.box, c.student);
      if (box && !mailAuthFailed(box.issue)) return sync.sync(c.box);
    }
    if(c.retry==="contact"&&people.some(p=>p.service===c.service&&p.student===c.student&&p.phase!=="paused"))
      return professors.scan(c);
    return false;
  }});
  // One aggregate preflight at deployment, even before switching collection on.
  if(!monitor.enabled&&env.RAILWAY_ENVIRONMENT_ID)void load().then(({people,approved,flags})=>{
    const students=new Set(people.map(p=>p.student)),services=new Set(people.map(p=>p.service));
    console.info("sync-monitor baseline",JSON.stringify({enabled:false,notify:false,services:people.length,
      mailboxes:all("SELECT student FROM boxes WHERE enabled=1").filter(b=>students.has(b.student)).length,
      workbooks:all("SELECT service FROM professor_targets WHERE enabled=1").filter(t=>services.has(t.service)).length,
      approvedRoots:approved?roots.length:0,hourly:scan.hourly,...flags}));
  }).catch(()=>console.warn("sync-monitor baseline unavailable"));
  async function handle(request, actor, body) {
    const url = new URL(request.url);
    const op = url.pathname.split("/")[3] || "summary";
    const get = request.method === "GET";
    if (!get && request.method !== "POST") fail("不支持的请求", 405);
    const input = get ? Object.fromEntries(url.searchParams) : await body();
    if(op==="monitor"){
      if(!managesAcademics(actor))fail();
      try{return json(get?monitor.report(actor.id,input.brief==="1"):await monitor.action(actor.id,input))}
      catch(e){if(e.publicStatus)throw e;fail("监控状态未知",503)}
    }
    if (op === "directory") return json(await directoryService.handle(actor,input,get));
    const student = String(input.student || "");
    if(op==="readiness"){
      if(actor.role !== "admin")fail();
      if(!get && input.action!=="scan")fail("操作无效",422);
      return json(await professors.matches.readiness(actor.id,!get));
    }
    if (op === "archive") {
      if (actor.role !== "admin") fail();
      if (get) return json(professors.matches.archive.status(await roster()));
      try {
        return json(await professors.matches.archive.control(actor.id, input));
      } catch (e) {
        fail(/^建档 /.test(e.message) ? e.message.slice(3) : "建档配置未能完成，请重试", 422);
      }
    }
    if(op==="drive"){
      if(actor.role !== "admin")fail();
      if(!get&&!["preview","confirm","auto-on","auto-off","auto-run","write-on","write-off","release"].includes(input.action))fail("操作无效",422);
      try{
        return json(await professors.matches(actor.id,get?{action:input.action==="status"?"status":"list"}:input));
      }catch(e){
        const msg=/^(Excel |Google |申请服务)/.test(e.message)&&e.message.length<=85?e.message:"Drive 检查失败，请稍后重试";
        fail(msg,422);
      }
    }
    const { manager, list, total, activeTeacher } = await scope(actor, student);
    const ids = list.map((s) => s.id);
    const valid = (s) => ids.includes(s);
    const visible = (m) => (m.service ? valid(m.service) : manager && list.some((s) => s.student === m.student));
    const audit = (action, data) =>
      run(
        "INSERT INTO audit(actor,at,action,detail) VALUES(?,?,?,?)",
        actor.id,
        Date.now(),
        action,
        JSON.stringify(data),
      );
    // Derive management reminders from real per-account views. Do not mark
    // a manager as having opened a message or mutate the original IMAP flags.
    const shared = manager && list.length && get && ["summary", "card", "list"].includes(op) &&
      (op !== "card" || !!one("SELECT 1 FROM boxes WHERE student=? LIMIT 1", student));
    const readers = shared ? "WITH owners AS MATERIALIZED (SELECT key AS service, value AS account FROM json_each(?)) " : "";
    const params = shared ? [await serviceReaders(list), actor.id] : [actor.id];
    const source = `FROM messages m JOIN boxes b ON b.id=m.box
      LEFT JOIN views v ON v.msg=m.id AND v.actor=?` + (shared ? `
      LEFT JOIN owners o ON o.service=m.service
      LEFT JOIN views teacher_view ON teacher_view.msg=m.id AND teacher_view.actor=o.account` : "");
    const unread = "m.notice=1 AND v.msg IS NULL AND NOT EXISTS (SELECT 1 FROM imap_seen WHERE msg=m.id)" +
      (shared ? " AND teacher_view.msg IS NULL" : "");
    const brief = readers + `SELECT m.id,b.student,b.address,m.service,m.dir,m.at,m.subject,m.sender,m.recipients,m.kind,m.reason,m.parent,m.notice,m.partial,
      (${unread}) AS unread ${source}`;
    if (get && op === "summary") {
      if (!ids.length)
        return json({ allowed: manager && !student, unread: 0, alerts: [], issues: [], problems: 0 });
      const alerts = all(
        brief +
          " WHERE " + unread +
          (student ? " AND b.student=?" : "") +
          " ORDER BY m.at DESC",
        ...params,
        ...(student ? [student] : []),
      ).filter(visible);
      const issues = all("SELECT student,preferred FROM boxes WHERE enabled=1 AND issue IS NOT NULL").filter((b) =>
        list.some((s) => s.student === b.student && (manager || s.id === b.preferred)),
      );
      return json({
        allowed: true,
        unread: alerts.length,
        problems: issues.length,
        alerts: alerts.slice(0, 100).map((m) => ({
          ...m,
          people: all("SELECT c.name,c.school FROM links l JOIN contacts c ON l.contact=c.id WHERE l.msg=?", m.id),
        })),
        issues: [...new Set(issues.map((b) => b.student))],
      });
    }
    if (get && op === "card" && student && !ids.length) return json({ allowed: false });
    if (!student || !ids.length) fail();
    const driveTarget = () => professors.matches.driveTarget(student, ids);
    if (get && op === "student-drive") {
      const target = driveTarget();
      if (!target) fail("该学生尚未关联 Google Drive", 404);
      const { file } = target;
      let folder = target.folder;
      if (!folder) {
        const [row] = await query("SELECT data FROM students WHERE id=?", student);
        folder = await professors.matches.studentFolder(file, row && unpack(row).name).catch(() => undefined);
        if (driveTarget()?.file !== file) fail("Drive 关联已变更，请刷新后重试", 409);
      }
      // TYAI only forwards same-origin HTTP redirects. Use browser navigation
      // to a fixed Google origin and a validated Drive ID, with a manual link.
      const location = folder ? "https://drive.google.com/drive/folders/" + folder : "https://drive.google.com/open?id=" + file;
      const page = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
        <meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${location}">
        <title>打开学生 Google Drive</title></head>
        <body>正在打开学生的 Google Drive… <a href="${location}" rel="noreferrer">点击继续</a></body></html>`;
      return new Response(page, { headers: { ...noStore, "Content-Type": "text/html; charset=utf-8" } });
    }
    // A paused box, or one attached to another teacher's service, is still a binding.
    const hasBinding = () => !!one("SELECT 1 FROM boxes WHERE student=? LIMIT 1", student);
    const bindingOptions = async () => {
      if (manager) return ids;
      if (actor.role !== "user" || !activeTeacher || hasBinding()) return [];
      const eligible = list.filter(s => s.phase === "progress" || s.phase === "applying");
      if (!eligible.length) return [];
      const admitted = await query(
        "SELECT service_id,data FROM applications WHERE service_id IN (" + eligible.map(() => "?").join(",") + ")",
        ...eligible.map(s => s.id),
      );
      const excluded = new Set(admitted.filter(row => {
        const a = unpack(row);
        return a.admitted && !a.voided;
      }).map(row => row.service_id));
      return eligible.filter(s => !excluded.has(s.id)).map(s => s.id);
    };
    const visibleBox = (b) => manager || valid(b.preferred) || (!b.preferred && total === 1);
    if (get && op === "card") {
      // Count only the records available in the student's mailbox. Do not poll message contents.
      const placeholders = ids.map(() => "?").join(",");
      const counts = one(
        readers + `SELECT COUNT(*) AS messages,
           COUNT(*) FILTER (WHERE m.kind='reply') AS replies,
           COUNT(*) FILTER (WHERE m.kind IN ('pending','review')) AS review,
           COUNT(*) FILTER (WHERE ${unread}) AS unread
         ${source}
         WHERE b.student=? AND (m.service IN (${placeholders})${manager ? " OR COALESCE(m.service,'')=''" : ""})`,
        ...params, student, ...ids,
      );
      const { professors, repliedProfessors } = one(
        `SELECT COUNT(*) AS professors, COUNT(*) FILTER (WHERE replied) AS repliedProfessors
         FROM (
           SELECT c.id, MAX(m.kind='reply') AS replied FROM contacts c
           JOIN links l ON l.contact=c.id JOIN messages m ON m.id=l.msg AND m.service=c.service
           WHERE c.student=? AND c.service IN (${placeholders}) AND m.kind IN ('sent','reply')
           GROUP BY c.id HAVING MAX(m.kind='sent')=1
         )`,
        student, ...ids,
      );
      const boxes = all("SELECT id,address,preferred,enabled,last,issue FROM boxes WHERE student=? ORDER BY id", student)
        .filter(visibleBox)
        .map((b) => ({ address: b.address, enabled: !!b.enabled, last: b.last, issue: !!b.issue, busy: sync.busy(b.id) }));
      return json({ allowed: true, manager, canBind: (await bindingOptions()).length > 0, hasDrive: !!driveTarget(), boxes, professors, repliedProfessors, ...counts });
    }
    if (get && op === "list") {
      const boxes = all(
        `SELECT id,address,preferred,since,enabled,last,issue,failedAt,sentFolder,
        (SELECT COUNT(*) FROM messages m WHERE m.box=b.id AND dir='out') AS sent FROM boxes b WHERE student=?`,
        student,
      )
        .filter(visibleBox)
        .map((b) => ({ ...b, busy: sync.busy(b.id) }));
      const rows = all(brief + " WHERE b.student=? ORDER BY m.at DESC,m.id DESC", ...params, student).filter(
        visible,
      );
      const contacts = all(
        `SELECT c.*,COUNT(DISTINCT CASE WHEN m.kind='sent' THEN m.id END) sent,
        MIN(CASE WHEN m.kind='sent' THEN m.at END) firstSent,MAX(CASE WHEN m.kind='sent' THEN m.at END) lastSent,
        COUNT(DISTINCT CASE WHEN m.kind='reply' THEN m.id END) replies,
        MAX(CASE WHEN m.kind='reply' THEN m.at END) lastReply,
        COUNT(DISTINCT CASE WHEN m.kind='bounce' THEN m.parent END) failures
        FROM contacts c LEFT JOIN links l ON c.id=l.contact LEFT JOIN messages m ON l.msg=m.id AND m.service=c.service
        WHERE c.student=? GROUP BY c.id ORDER BY lastSent DESC`,
        student,
      ).filter((c) => valid(c.service) && (c.sent || c.replies));
      const links = all(
        "SELECT l.* FROM links l JOIN contacts c ON c.id=l.contact WHERE c.student=?",
        student,
      ).filter((l) => contacts.some((c) => c.id === l.contact));
      const byMessage = new Map();
      for (const l of links) {
        if (!byMessage.has(l.msg)) byMessage.set(l.msg, []);
        byMessage.get(l.msg).push(l.contact);
      }
      return json({
        boxes,
        ids,
        manager,
        bindableIds: await bindingOptions(),
        contacts: contacts.map((c) => ({ ...c, ...professors.details(c) })),
        targets: actor.role === "admin" ? professors.settings(student, ids).map(target => {
          const latest = one("SELECT at,report FROM mail_readiness WHERE service=? AND student=? AND file=?",
            target.service, student, target.file);
          if (!latest) return target;
          const info = JSON.parse(latest.report);
          return { ...target, readonlyAt: info.editable === false ? latest.at : null, testRows: info.tests || 0 };
        }) : undefined,
        rows: rows.map((m) => ({ ...m, links: byMessage.get(m.id) || [] })),
      });
    }
    if (!get && op === "professors") {
      if (actor.role !== "admin" || !valid(input.service)) fail();
      try {
        professors.configure(student, input.service, input.action, String(input.url || "").trim());
      } catch (e) {
        fail(/^(Excel|申请服务)/.test(e.message) ? e.message : "请核对申请服务和表格链接", 422);
      }
      audit("professor-target", { student, service: input.service, action: input.action });
      return json({ ok: true });
    }
    if (!get && op === "bind") {
      if (!manager && (input.box != null || !(await bindingOptions()).includes(input.preferred)))
        fail("仅可为本人负责且尚未绑定邮箱的在办申请首次绑定，请刷新后核对或联系主管");
      const address = String(input.address || "")
          .trim()
          .toLowerCase(),
        token = String(input.token || "").trim();
      check(mailProvider(address), "请填写 @163.com 或 @126.com 邮箱地址");
      check(/^[!-~]{6,128}$/.test(token), "请填写邮箱客户端授权码");
      check(!input.preferred || valid(input.preferred), "请选择有效申请服务");
      const since = String(input.since || "");
      check(
        /^\d{4}-\d{2}-\d{2}$/.test(since) &&
          Date.parse(since) >= Date.parse("2000-01-01") &&
          Date.parse(since) <= Date.now() + 86400000,
        "请选择历史导入起始日",
      );
      const encrypted = store.seal("token:" + address, token);
      const id = tx(() => {
        // Recheck under BEGIN IMMEDIATE so two first-time submissions cannot both win.
        if (!manager && hasBinding()) fail("邮箱绑定已变更，请刷新后核对", 409);
        const old = one("SELECT id,student FROM boxes WHERE address=?", address);
        if (old && old.student !== student) fail("该邮箱已绑定其他学生", 409);
        if (old && input.box !== old.id) fail("请在现有绑定中更新授权", 409);
        if (input.box && old?.id !== input.box) fail();
        if (old)
          run(
            "UPDATE boxes SET token=?,enabled=1,preferred=?,issue=NULL WHERE id=?",
            encrypted,
            input.preferred || null,
            old.id,
          );
        const id =
          old?.id ||
          run(
            "INSERT INTO boxes(student,address,token,preferred,since,created) VALUES(?,?,?,?,?,?)",
            student,
            address,
            encrypted,
            input.preferred || null,
            since,
            Date.now(),
          ).lastInsertRowid;
        audit("bind", { student, id, service: input.preferred || null });
        return id;
      });
      sync.cancel(id);
      monitor.record("mail:"+id,{enabledAt:Date.now()});
      setTimeout(() => sync.sync(id), 80).unref();
      return json({ id });
    }
    if (!get && ["pause", "resume", "sync"].includes(op)) {
      if (!manager) fail();
      const id = Number(input.box);
      const b = one("SELECT id,enabled FROM boxes WHERE id=? AND student=?", id, student);
      if (!b) fail();
      if (op !== "sync") {
        run("UPDATE boxes SET enabled=? WHERE id=?", +(op === "resume"), id);
        audit(op, { student, id });
      }
      if(op==="resume")monitor.record("mail:"+id,{enabledAt:Date.now()});
      if (op === "pause") sync.cancel(id);
      else void sync.sync(id);
      return json({ ok: true });
    }
    const id = Number(input.id);
    const m = one(brief + " WHERE m.id=? AND b.student=?", ...params, id, student);
    if (!m || !visible(m)) fail();
    if ((get && op === "file") || (!get && op === "open")) {
      const raw = store.read("original:" + m.address, one("SELECT raw FROM messages WHERE id=?", id).raw);
      const data = await decode(raw);
      if (get) {
        if (m.partial) fail("仅保存信头，请到原邮箱查看原信", 409);
        const part = String(input.part);
        const attachment = data.attachments[Number(part)];
        if (part !== "raw" && !attachment) fail("附件不存在", 404);
        const name =
          part === "raw" ? "message.eml" : (attachment.filename || "attachment").replace(/[\x00-\x1f\\/]/g, "_");
        audit("download", { id, part });
        return new Response(part === "raw" ? raw : attachment.content, {
          headers: {
            ...noStore,
            "Content-Type": "application/octet-stream",
            "Content-Security-Policy": "sandbox",
            "Content-Disposition": "attachment; filename*=UTF-8''" + encodeURIComponent(name),
          },
        });
      }
      run("INSERT OR IGNORE INTO views VALUES(?,?,?)", id, actor.id, Date.now());
      return json({
        ...m,
        unread: 0,
        to: data.to,
        cc: data.cc,
        body: data.body,
        identity: data.identity,
        attachments: data.attachments.map((a) => ({ name: a.filename || "附件", size: a.size })),
      });
    }
    if (!get && op === "assign") {
      if (m.partial) fail("仅保存信头，请到原邮箱核实", 409);
      const service = input.service;
      check(valid(service), "请先确认申请服务");
      const kind = input.kind;
      check(
        (m.dir === "out" ? ["sent", "other", "office"] : ["reply", "other", "office", "auto", "bounce"]).includes(
          kind,
        ),
      );
      if (["bounce", "auto"].includes(m.kind) && kind !== m.kind) fail("自动回复和退信不计入有效回信", 422);
      if (m.kind === "office" && kind === "reply" && !manager) fail();
      if (m.kind === kind && ["auto", "bounce"].includes(kind) && m.service === service) return json({ ok: true });
      tx(() => {
        const old = all("SELECT contact FROM links WHERE msg=?", id).map((r) => r.contact);
        const links = new Set();
        if (kind === "sent") {
          check(
            Array.isArray(input.people) && input.people.length > 0 && input.people.length <= 50,
            "请勾选教授收件人",
          );
          for (const p of input.people) {
            check(JSON.parse(m.recipients).includes(p.address), "只能使用原信收件人");
            if (p.alias) {
              const c = one(
                "SELECT * FROM contacts WHERE id=? AND student=? AND service=?",
                p.alias,
                student,
                service,
              );
              check(
                c &&
                  one(
                    "SELECT 1 FROM links l JOIN messages m ON l.msg=m.id WHERE l.contact=? AND m.kind='sent'",
                    c.id,
                  ),
              );
              links.add(c.id);
            } else links.add(store.contact(student, service, p.address, p, true).id);
          }
        }
        if (kind === "reply") {
          const c = one(
            `SELECT c.id FROM contacts c JOIN links l ON l.contact=c.id JOIN messages m ON m.id=l.msg
            WHERE c.id=? AND c.student=? AND c.service=? AND m.kind='sent'`,
            Number(input.contact),
            student,
            service,
          );
          check(c, "请先选择有发件记录的教授");
          links.add(c.id);
        }
        if (m.dir === "out") {
          for (const cid of old)
            if (!links.has(cid)) {
              const others = one(
                "SELECT 1 FROM messages m JOIN links l ON l.msg=m.id WHERE l.contact=? AND m.kind='sent' AND m.id<>?",
                cid,
                id,
              );
              const affected = all(
                `SELECT m.id FROM messages m JOIN links l ON l.msg=m.id WHERE l.contact=? AND m.dir='in' AND (m.parent=? OR ?=0)`,
                cid,
                id,
                +!!others,
              );
              for (const a of affected) {
                run("DELETE FROM links WHERE msg=?", a.id);
                run(
                  "UPDATE messages SET kind=CASE WHEN kind='bounce' THEN kind ELSE 'review' END,reason='原发件已调整，请复核关联',manual=1 WHERE id=?",
                  a.id,
                );
              }
            }
        }
        run("DELETE FROM links WHERE msg=?", id);
        for (const cid of links) run("INSERT INTO links VALUES(?,?)", id, cid);
        run("UPDATE messages SET service=?,kind=?,manual=1,reason='教务已确认' WHERE id=?", service, kind, id);
        audit("assign", { id, before: [m.service, m.kind, old], after: [service, kind, [...links]] });
      });
      return json({ ok: true });
    }
    fail("邮件操作不存在", 404);
  }
  return {
    publicKey: professors.publicKey,
    planContacts(student, service) {
      return all(`SELECT c.* FROM contacts c WHERE c.student=? AND c.service=? AND EXISTS (
        SELECT 1 FROM links l JOIN messages m ON m.id=l.msg
        WHERE l.contact=c.id AND m.service=c.service AND m.kind IN ('sent','reply'))`, student, service)
        .map(c => {
          const info = professors.details(c).info;
          return { id:String(c.id), name:c.name || c.address, school:c.school || info?.school || "",
            faculty:c.faculty || info?.faculty || "", major:info?.major || "" };
        });
    },
    async handle(...args) {
      try {
        return await handle(...args);
      } catch (e) {
        if (e.publicStatus)
          return Response.json({ message: e.message }, { status: e.publicStatus, headers: noStore });
        throw e;
      }
    },
    close() {
      monitor.close();
      directoryService.close();
      professors.close();
      sync.close();
      store.close();
    },
  };
}
