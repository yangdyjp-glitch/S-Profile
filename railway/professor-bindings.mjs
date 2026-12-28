import { driveAutomation, holdBook } from "./drive-auto.mjs";
import { readiness } from "./mail-readiness.mjs";
import { randomUUID } from "node:crypto";
import { checkWorkbook, driveSession, listWorkbooks, studentFolder } from "./professor-drive.mjs";
import { fileId, matchBooks, unnamedWorkbook, validId } from "./professor-match.mjs";

const requireMatch = (v, message) => {
  if (!v) throw new Error(message);
};
const publicBinding = (t) => ({
  service: t.service,
  student: t.student,
  file: t.file,
  enabled: t.enabled,
  issue: t.issue,
});
const snapshot = (row, c, info) =>
  JSON.stringify([row.student, row.service, row.name, row.targets, row.phase, row.mail, c, info]);

// The admin first inspects a candidate. A short-lived server-side ticket ties
// confirmation to that actor, student, service, Drive ID, version and warnings.
export function bindingManager(store, account, roster, adapters = {}, scan, env = {}) {
  const { all, one, run, tx } = store;
  const authorize = adapters.auth || driveSession;
  const list = adapters.list || listWorkbooks;
  const inspect = adapters.inspect || checkWorkbook;
  const tickets = new Map();
  const targets = () => all("SELECT * FROM professor_targets").map(publicBinding);
  const roots = (env.PROFESSOR_DRIVE_ROOTS || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  const auto = driveAutomation({
    store,
    roots,
    account,
    authorize,
    list,
    inspect,
    roster,
    targets,
    adapters,
  });
  async function review(actor, input) {
    const action = input.action;
    if (["auto-on", "auto-off", "auto-run", "write-on", "write-off", "release", "status"].includes(action))
      return auto.control(actor, input);
    requireMatch(["list", "preview", "confirm"].includes(action), "Excel 匹配操作无效");
    const now = Date.now();
    for (const [id, e] of tickets) if (e.until <= now) tickets.delete(id);
    let ticket;
    if (action === "confirm") {
      ticket = tickets.get(input.ticket);
      requireMatch(
        ticket &&
          ticket.actor === actor &&
          ticket.student === input.student &&
          ticket.service === input.service,
        "Excel 检查已过期，请重新检查",
      );
      tickets.delete(input.ticket);
    }
    const rows = await roster();
    const target = rows.find((r) => r.service === input.service && r.student === input.student);
    if (action !== "list") {
      requireMatch(target, "申请服务不可用或已结束");
      requireMatch(!one("SELECT 1 FROM professor_targets WHERE service=?", target.service), "申请服务已绑定");
    }
    const email =
      account &&
      (() => {
        try {
          return JSON.parse(account).client_email;
        } catch {
          return "";
        }
      })();
    if (!account) {
      if (action === "list")
        return { rows: matchBooks(rows, [], targets()), email: "", issue: "Google Drive 尚未配置服务账号" };
      throw new Error("Google Drive 尚未配置服务账号");
    }
    const headers = await authorize(account, fetch, false);
    const files = await list(headers);
    const directory = (await adapters.directoryFiles?.()) || [];
    if (action === "list") return { ...auto.present(rows, files, directory), email: email || "", issue: "" };
    const matched = matchBooks(rows, files, targets(), { linkOnly: true });
    const file = ticket?.file || fileId(input.url);
    requireMatch(file, "Excel 链接无效，请使用 Google 表格或 Drive 原文件链接");
    requireMatch(!one("SELECT 1 FROM archive_tasks WHERE file=? AND state NOT IN ('done','linked')", file),
      "Excel 新生建档尚未完成，请先复核");
    requireMatch(!one("SELECT 1 FROM professor_targets WHERE file=?", file), "Excel 已绑定其他申请服务");
    requireMatch(
      !directory.some(
        (d) => d.id === file && d.student && (d.student !== target.student || d.service !== target.service),
      ),
      "Excel 与教授库中的归属冲突",
    );
    const entry = files.find((f) => f.id === file);
    requireMatch(entry, "Google Drive 未找到此表，请单独共享工作簿给服务账号");
    const row = matched.find((r) => r.service === target.service && r.student === target.student);
    // A direct share can hide every parent. An explicitly pasted, nameless template
    // needs manual verification and must never be suggested to the entire roster.
    const candidate =
      row?.candidates.find((c) => c.file === file) ||
      (row &&
        unnamedWorkbook(entry) && {
          file,
          title: entry.name,
          path: [],
          dates: [],
          issues: ["无学生姓名或可见目录，请打开原表核对归属与批次"],
          readonly: !entry.editable,
          blocked: false,
        });
    requireMatch(candidate, "Excel 缺少匹配的学生姓名或目录，请核对原表");
    requireMatch(!candidate.blocked, "Excel 归属冲突，请核对学生和服务");
    const info = await inspect(file, headers, fetch, await authorize(account, fetch, true));
    requireMatch(info.title === candidate.title, "Excel 名称已改变，请重新检查");
    candidate.readonly ||= info.editable !== true;
    if (info.blankTitle) candidate.issues.push("首行标题为空，已核对邮件页及六列表头");
    const fingerprint = snapshot(row, candidate, info);
    if (action === "preview") {
      const key = randomUUID();
      if (tickets.size >= 200) tickets.delete(tickets.keys().next().value);
      tickets.set(key, {
        actor,
        student: row.student,
        service: row.service,
        file,
        fingerprint,
        until: Date.now() + 600000,
      });
      return {
        ticket: key,
        ...candidate,
        student: row.student,
        name: row.name,
        service: row.service,
        targets: row.targets,
        mail: row.mail,
      };
    }
    requireMatch(
      ticket.until > Date.now() && ticket.fingerprint === fingerprint,
      "Excel 或申请信息已改变，请重新检查",
    );
    requireMatch(
      input.confirm === true && (!candidate.issues.length || input.identity === row.name),
      "Excel 请核实姓名、文件和申请批次",
    );
    const latest = (await roster()).find((r) => r.student === row.student && r.service === row.service);
    requireMatch(
      latest &&
        latest.name === row.name &&
        JSON.stringify(latest.targets) === JSON.stringify(row.targets) &&
        latest.phase === row.phase &&
        latest.mail === row.mail,
      "申请服务已变更，请重新检查",
    );
    const driveOnly = typeof input.driveOnly === "boolean" ? input.driveOnly : !auto.writeDefault();
    tx(() => {
      requireMatch(
        !one("SELECT 1 FROM professor_targets WHERE service=? OR file=?", row.service, file),
        "Excel 或申请服务已绑定",
      );
      holdBook(store, actor, row, candidate, info.blankTitle, "manual", !driveOnly, driveOnly && auto.writeDefault());
    });
    if (!driveOnly && latest.mail) void scan();
    return { ok: true, driveOnly };
  }
  review.activate = async ({ student, service, file }, active) => {
    const hold = one("SELECT * FROM drive_holds WHERE service=?", service);
    if (!hold) return;
    requireMatch(hold.student === student && hold.file === file, "Excel 关联信息不一致");
    const current = (await roster()).find((p) => p.student === student && p.service === service);
    requireMatch(current?.mail, "Excel 请先授权在办申请的邮箱");
    const proof = one(
      "SELECT blank FROM professor_confirmations WHERE student=? AND service=? AND file=?",
      student,
      service,
      hold.file,
    );
    const info = await inspect(
      hold.file,
      await authorize(account, fetch, false),
      fetch,
      await authorize(account, fetch, true),
    );
    requireMatch(info.editable === true, "Excel 仅可查看，请先为该表单独授权编辑");
    if (!active()) return;
    tx(() => {
      requireMatch(
        proof && (!info.blankTitle || proof.blank) &&
          one("SELECT 1 FROM professor_confirmations WHERE student=? AND service=? AND file=? AND blank=?",
            student, service, file, proof.blank) &&
          run("DELETE FROM drive_holds WHERE student=? AND service=? AND file=? AND optout=0",
            student, service, file).changes === 1,
        "Excel 关联或表头已变化，请重新核对",
      );
      run("INSERT INTO audit(actor,at,action,detail) VALUES('system',?,'professor-activate',?)",
        Date.now(), JSON.stringify({ service, student, file }));
    });
  };
  const board = readiness({ store, roster, account, authorize, adapters });
  review.archive = auto.archive;
  // One Drive per student, independent of the application currently selected.
  review.driveTarget = (student, ids) => {
    const archive = all("SELECT service,parent,root FROM archive_tasks WHERE student=? AND state='done' ORDER BY at DESC", student)
      .find(t => ids.includes(t.service) && roots.includes(t.root) && validId(t.parent) && !roots.includes(t.parent));
    if (archive) return { folder: archive.parent };
    const target = all("SELECT service,file FROM professor_targets WHERE student=? AND test=0 ORDER BY enabled DESC,service", student)
      .find(t => ids.includes(t.service) && validId(t.file));
    if (target) return { file: target.file };
  };
  review.studentFolder = async (file, name) => {
    if (!account || !roots.length || !name) return;
    // Limit the whole lookup, including authentication. A direct file share may hide its parents.
    const signal = AbortSignal.timeout(5000);
    const http = (url, options) => fetch(url, { ...options, signal });
    const headers = await authorize(account, http, true);
    return studentFolder(file, name, roots, headers, http);
  };
  review.readiness = async (...args) => ({ ...await board.view(...args), writeDefault: auto.writeDefault() });
  review.close = () => {
    board.close();
    auto.close();
  };
  return review;
}
