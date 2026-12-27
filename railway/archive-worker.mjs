import { createHash } from "node:crypto";
import { archiveBook } from "./archive-book.mjs";
import {
  archiveDrive,
  ensure,
  findSlot,
  folder,
  inspectTree,
  marker,
  ownerScript,
  placeholder,
  waiting,
} from "./archive-drive.mjs";
import { nameKey, matchBooks, validId } from "./professor-match.mjs";
import { checkWorkbook, driveSession, listWorkbooks } from "./professor-drive.mjs";
import { digest } from "./professor-ai.mjs";

const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const safe = (e) =>
  /^建档 /.test(e.message) ? e.message.slice(3, 120) : "建档检查中断，请重试或检查 Drive 授权";
const numberOf = (f) =>
  Number(
    f.name
      .normalize("NFKC")
      .trim()
      .match(/^[⭐★☆\uFE0F\s]*(\d{1,7})(?!\d)/)?.[1] || 0,
  );
const display = (t) => t.slice(0, 4) + "年" + Number(t.slice(5)) + "月";
export function archiveIdentity(person) {
  const name = person.name.trim().replace(/^[⭐★☆\uFE0F\s]+/u, "");
  ensure(person.history === 1, "同名或多份申请服务，请人工核对");
  ensure(
    nameKey(name).length >= 2 && name.length <= 80 && !/[\\/\x00-\x1f]|^[=+@-]|^\d|[<>]/.test(name),
    "学生姓名需核对",
  );
  ensure(
    person.targets.length && person.targets.every((t) => /^20\d\d-(0[1-9]|1[012])$/.test(t)),
    "请补全申请批次",
  );
  const term = [...new Set(person.targets)].sort().map(display).join(" ");
  return { name, term };
}
export function checkDirectory(entries, name, reservation) {
  let max = 0;
  for (const e of entries) {
    if ((reservation?.parent && e.id === reservation.parent) || e.mimeType !== folder) continue;
    const n = numberOf(e);
    const other = nameKey(
      e.name
        .normalize("NFKC")
        .replace(/^[⭐★☆\uFE0F\s]*\d*[-_ .、]*/, "")
        .split("(")[0],
    );
    ensure(
      !name || (other !== nameKey(name) && !other.startsWith(nameKey(name) + "-")),
      "已有同名目录，请核对已有档案",
    );
    ensure(!reservation || n !== reservation.number, "档案编号已被占用，请核对");
    max = Math.max(max, n);
  }
  ensure(max > 0 && max < 9999999, "无法确认现有档案编号");
  return max;
}

