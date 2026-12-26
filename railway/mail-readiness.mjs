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

// Every key here is local to one application. Neither identity strings nor
// workbook text are included in the returned report or stored in the cache.
export async function summarizeBook(bytes, allowBlankTitle = false) {
  const { rows, merges, blankTitle } = await openTable(bytes, false, allowBlankTitle);
  const people = new Map(),
    schools = new Set(),
    tagged = new Set(),
    flags = new Map();
  let tests = 0,
    excluded = 0,
    entered = 0,
    protectedCells = 0,
    manualCells = 0,
    invalid = 0;
  const flag = (label, n) => {
    if (!flags.has(label)) flags.set(label, new Set());
    flags.get(label).add(n);
  };
  const mergeBands = [];
  for (const ref of merges) {
    const x = /^([A-G])(\d+):([A-Z]+)(\d+)$/.exec(ref);
    if (x && +x[4] >= 3) {
      mergeBands.push([+x[2], +x[4]]);
      flag("合并单元格", Math.max(3, +x[2]));
    }
  }
  for (const { n, cells, hidden } of rows.values()) {
    if (n < 3 || !columns.some((c) => compact(cells[c]?.value) || cells[c]?.formula)) continue;
    const val = (c) => compact(cells[c]?.value);
    if (testFlag.test(String(cells.G?.value || "").trim())) {
      tests++;
      continue;
    }
    entered++;
    const school = val("B"),
      name = val("D"),
      reply = val("F");
    if (reply || cells.F?.formula) {
      protectedCells++;
      if (
        !String(cells.F?.value ?? "")
          .trim()
          .startsWith("【回信 ")
      )
        manualCells++;
    }
    const formula = columns.some((c) => cells[c]?.formula || cells[c]?.t === "e");
    const merged = mergeBands.some(([lo, hi]) => lo <= n && n <= hi);
    if (hidden) flag("隐藏行", n);
    if (formula) flag("公式或错误值", n);
    if (hidden || formula || merged) {
      invalid++;
      continue;
    }
    if (noContact.test(val("G")) || noContact.test(reply)) {
      excluded++;
      continue;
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
    if (!val("C") || placeholder.test(val("C"))) flag("缺所属学院", n);
    const key = JSON.stringify([school, name]);
    let item = people.get(key);
    if (item) {
      flag("同校同名", item.first);
      flag("同校同名", n);
    } else {
      item = { first: n, reply: false };
      people.set(key, item);
    }
    schools.add(school);
    if (!reply || placeholder.test(reply) || noReply.test(reply) || !/\p{L}/u.test(reply)) continue;
    item.reply = true;
    for (const match of String(cells.F.value).matchAll(machineMark)) tagged.add(match[1]);
  }
  return {
    blankTitle,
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
    flags: [...flags].map(([label, ns]) => ({
      label,
      count: ns.size,
      rows: [...ns].sort((a, b) => a - b).slice(0, 500),
    })),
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
          (coalesce(t.issue,'')<>'' OR EXISTS(
            SELECT 1 FROM contacts c JOIN professor_profiles pr ON pr.contact=c.id
            LEFT JOIN professor_email_exports e ON e.contact=c.id
            WHERE c.student=t.student AND c.service=t.service AND coalesce(pr.issue,e.issue,'')<>''
          )) AS issue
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
        enabled: !!target?.enabled,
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
