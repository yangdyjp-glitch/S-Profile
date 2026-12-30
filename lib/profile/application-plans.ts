import { schoolMatches } from "./universities.mjs";
import {
  emptyApplication,
  planStage,
  schoolStages,
  preparation,
  similarSchool, schoolChoices,
  tokyoDay,
  validFormal,
  type Account,
  type Application,
  type ApplicationPlan,
  type Catalog,
  type Service,
} from "./model";
import { all, bump, expect, guard, meta, one, record, serviceEditContext, type Input } from "./store";
import {
  activeAdmission,
  day,
  fail,
  fields,
  id,
  Problem,
  required,
  string,
  submittedDate,
  updateExceptions,
  validateApplication,
  validatePreparation,
  validateService,
} from "./validation";
import { requirePlan, type PlanScope } from "./plan-access";
import { crmTailStates } from "./tail-payment-store";
import type { Plan } from "./business";

const conflict = (message: string): never => {
  throw new Problem(409, message + "，请刷新核对");
};
const loadPlans = (db: D1Database, service: string) =>
  all<ApplicationPlan>(db, "application_plans", "WHERE service_id=?", [service]);

function checkOwner(s: Service, input: Input) {
  if (
    (input.serviceId !== undefined && input.serviceId !== s.id) ||
    (input.studentId !== undefined && input.studentId !== s.studentId)
  )
    fail("serviceId", "请核对所属学生与服务");
}
function prepare(
  scope: PlanScope,
  s: Service,
  input: Input,
  list: Catalog[],
  prior?: ApplicationPlan | Application,
) {
  checkOwner(s, input);
  const row = fields(preparation, input, { ...preparation, ...prior });
  const same = row.professorId && row.professorId === prior?.professorId;
  const professor = !row.professorId
    ? undefined
    : same
      ? prior?.professor
      : scope.contacts(s).find((c) => c.id === row.professorId);
  if (row.professorId && !professor) fail("professorId", "只能选择本学生本服务的教授联系记录");
  if (professor && !same) {
    const matches = schoolChoices(list.filter(
      (c) =>
        c.kind === "school" &&
        c.active &&
        !c.deleted &&
        professor.school &&
        schoolMatches(c, professor.school),
    ));
    if (!row.school && matches.length === 1) row.school = matches[0].id;
    if (!("faculty" in input)) row.faculty = professor.faculty;
    if (!("majorField" in input)) row.majorField = professor.major;
    if (!("verifiedOffer" in input)) row.verifiedOffer = professor.verifiedOffer || "";
  }
  validatePreparation(row, list, prior);
  return { ...row, professor };
}
function distinct(list: Catalog[], row: Partial<Application>, plans: ApplicationPlan[], apps: Application[], skip = "") {
  if (plans.some((p) => p.id !== skip && p.state === "active" && similarSchool(p, row, list)))
    conflict("已有相似的拟出愿或出愿中记录，请更新原记录，或补齐不同项目、批次信息");
  if (apps.some((a) => a.id !== skip && validFormal(a) && similarSchool(a, row, list)))
    conflict("已有相似正式记录，请打开原申请或核对具体项目和批次");
}
export function formal(
  scope: PlanScope,
  s: Service,
  input: Input,
  list: Catalog[],
  prior?: Application | ApplicationPlan,
) {
  const old = prior && "voided" in prior ? prior : undefined;
  const extra = prepare(scope, s, input, list, prior);
  const a: Application = {
    ...(old ? bump(old) : meta(id("A"))),
    ...fields(emptyApplication, input, old),
    ...extra,
    serviceId: s.id,
    voided: false,
    rejected: "rejected" in input ? input.rejected === true : !input.admitted && old?.rejected === true,
    submittedOn: "submittedOn" in input ? string(input.submittedOn) : old?.submittedOn,
  };
  if (!old || ("submittedOn" in input && (a.submittedOn || old.submittedOn))) submittedDate(a.submittedOn || "");
  if (!old) required(a, ["school", "project"]);
  if (a.admitted && a.rejected) fail("rejected", "合格与不合格只能选择一项");
  if (!a.admitted) {
    if (input.final === true) fail("final", "仅合格申请可列为最终选择");
    a.received = "";
    a.final = false;
  }
  if (!a.final || !a.needsOffer) a.offer = "";
  updateExceptions(a, input);
  validateApplication(a, list, old);
  return a;
}
export function newSchoolRows(scope: PlanScope, s: Service, raw: Input[], planned: Input[], list: Catalog[]) {
  if (raw.length || planned.length) requirePlan(scope, s);
  const apps: Application[] = [],
    plans: ApplicationPlan[] = [];
  for (const input of raw) {
    const a = formal(scope, s, input, list);
    distinct(list, a, plans, apps);
    apps.push(a);
  }
  for (const input of planned) {
    const p = makePlan(scope, s, input, list);
    distinct(list, p, plans, apps);
    plans.push(p);
  }
  return { apps, plans };
}
function noResults(input: Input) {
  for (const k of [
    "admitted",
    "rejected",
    "received",
    "final",
    "needsOffer",
    "offer",
    "voided",
    "withdrawnOn",
    "withdrawalReason",
  ])
    if (k in input) fail(k, "请在完成出愿后单独登记结果");
}
function makePlan(
  scope: PlanScope,
  s: Service,
  input: Input,
  list: Catalog[],
  old?: ApplicationPlan,
): ApplicationPlan {
  noResults(input);
  if ("submittedOn" in input) fail("submittedOn", "请在确认已出愿时登记出愿完成时间");
  const stage = "stage" in input ? input.stage : old?.stage ?? "planned";
  if (stage !== "planned" && stage !== "processing")
    fail("stage", "请选择拟出愿或出愿中。手续完成后请确认已出愿");
  return {
    ...(old ? bump(old) : meta(id("PL"))),
    ...prepare(scope, s, input, list, old),
    serviceId: s.id,
    state: "active",
    stage,
  };
}

