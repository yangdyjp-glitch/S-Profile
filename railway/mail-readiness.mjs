import { openTable } from "./professor-sheet.mjs";
import { compact } from "./professor-ai.mjs";
import { readBoundBook } from "./professor-drive.mjs";

const columns = [..."BCDEFG"];
const testFlag = /(?:^|\s|\[|【)TEST(?:$|\s|\]|】)|^(?:测试|模拟)(?:数据|邮件|行)?$/iu;
const placeholder = /^(?:[-—–/\.…？?×]+|待定|未定|无|なし|空|n\/?a|null|未填写|教授姓名|学校)$/i;
const noContact =
  /^(?:未发(?:送|出)?|尚未发送|未联系|待联系|待发送|未套磁|不联系|取消联系|暂不联系|计划联系)[。！!，,：:]*$/u;
const noReply =
  /^(?:暂无|尚无|还没|尚未|没有|未|无|等待|等候|待)(?:收到)?(?:教授|老师)?(?:回信|回复|回覆|回音|答复|返事|返信|回应|联系)|^(?:退信|退回|未送达|发送失败|自动回[复信]|邮箱错误|地址错误|邮件退回|送信失敗|返信なし|返事なし|未返信|自動返信|autoreply|automaticreply|delivery(?:status|failure)|undeliver|noreply|noresponse|pending|outofoffice|待定|已发送|已发信|暂[无未]|未回$|没回$|0$|否$)/iu;
const machineMark = /【回信 \d{4}-\d\d-\d\d \d\d:\d\d:\d\d #(\d+)】/gu;