export function archiveWorker({
  store,
  root,
  account,
  roster,
  query,
  adapters,
  available,
  writeDefault,
  bind,
}) {
  const { all, one, run, tx } = store;
  run(
    "CREATE TABLE IF NOT EXISTS archive_settings(root TEXT PRIMARY KEY, active INTEGER, first_seq INTEGER, issue TEXT, checked INTEGER)",
  );
  // Remember the exact empty workbook written on first activation. A network
  // interruption may leave either this version or the original owner marker.
  run(
    "CREATE TABLE IF NOT EXISTS archive_preflight(root TEXT PRIMARY KEY, parent TEXT, child TEXT, file TEXT, expected TEXT)",
  );
  run(`CREATE TABLE IF NOT EXISTS archive_tasks(service TEXT PRIMARY KEY, student TEXT NOT NULL, root TEXT NOT NULL,
    seq INTEGER, state TEXT, issue TEXT, at INTEGER, number INTEGER, parent TEXT UNIQUE, child TEXT UNIQUE,
    file TEXT UNIQUE, fingerprint TEXT, expected TEXT, UNIQUE(root,number))`);
  let busy = false,
    closed = false,
    timer,
    generation = 0;
  const settings = () => one("SELECT * FROM archive_settings WHERE root=?", root);
  const enabled = () => !!(available && validId(root) && settings()?.active);
  const target = (id) => one("SELECT * FROM professor_targets WHERE service=?", id);
  const task = (id) => one("SELECT * FROM archive_tasks WHERE service=?", id);
  const audit = (actor, action, data) =>
    run(
      "INSERT INTO audit(actor,at,action,detail) VALUES(?,?,?,?)",
      actor,
      Date.now(),
      action,
      JSON.stringify(data),
    );
  const auth = adapters.auth || driveSession;
  const check = adapters.inspect || checkWorkbook;
  const list = adapters.list || listWorkbooks;
  const scope = digest(["archive-v1", root]);
  const isMarker = (ids, bytes) => bytes.equals(Buffer.from(marker(ids.parent, ids.child)));
  function isBlank(ids, bytes) {
    if (isMarker(ids, bytes)) return true;
    const probe = one(
      "SELECT expected FROM archive_preflight WHERE root=? AND parent=? AND child=? AND file=?",
      root,
      ids.parent,
      ids.child,
      ids.file,
    );
    return !!probe && probe.expected === hash(bytes);
  }
  async function freeSlot(api, entries) {
    const slot = await findSlot(api, root, entries);
    const { ids, bytes } = slot;
    ensure(isBlank(ids, bytes), "待初始化文件内容不符");
    ensure(
      !one("SELECT 1 FROM archive_tasks WHERE parent=? OR file=?", ids.parent, ids.file) &&
        !one("SELECT 1 FROM professor_targets WHERE file=?", ids.file),
      "已有任务使用准备目录",
    );
    return slot;
  }
  async function activationCheck() {
    const headers = await auth(account, fetch, false);
    const api = adapters.archive || archiveDrive(headers);
    const entries = await api.children(root);
    const max = checkDirectory(entries, "", null);
    const { ids, book, bytes } = await freeSlot(api, entries);
    if (isMarker(ids, bytes)) {
      const empty = await archiveBook({});
      ensure(!(await adapters.directoryFiles()).some((f) => f.id === ids.file), "准备文件已有归属");
      ensure(
        !closed &&
          !enabled() &&
          writeDefault() &&
          !one("SELECT 1 FROM professor_targets WHERE file=?", ids.file),
        "请刷新建档状态",
      );
      run(
        "INSERT OR REPLACE INTO archive_preflight(root,parent,child,file,expected) VALUES(?,?,?,?,?)",
        root,
        ids.parent,
        ids.child,
        ids.file,
        hash(empty),
      );
      await api.write(book, empty);
    }
    const info = await check(ids.file, headers, fetch, await auth(account, fetch, true));
    const after = await freeSlot(api, await api.children(root));
    ensure(
      after.ids.file === ids.file &&
        !isMarker(after.ids, after.bytes) &&
        info.title === placeholder &&
        info.editable &&
        !info.blankTitle &&
        String(info.version) === String(after.book.version),
      "空白模板回读不一致，请复核",
    );
    return max;
  }
  async function personFor(t) {
    const row = (await roster()).find((p) => p.service === t.service && p.student === t.student);
    ensure(row, "申请已结束、已合格或不在办理范围内");
    return { row, ...archiveIdentity(row) };
  }
  const snapshot = ({ row, name, term }) => digest([row.service, row.student, name, term]);
  async function fields(t, person) {
    const [row] = await query(
      `SELECT st.data AS person, s.data AS application FROM services s
      JOIN students st ON s.student_id=st.id WHERE s.id=? AND s.student_id=?`,
      t.service,
      t.student,
    );
    ensure(row, "学生或服务不存在");
    const service = JSON.parse(row.application),
      student = JSON.parse(row.person);
    const names = new Map(
      (
        await query("SELECT id,data FROM catalogs WHERE kind IN ('channel','project','teacher','manager')")
      ).map((c) => [c.id, JSON.parse(c.data).name]),
    );
    return {
      name: person.name,
      term: person.term,
      number: String(t.number).padStart(3, "0"),
      major: service.major,
      month: student.orderMonth,
      location: student.location,
      manager: names.get(student.manager),
      teacher: names.get(service.teacher),
      channel: names.get(service.channel),
      project: (service.projects || [])
        .map((id) => names.get(id))
        .filter(Boolean)
        .join("、"),
    };
  }
  async function work(t, person, api, headers, live) {
    const { name, term, row } = person;
    const fingerprint = snapshot(person);
    const ready = () => {
      ensure(
        live() &&
          writeDefault() &&
          !target(t.service) &&
          !one("SELECT 1 FROM drive_excluded WHERE service=?", t.service),
        "已暂停、已有关联或已手动撤销",
      );
      ensure(
        !t.file ||
          (!one("SELECT 1 FROM professor_targets WHERE file=?", t.file) && t.fingerprint === fingerprint),
        "申请信息或工作簿归属已改变，请复核",
      );
    };
    const recheck = async () => {
      ready();
      ensure(snapshot(await personFor(t)) === fingerprint, "姓名或申请批次已变化，请复核");
      ready();
    };
    ready();
    const entries = await api.children(root);
    const max = checkDirectory(entries, name, t);
    if (!t.file) {
      const slot = entries.find((f) => f.name === waiting && f.mimeType === folder);
      ensure(slot, "等待所有者账号准备空白档案");
      ensure(
        !one("SELECT 1 FROM archive_tasks WHERE parent=?", slot.id),
        "等待所有者账号补充空白档案，上一份仍在处理中",
      );
    }
    const [files, directory] = await Promise.all([list(headers), adapters.directoryFiles()]);
    const existing = matchBooks(
      [row],
      files.filter((f) => f.id !== t.file),
      [],
      { linkOnly: true },
    )[0];
    ensure(existing && !existing.candidates.length, "已找到候选工作簿，等待原有匹配流程或人工确认");
    if (!t.file) {
      const { ids } = await freeSlot(api, entries);
      await recheck();
      tx(() => {
        const last = one("SELECT MAX(number) AS n FROM archive_tasks WHERE root=?", root).n || 0;
        const next = Math.max(max, last) + 1;
        ensure(
          !directory.some((d) => d.id === ids.file) &&
            !one("SELECT 1 FROM archive_tasks WHERE file=? OR parent=?", ids.file, ids.parent) &&
            !one("SELECT 1 FROM professor_targets WHERE file=?", ids.file),
          "待用文件已有归属",
        );
        ensure(
          run(
            `UPDATE archive_tasks SET number=?, parent=?, child=?, file=?, fingerprint=?
          WHERE service=? AND root=? AND file IS NULL`,
            next,
            ids.parent,
            ids.child,
            ids.file,
            fingerprint,
            t.service,
            root,
          ).changes === 1,
          "档案已由另一任务处理",
        );
      });
      t = task(t.service);
    }
    ready();
    ensure(
      !directory.some(
        (d) => d.id === t.file && d.student && (d.student !== t.student || d.service !== t.service),
      ),
      "工作簿已有其他归属",
    );
    const data = await fields(t, person);
    const labels = {
      parent: data.number + " " + name,
      child: name + "（" + term + "）",
      file: name + " 进学部工作进程表.xlsx",
    };
    const inspect = () => inspectTree(api, root, t, labels);
    const { first, second, book } = await inspect();
    const before = await api.read(book);
    // A lost network response must never cause a second write to a workbook
    // that has already been handed over, even if someone has edited it.
    if (isBlank(t, before)) {
      ensure(book.title === placeholder, "原表已被改名");
      const bytes = await archiveBook(data);
      await recheck();
      t.expected = hash(bytes);
      run("UPDATE archive_tasks SET expected=? WHERE service=?", t.expected, t.service);
      await api.write(book, bytes);
    } else ensure(t.expected && t.expected === hash(before), "原表内容已改变，停止自动处理");
    const updated = await api.meta(t.file);
    ensure(hash(await api.read(updated)) === t.expected, "工作簿回读不一致");
    await recheck();
    checkDirectory(await api.children(root), name, t);
    ready();
    await api.rename(second, labels.child);
    ready();
    await api.rename(first, labels.parent);
    ready();
    await api.rename(updated, labels.file);
    const final = await inspect();
    ensure(
      final.first.title === labels.parent &&
        final.second.title === labels.child &&
        final.book.title === labels.file,
      "建档名称复核未通过",
    );
    checkDirectory(await api.children(root), name, t);
    const info = await check(t.file, headers, fetch, await auth(account, fetch, true));
    ensure(
      info.title === labels.file &&
        info.editable &&
        !info.blankTitle &&
        String(info.version) === String(final.book.version) &&
        hash(await api.read(final.book)) === t.expected,
      "工作簿终检未通过",
    );
    ensure(
      !(await adapters.directoryFiles()).some(
        (d) => d.id === t.file && d.student && (d.student !== t.student || d.service !== t.service),
      ),
      "工作簿已有其他归属",
    );
    await recheck();
    tx(() => {
      ready();
      bind(row, t.file);
      run("UPDATE archive_tasks SET state='done', issue=NULL, at=? WHERE service=?", Date.now(), t.service);
      audit("system", "archive-created", { service: t.service, number: t.number, file: t.file });
    });
  }
  async function tick() {
    if (closed || busy || !enabled()) return;
    const token = generation;
    const live = () => !closed && token === generation && enabled();
    busy = true;
    store.monitor?.pulse("archive","start");
    try {
      const cutoff = settings().first_seq;
      // Use the committed creation revision, shared by manual and CRM entry.
      // Re-read the window so out-of-order commits cannot drop a new service.
      const changes = await query(
        `SELECT seq,student_id,entity_id FROM revisions WHERE seq>? AND entity='services'
        AND version=1 AND before IS NULL AND action LIKE '建立服务 · %' ORDER BY seq`,
        cutoff,
      );
      if (!live()) return;
      const people = changes.length ? await roster() : [];
      if (!live()) return;
      const byId = new Map(people.map((r) => [r.service, r]));
      tx(() => {
        for (const c of changes) {
          if (!c.student_id || byId.get(c.entity_id)?.student !== c.student_id || target(c.entity_id))
            continue;
          run(
            `INSERT OR IGNORE INTO archive_tasks(service,student,root,seq,state,at)
            VALUES(?,?,?,?,'new',?)`,
            c.entity_id,
            c.student_id,
            root,
            c.seq,
            Date.now(),
          );
        }
      });
      const queue = all(
        `SELECT * FROM archive_tasks WHERE root=? AND state IN ('new','retry')
        ORDER BY CASE WHEN file IS NULL THEN 1 ELSE 0 END, at, seq LIMIT 8`,
        root,
      );
      let api, headers;
      for (const t of queue) {
        if (!live()) return;
        if (target(t.service)) {
          run("UPDATE archive_tasks SET state='linked', issue=NULL WHERE service=?", t.service);
          continue;
        }
        try {
          const person = await personFor(t);
          headers ??= await auth(account, fetch, false);
          api ??= adapters.archive || archiveDrive(headers);
          if (!live()) return;
          await work(t, person, api, headers, live);
          break;
        } catch (e) {
          if (!live()) return;
          const issue = safe(e);
          const retry = /等待所有者|请求失败|中断|请重试|请补全/.test(issue);
          run(
            "UPDATE archive_tasks SET state=?, issue=?, at=? WHERE service=?",
            retry ? "retry" : "review",
            issue,
            Date.now(),
            t.service,
          );
          if (/等待所有者|请求失败/.test(issue)) break;
        }
      }
      if (live()) run("UPDATE archive_settings SET checked=?, issue=NULL WHERE root=?", Date.now(), root);
      if(live())store.monitor?.pulse("archive","success");
    } catch (e) {
      if(live())store.monitor?.pulse("archive","failed",e);
      if (live())
        run("UPDATE archive_settings SET checked=?,issue=? WHERE root=?", Date.now(), safe(e), root);
    } finally {
      busy = false;
    }
  }
  function status(people) {
    if (!available) return { available: false };
    const config = settings();
    const map = new Map(people.map((p) => [p.service, p]));
    const tasks = all(
      "SELECT service,student,state,number,parent,issue,at FROM archive_tasks WHERE root=? ORDER BY at DESC",
      root,
    );
    const pending = tasks.filter(
      (t) =>
        !target(t.service) &&
        !["done", "linked"].includes(t.state) &&
        map.get(t.service)?.student === t.student,
    );
    return {
      available: true,
      scope,
      active: enabled(),
      busy,
      checked: config?.checked,
      issue: config?.issue,
      total: tasks.filter((t) => t.state === "done").length,
      pending: pending.length,
      rows: pending.slice(0, 30).map((t) => ({
        service: t.service,
        name: map.get(t.service).name,
        issue: t.issue || "正在等待建档",
      })),
      recent: tasks
        .filter((t) => t.state === "done" && map.get(t.service)?.student === t.student && target(t.service))
        .slice(0, 5)
        .map((t) => ({ number: t.number, parent: t.parent, name: map.get(t.service).name })),
    };
  }
  async function control(actor, input) {
    ensure(available && validId(root) && input.scope === scope && !closed, "请刷新配置");
    if (input.action === "script") return { script: ownerScript(root) };
    if (input.action === "check") {
      const api = adapters.archive || archiveDrive(await auth(account, fetch, false));
      const entries = await api.children(root);
      await freeSlot(api, entries);
      return { ready: true, max: checkDirectory(entries, "", null) };
    }
    if (input.action === "retry") {
      ensure(enabled() && !busy, "未开启或正在建档");
      ensure(
        run(
          "UPDATE archive_tasks SET state='new',issue=NULL,at=? WHERE service=? AND root=? AND state IN ('retry','review')",
          Date.now(),
          input.service,
          root,
        ).changes === 1,
        "请刷新任务状态后重试",
      );
      audit(actor, "archive-retry", { service: input.service });
      void tick();
      return { ok: true };
    }
    ensure(["on", "off"].includes(input.action) && input.confirm === true, "请先确认建档范围");
    const on = input.action === "on";
    let max;
    if (on && !settings()) {
      ensure(!busy && writeDefault(), "请先开启默认自动写入，或等待当前检查完成");
      busy = true;
      try {
        max = await activationCheck();
      } finally {
        busy = false;
      }
    }
    const head = on ? (await query("SELECT COALESCE(MAX(seq),0) AS seq FROM revisions"))[0].seq : 0;
    ensure(
      !closed && enabled() !== on && (!on || (writeDefault() && Number.isSafeInteger(head))),
      "请确认默认自动写入已打开并刷新状态",
    );
    generation++;
    tx(() => {
      if (on) run("INSERT OR REPLACE INTO archive_settings(root,active,first_seq) VALUES(?,1,?)", root, head);
      else run("UPDATE archive_settings SET active=0 WHERE root=?", root);
      audit(actor, on ? "archive-on" : "archive-off", { scope, head, max });
    });
    if (on) void tick();
    return { ok: true, max };
  }
  if (available && !adapters.manual) {
    timer = setInterval(tick, 60000);
    timer.unref();
    void tick();
  }
  return {
    status,
    control,
    tick,
    close() {
      closed = true;
      clearInterval(timer);
    },
  };
}