export async function schoolChange(
  db: D1Database,
  actor: Account,
  scope: PlanScope,
  method: string,
  path: string[],
  input: Input,
): Promise<Plan> {
  const [section, key, op] = path;
  const prior = section === "plans" ? await one<ApplicationPlan>(db, "application_plans", key) : undefined;
  const oldApp = section === "applications" ? await one<Application>(db, "applications", key) : undefined;
  const serviceId = prior?.serviceId || oldApp?.serviceId || key;
  const { service: old, apps, catalogs: list } = await serviceEditContext(db, serviceId, true);
  requirePlan(scope, old);
  checkOwner(old, input);
  const original = prior || oldApp;
  expect(old, original ? input.serviceVersion : input.expectedVersion);
  if (original) expect(original, input.expectedVersion);
  if (path.length !== (op ? 3 : 2) || method !== (op ? "POST" : "PATCH"))
    throw new Problem(404, "未知学校申请操作");
  if (oldApp?.voided) fail("voided", "该申请已作废");
  if (prior && prior.state !== (op === "restore" ? "cancelled" : "active")) conflict("原计划状态已变化");
  if (old.phase === "completed" && !oldApp) fail("phase", "请先撤回结案");
  const plans = await loadPlans(db, serviceId),
    s = bump(old);
  let application: Application | undefined,
    plan: ApplicationPlan | undefined,
    previous = prior;
  let action: string;
  const links: D1PreparedStatement[] = [];
  if ((section === "services" && op === "plans") || (prior && !op)) {
    plan = makePlan(scope, s, input, list, prior);
    distinct(list, plan, plans, apps, plan.id);
    const label = schoolStages[planStage(plan)];
    action = !prior ? "新增" + label : planStage(prior) === planStage(plan) ? "修改" + label : "转为" + label;
  } else if (prior && (op === "cancel" || op === "restore")) {
    if (op === "restore") distinct(list, prior, plans, apps, prior.id);
    plan = { ...bump(prior), state: op === "cancel" ? "cancelled" : "active" };
    action = (op === "cancel" ? "取消" : "恢复") + schoolStages[planStage(prior)];
  } else if (prior && op === "confirm") {
    noResults(input);
    if (s.status === "未开始" || s.phase === "paused") fail("status", "请先核实服务进度，恢复服务或调整学生状况");
    application = { ...formal(scope, s, input, list, prior), planId: prior.id };
    distinct(list, application, plans, apps, prior.id);
    plan = { ...bump(prior), state: "converted", applicationId: application.id };
    links.push(
      db
        .prepare("INSERT INTO application_plan_links(plan_id,application_id) VALUES(?,?)")
        .bind(prior.id, application.id),
    );
    action = "确认已出愿";
  } else if (oldApp && op === "void") {
    const reason = string(input.reason);
    if (!reason) fail("reason", "请填写误录作废原因");
    if (oldApp.withdrawnOn) fail("reason", "真实撤回仍保留递交历史，不能作废");
    if (
      actor.role !== "admin" &&
      (apps.some((a) => a.admitted && !a.voided) ||
        s.tailPayment ||
        s.performance ||
        s.closures.length ||
        Object.keys(s.rewards).length ||
        (await crmTailStates(db, scope.crm, s.id))[s.id])
    )
      throw new Problem(403, "已有合格、尾款、结案或绩效记录，请转管理员核对");
    application = { ...bump(oldApp), voided: true, voidReason: reason };
    if (oldApp.planId) {
      previous = plans.find(
        (p) => p.id === oldApp.planId && p.applicationId === oldApp.id && p.state === "converted",
      );
      if (!previous) throw new Problem(409, "原计划关联不一致，请管理员复核");
      distinct(list, previous, plans, apps, oldApp.id);
      plan = { ...bump(previous), state: "active", applicationId: undefined };
      links.push(
        guard(
          db,
          "EXISTS(SELECT 1 FROM application_plan_links WHERE plan_id=? AND application_id=?)",
          plan.id,
          oldApp.id,
        ),
        db.prepare("DELETE FROM application_plan_links WHERE application_id=?").bind(oldApp.id),
      );
    }
    action = "作废误录申请" + (plan ? "并恢复计划" : "");
  } else if (oldApp && op === "withdraw") {
    const date = string(input.withdrawnOn),
      reason = string(input.reason);
    if (oldApp.withdrawnOn || !day(date) || date > tokyoDay() || date < (oldApp.submittedOn || "") || !reason)
      fail("withdrawnOn", "请核对撤回日期和原因，已撤回的申请不能重复撤回");
    application = { ...bump(oldApp), withdrawnOn: date, withdrawalReason: reason };
    action = "登记真实撤回";
  } else if ((oldApp && !op) || (section === "services" && op === "applications")) {
    if (oldApp?.withdrawnOn) fail("withdrawnOn", "该申请已撤回，保留原递交历史");
    if (!oldApp && (s.status === "未开始" || s.phase === "paused")) fail("status", "请先核实服务进度");
    if (!oldApp) noResults(input);
    application = formal(scope, s, input, list, oldApp);
    if (
      !oldApp ||
      ["school", "project", "faculty", "program", "intake", "majorField"].some(
        (k) => k in input && input[k] !== oldApp[k as keyof Application],
      )
    )
      distinct(list, application, plans, apps, application.id);
    action = oldApp ? "修改已出愿" : "补录已出愿";
  } else throw new Problem(404, "未知学校操作");
  const sql = record(db, "services", old, s, actor, action, s.studentId, s.id);
  let tailEvent: "admitted" | "closed" | undefined;
  if (application) {
    const next = [...apps.filter((a) => a.id !== application!.id), application];
    activeAdmission(s, next);
    validateService(s, list, next, old);
    const had = apps.some((a) => validFormal(a) && a.admitted),
      has = next.some((a) => validFormal(a) && a.admitted);
    if (!had && has) tailEvent = "admitted";
    if (had && !has && s.phase === "completed") tailEvent = "closed";
    sql.push(...record(db, "applications", oldApp || null, application, actor, action, s.studentId, s.id));
  }
  if (plan) sql.push(...record(db, "application_plans", previous || null, plan, actor, action, s.studentId, s.id));
  sql.push(...links);
  return { sql, result: { id: application?.id || plan!.id, serviceId, ...(tailEvent && { tailEvent }) } };
}

export async function checkPlanAccess(db: D1Database, scope: PlanScope | undefined, old: Service, next: Service) {
  const closing = old.phase !== "completed" && next.phase === "completed";
  const delaying =
    next.status === "延期" && (old.status !== next.status || old.targets.join() !== next.targets.join());
  if ((closing || delaying) && (await loadPlans(db, old.id)).some((p) => p.state === "active"))
    requirePlan(scope, old);
}