// A shared name cell is not evidence of two contacts. Only credit one
// participant if there is a single unquoted standalone name in the closing.
function signedParticipant(names, text) {
  const parts = compact(names).split("/");
  if (
    parts.length !== 2 ||
    new Set(parts).size !== 2 ||
    !parts.every((v) => /^[\p{Script=Han}々]{2,12}$/u.test(v))
  )
    return "";
  const lines = String(text || "").split(/\r?\n/);
  const end = lines.findIndex((l) =>
    /^\s*(?:>|-{2,}\s*(?:Original Message|Forwarded)|On .+ wrote:|From:|发件人[：:])/i.test(l),
  );
  const tail = (end < 0 ? lines : lines.slice(0, end)).filter((l) => l.trim()).slice(-10);
  const signers = parts.filter((name) =>
    tail.some((line) => compact(line).replace(/\([a-z .'-]{3,60}\)$/u, "") === name),
  );
  return signers.length === 1 ? signers[0] : "";
}

const describe = (map) =>
  [...map].map(([label, ns]) => ({
    label,
    count: ns.size,
    rows: [...ns].sort((a, b) => a - b).slice(0, 500),
  }));

// Every key here is local to one application. Neither identity strings nor
// workbook text are included in the returned report or stored in the cache.
export async function summarizeBook(bytes, allowBlankTitle = false) {
  const { rows, merges, blankTitle } = await openTable(bytes, false, allowBlankTitle);
  const people = new Map(),
    schools = new Set(),
    tagged = new Set(),
    flags = new Map(),
    handled = new Map();
  const emailColumns = Object.entries(rows.get(2).cells)
    .filter(([, cell]) => compact(cell.value) === "教授邮箱")
    .map(([col]) => col);
  let tests = 0,
    excluded = 0,
    entered = 0,
    protectedCells = 0,
    manualCells = 0,
    invalid = 0,
    reserved = 0,
    hiddenRows = 0,
    duplicates = 0,
    signed = 0;
  const flag = (label, n, map = flags) => {
    if (!map.has(label)) map.set(label, new Set());
    map.get(label).add(n);
  };
  const note = (label, n) => flag(label, n, handled);
  const mergeBands = [];
  for (const ref of merges) {
    const x = /^([A-G])(\d+):([A-Z]+)(\d+)$/.exec(ref);
    if (x && +x[4] >= 3) {
      mergeBands.push([+x[2], +x[4]]);
      flag("合并单元格", Math.max(3, +x[2]));
    }
  }
  const inspected = [...columns, ...emailColumns];
  for (const { n, cells, hidden } of rows.values()) {
    if (n < 3 || !inspected.some((c) => compact(cells[c]?.value) || cells[c]?.formula)) continue;
    const val = (c) => compact(cells[c]?.value);
    if (testFlag.test(String(cells.G?.value || "").trim())) {
      tests++;
      note("测试行不计入", n);
      continue;
    }
    if (hidden) {
      hiddenRows++;
      note("隐藏行不计入", n);
      continue;
    }
    const merged = mergeBands.some(([lo, hi]) => lo <= n && n <= hi);
    if (
      !merged &&
      val("B") &&
      !placeholder.test(val("B")) &&
      !cells.B.formula &&
      cells.B.t !== "e" &&
      !Object.keys(cells).some((c) => c !== "B" && (val(c) || cells[c].formula || cells[c].t === "e"))
    ) {
      reserved++;
      note("仅填学校，保留空位", n);
      continue;
    }
    entered++;
    const school = val("B"),
      reply = val("F");
    let name = val("D");
    if (reply || cells.F?.formula) {
      protectedCells++;
      if (
        !String(cells.F?.value ?? "")
          .trim()
          .startsWith("【回信 ")
      )
        manualCells++;
    }
    const formula = inspected.some((c) => cells[c]?.formula || cells[c]?.t === "e");
    if (formula) flag("公式或错误值", n);
    if (formula || merged) {
      invalid++;
      continue;
    }
    if (noContact.test(val("G")) || noContact.test(reply)) {
      excluded++;
      note("明确未联系", n);
      continue;
    }
    if (school && !placeholder.test(school) && name.includes("/") && reply && !noReply.test(reply)) {
      const signer = signedParticipant(name, cells.F.value);
      if (signer) {
        name = signer;
        signed++;
        note("多人同栏，按回信署名计一位", n);
      }
    }
    if (
      !school ||
      !name ||
      placeholder.test(school) ||
      placeholder.test(name) ||
      /[@:/／]|^https?|\d{4,}/i.test(name) ||
      /^https?:|@/i.test(school)
    ) {
      invalid++;
      flag("学校或姓名待核对", n);
      continue;
    }
    const faculty = placeholder.test(val("C")) ? "" : val("C");
    if (!faculty) note("所属学院可留空", n);
    const key = JSON.stringify([school, name]);
    let item = people.get(key);
    if (!item) {
      item = { rows: [], faculties: new Set(), addresses: new Set(), reply: false };
      people.set(key, item);
    }
    item.rows.push(n);
    if (faculty) item.faculties.add(faculty);
    for (const col of emailColumns) if (val(col)) item.addresses.add(val(col));
    schools.add(school);
    if (!reply || placeholder.test(reply) || noReply.test(reply) || !/\p{L}/u.test(reply)) continue;
    item.reply = true;
    for (const match of String(cells.F.value).matchAll(machineMark)) tagged.add(match[1]);
  }
  for (const item of people.values()) {
    if (item.rows.length < 2) continue;
    const conflict = item.faculties.size > 1 || item.addresses.size > 1;
    for (const n of item.rows) {
      if (conflict) flag("同校同名，学院或邮箱冲突", n);
      else note("同校同名已合并统计", n);
    }
    if (!conflict) duplicates += item.rows.length - 1;
  }
  if (blankTitle) note("首行留空，六列表头已验证", 1);
  return {
    blankTitle,
    hiddenRows,
    reserved,
    duplicates,
    signed,
    handled: describe(handled),
    entered,
    tests,
    excluded,
    invalid,
    schools: schools.size,
    contacts: people.size,
    replies: [...people.values()].filter((x) => x.reply).length,
    tagged: tagged.size,
    protectedCells,
    manualCells,
    flags: describe(flags),
  };
}

function failure(e) {
  if (
    /^Excel (结构与邮件模板不一致|缺少邮件发送情况工作表|有多个候选工作表|检查期间已变更，请重试)$/.test(
      e?.message,
    )
  )
    return e.message;
  if (/ 40[34]$/.test(e?.message)) return "请检查原表位置和共享权限";
  return "原表读取或校验失败，请重试";
}

export function readiness({ store, roster, account, authorize, adapters }) {
  const { all, one, run, tx } = store;
  run(
    "CREATE TABLE IF NOT EXISTS mail_readiness(service TEXT PRIMARY KEY,student TEXT NOT NULL,file TEXT NOT NULL,at INTEGER NOT NULL,report TEXT NOT NULL)",
  );
  const read = adapters.readBound || readBoundBook;
  let job,
    closed = false,
    progress,
    error = "";
  const current = async () => {
    const people = await roster();
    if (closed) return [];
    const targets = new Map(
      all(
        `SELECT t.service,t.student,t.file,t.enabled,p.blank,
          0 AS issue
          FROM professor_targets t LEFT JOIN professor_confirmations p
            ON p.service=t.service AND p.student=t.student AND p.file=t.file`,
      ).map((t) => [t.service, t]),
    );
    const accounts = new Map(
      all(
        "SELECT student,MAX(enabled) AS active, MAX(CASE WHEN enabled=1 AND issue IS NOT NULL AND issue<>'' THEN 1 ELSE 0 END) AS problem FROM boxes GROUP BY student",
      ).map((b) => [b.student, b]),
    );
    return people.map(({ name, student, service, phase, targets: terms }) => {
      const t = targets.get(service),
        target = t?.student === student ? t : null;
      const box = accounts.get(student);
      return {
        name,
        student,
        service,
        phase,
        terms,
        file: target?.file,
        blank: !!target?.blank,
        mail: !box ? "未绑定" : !box.active ? "已暂停" : box.problem ? "异常" : "已启用",
        enabled: false,
        direct:one("SELECT count(*) n, count(CASE WHEN j.state='done' AND j.professor IS NOT NULL THEN 1 END) synced,count(CASE WHEN j.state='review' OR (j.state='done' AND j.issue IS NOT NULL) THEN 1 END) review FROM direct_jobs j JOIN contacts c ON c.id=j.contact WHERE c.student=? AND c.service=?",student,service),
        issue: !!target?.issue,
      };
    });
  };
  const key = (r) => JSON.stringify([r.student, r.service, r.file, r.blank]);
  async function execute(actor) {
    const started = Date.now();
    const work = (await current()).filter((r) => r.file);
    if (closed) return;
    progress = { done: 0, total: work.length };
    const [meta, ro] = await Promise.all([authorize(account, fetch, false), authorize(account, fetch, true)]);
    const reports = new Map();
    for (let offset = 0; offset < work.length; offset += 3) {
      if (closed) return;
      await Promise.all(
        work.slice(offset, offset + 3).map(async (r) => {
          let editable;
          try {
            const book = await read(r.file, meta, ro);
            editable = book.editable;
            reports.set(key(r), { editable, ...(await summarizeBook(book.bytes, r.blank)) });
          } catch (e) {
            reports.set(key(r), { editable, error: failure(e) });
          }
          progress.done++;
        }),
      );
    }
    if (closed) return;
    const latest = await current();
    if (closed) return;
    tx(() => {
      run("DELETE FROM mail_readiness");
      let checked = 0,
        failed = 0;
      for (const row of latest) {
        const report = reports.get(key(row));
        if (!report) continue;
        run(
          "INSERT INTO mail_readiness(service,student,file,at,report) VALUES(?,?,?,?,?)",
          row.service,
          row.student,
          row.file,
          started,
          JSON.stringify(report),
        );
        checked++;
        if (report.error) failed++;
      }
      run(
        "INSERT INTO audit(actor,at,action,detail) VALUES(?,?,?,?)",
        actor,
        Date.now(),
        "mail-readiness",
        JSON.stringify({ checked, failed }),
      );
    });
  }
  return {
    async view(actor, start) {
      if (start && !job && account && !closed) {
        error = "";
        progress = undefined;
        job = execute(actor)
          .catch(() => {
            error = "检查未完成，请核对服务账号和网络后重试。下方保留上次结果。";
          })
          .finally(() => {
            job = undefined;
          });
      }
      if (job) return { running: true, progress };
      const rows = await current();
      return {
        running: false,
        error: account ? error : "Google Drive 尚未配置服务账号",
        rows: rows.map((r) => {
          const result =
            r.file &&
            one(
              "SELECT at,report FROM mail_readiness WHERE service=? AND student=? AND file=?",
              r.service,
              r.student,
              r.file,
            );
          return result ? { ...r, at: result.at, report: JSON.parse(result.report) } : r;
        }),
      };
    },
    close() {
      closed = true;
    },
  };
}
