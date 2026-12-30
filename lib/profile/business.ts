import { schoolMatches } from "./universities.mjs";
import { managesAcademics } from "./account-access.mjs";
import {
  catalogs,
  closureKinds,
  currentClosure,
  emptyApplication,
  emptyService,
  emptyStudent,
  entryKinds,
  phases,
  planStage,
  schoolStages,
  tokyoDay,
} from "./model";
import type {
  Account,
  Application,
  Catalog,
  ClosureKind,
  Entry,
  EntryKind,
  Kind,
  Service,
  Student,
} from "./model";
import {
  activeAdmission,
  day,
  fail,
  fields,
  id,
  Problem,
  reference,
  required,
  stamp,
  string,
  strings,
  syncStudentLanguage,
  updateExceptions,
  validateApplication,
  validateService,
  validateStudent,
} from "./validation";
import { all, bump, catalogItem, entryService, expect, meta, one, record, serviceEditContext, type Input } from "./store";
import { editTeaching, teachingHours } from "./teaching";
import { consumePendingInstitution, editInstitution } from "./institution-store";
import { orderChannel, type CrmOrder } from "./crm-orders";
import type { TailEvent } from "./tail-payment";
import { startPerformanceReview } from "./performance";
import { handlePerformance } from "./performance-store";
import { newSchoolRows, checkPlanAccess, schoolChange } from "./application-plans";
import { allowed, requirePlan, type PlanScope } from "./plan-access";
export interface Plan {
  sql: D1PreparedStatement[];
  result: { id: string; studentId?: string; serviceId?: string; tailEvent?: TailEvent; performancePending?: true };
}
const object = (v: unknown): Input =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Input) : {};
function application(
  input: Input,
  serviceId: string,
  list: Catalog[],
  old?: Application,
): Application {
  const a = {
    ...(old ? bump(old) : meta(id("A"))),
    ...fields(emptyApplication, input, old),
    serviceId,
    voided: old?.voided || false,
  } as Application;
  if (!a.admitted) {
    a.received = "";
    a.final = false;
  }
  if (!a.final || !a.needsOffer) a.offer = "";
  updateExceptions(a, input);
  validateApplication(a, list, old);
  return a;
}
function initializeCurrentTargets(s: Service) {
  if (!s.targets.length && (s.status === "未开始" || s.status === "当期申请"))
    s.targets = [...s.original];
}
function checkAssignment(actor: Account, field: "teacher" | "manager", value: string, previous = "") {
  if ((value || "") !== (previous || "") && !managesAcademics(actor))
    throw new Problem(403, "仅教务主管和管理员可分配或更改" + catalogs[field] + "负责人", field);
}
function studentChange(
  db: D1Database, actor: Account, input: Input, list: Catalog[], old: Student | null,
): Plan {
  if (old) expect(old, input.expectedVersion);
  const student = {
    ...(old ? bump(old) : meta(id("ST"))),
    ...fields(emptyStudent, input, old ?? undefined),
  } as Student;
  checkAssignment(actor, "manager", student.manager, old?.manager);
  updateExceptions(student, input);
  syncStudentLanguage(student, old ? input : undefined);
  validateStudent(student, list, old ?? undefined);
  return {
    sql: record(db, "students", old, student, actor, old ? "修改学生档案" : "建立学生档案", student.id),
    result: { id: student.id, studentId: student.id },
  };
}
export function transition(
  s: Service,
  action: string,
  input: Input,
  apps: Application[],
  actor: Account,
  planAccess = false,
): string {
  const at = stamp();
  switch (action) {
    case "pause":
      if (s.phase !== "progress" && !(planAccess && s.phase === "applying")) fail("phase", "只有在办服务可以暂停");
      s.pauses = [
        ...s.pauses,
        {
          from: s.phase,
          status: s.status,
          reason: string(input.reason),
          start: at,
          end: "",
        },
      ];
      s.phase = "paused";
      s.status = "暂停中";
      return "暂停服务";
    case "resume": {
      if (s.phase !== "paused") fail("phase", "只有暂停中的服务可以恢复");
      const target = string(input.phase) || (planAccess && s.pauses.at(-1)?.from) || "progress";
      if (target !== "progress" && target !== "applying")
        fail("phase", "请确认恢复阶段");
      const status = string(input.status);
      if (!["未开始", "当期申请", "延期"].includes(status))
        fail("status", "恢复时请选择学生状况");
      s.pauses = s.pauses.map((p, i) =>
        !p.end && i === s.pauses.length - 1 ? { ...p, end: at } : p,
      );
      s.phase = target;
      s.status = status;
      if (Object.hasOwn(input, "targets")) {
        s.targets = strings(input.targets).sort();
        updateExceptions(s, { targets: s.targets });
      }
      return "恢复服务";
    }
    case "apply":
      if (s.phase !== "progress") fail("phase", "请从进行中进入出愿");
      s.phase = "applying";
      return "进入出愿";
    case "return":
      if (s.phase !== "applying") fail("phase", "只有出愿中的服务可以退回");
      s.phase = "progress";
      return "退回进行中";
    case "close": {
      if (s.phase === "completed") fail("phase", "服务已经结案");
      const kind = string(input.kind) as ClosureKind,
        note = string(input.note);
      if (!Object.hasOwn(closureKinds, kind)) fail("kind", "请选择完成情况");
      if (kind === "admission" && !apps.some((a) => a.admitted && !a.voided))
        fail("kind", "学校结果结案需要至少一条正式合格申请");
      if (kind === "refund" && (!note || input.confirmed !== true))
        fail("note", "请确认已全部退清，并填写退款说明");
      if (kind === "abandoned" && input.confirmed !== true)
        fail("confirmed", "请确认学生或渠道明确终止且不退款");
      s.closures = [
        ...s.closures,
        {
          kind,
          note,
          targets: [...s.targets],
          phase: s.phase,
          status: s.status,
          at,
          undone: "",
          actor: actor.name,
        },
      ];
      s.phase = "completed";
      startPerformanceReview(s, at);
      return "结案 · " + closureKinds[kind];
    }
    case "reopen": {
      const c = currentClosure(s);
      if (s.phase !== "completed" || !c) fail("phase", "没有可撤回的结案");
      s.phase = c.phase || "progress";
      s.status = c.status || (s.phase === "paused" ? "暂停中" : "");
      if (!s.status) s.missing = [...new Set([...(s.missing || []), "status"])];
      s.closures = s.closures.map((v) => (v === c ? { ...c, undone: at } : v));
      if (s.performance?.status === "pending") delete s.performance;
      return "撤回误结案";
    }
    default:
      throw new Problem(404, "未知阶段操作");
  }
}
export async function business(
  db: D1Database,
  actor: Account,
  method: string,
  p: string[],
  input: Input,
  order?: CrmOrder,
  scope?: PlanScope,
  rollout = false,
): Promise<Plan> {
  const [section, key, child, arg] = p;
  let sql: D1PreparedStatement[] = [];
  const schoolRoute = section==="plans" || section==="applications" ||
    (section==="services" && key && (child==="plans" || child==="applications"));
  if (scope && schoolRoute) return schoolChange(db,actor,scope,method,p,input);
  if (!scope && (section==="plans" || child==="plans" || child==="withdraw" || input.plans ||
      (schoolRoute && ["submittedOn","professorId","planId","withdrawnOn"].some(k=>k in input))))
    throw new Problem(403,"当前账号未开放该出愿操作");
  if ((section === "services" || section === "students") && key && p.length === 3 && child === "institution" && method === "PATCH")
    return editInstitution(db, actor, section, key, input);
  if (section === "catalogs" && Object.hasOwn(catalogs, key)) {
    const creating = method === "POST" && p.length === 2;
    const changing = (method === "PATCH" || method === "DELETE") && p.length === 3;
    if (!creating && !changing) throw new Problem(404, "名册操作不存在");
    const old = child ? await catalogItem(db, key, child) : null;
    if (old) {
      if ((old.kind === "teacher" || old.kind === "manager") && !managesAcademics(actor))
        throw new Problem(403, "仅教务主管和管理员可修改" + catalogs[old.kind] + "名册");
      expect(old, input.expectedVersion);
      if (method === "DELETE") {
        const removed = { ...bump(old), active: false, deleted: true };
        return {
          sql: record(db, "catalogs", old, removed, actor, "删除" + catalogs[old.kind]),
          result: { id: old.id },
        };
      }
    }
    const c: Catalog = {
      ...(old ? bump(old) : meta(id("C"))),
      kind: key as Kind,
      name: string(input.name ?? old?.name),
      active:
        input.active === undefined
          ? (old?.active ?? true)
          : input.active === true,
      aliases: key === "school" ? strings(input.aliases ?? old?.aliases) : [],
    };
    required(c, ["name"]);
    if (key === "school" && (!old || c.name !== old.name || input.aliases !== undefined)) {
      const schools = await all<Catalog>(db, "catalogs", "WHERE kind='school'");
      const added = [c.name, ...c.aliases].filter(n => !old || !schoolMatches(old, n));
      if (schools.some(other => !other.deleted && other.id !== c.id && added.some(n => schoolMatches(other, n))))
        throw new Problem(409, "该学校或别名已在名册中，请搜索已有学校");
    }
    sql = record(db, "catalogs", old, c, actor, old ? "修改名册" : "新增名册");
    return { sql, result: { id: c.id } };
  }
  if (
    section === "students" &&
    !child &&
    (method === "POST" || method === "PATCH")
  ) {
    const [old, list] = await Promise.all([
      key ? one<Student>(db, "students", key) : null,
      all<Catalog>(db, "catalogs", "WHERE kind='manager'"),
    ]);
    return studentChange(db, actor, input, list, old);
  }
  if (
    (section === "services" && !key && method === "POST") ||
    (section === "students" && child === "services" && method === "POST")
  ) {
    const studentId = section === "students" ? key : string(input.studentId);
    const payload = object(input.service ?? input);
    const studentInput = object(input.student);
    checkAssignment(actor, "manager", string(studentInput.manager));
    checkAssignment(actor, "teacher", string(payload.teacher));
    const teaching = payload.serviceType === "teaching";
    const [existing, list] = await Promise.all([
      studentId ? one<Student>(db, "students", studentId) : null,
      all<Catalog>(db, "catalogs"),
    ]);
    let st: Student;
    if (existing) {
      st = existing;
    } else {
      st = {
        ...meta(id("ST")),
        ...fields(emptyStudent, studentInput),
      };
      syncStudentLanguage(st);
      if (teaching) st.missing = ["location", "orderMonth"].filter(k => !st[k as "location" | "orderMonth"]);
      validateStudent(st, list);
      sql.push(
        ...record(db, "students", null, st, actor, "建立学生档案", st.id),
      );
    }
    const s: Service = {
      ...meta(id("SV")),
      studentId: st.id,
      ...fields(emptyService, payload),
      phase: "progress",
      pauses: [],
      closures: [],
      rewards: {},
    };
    if (order?.channel_no || order?.acquisition_id) {
      const mapped = orderChannel(order, list);
      if (mapped && s.channel && s.channel !== mapped)
        throw new Problem(409, "签约机构与 CRM 渠道不一致，请核对渠道后再建档", "channel");
      if (mapped) s.channel = mapped;
      else if (s.channel) s.channelMode = "manual";
    }
    if (existing) sql.push(...consumePendingInstitution(db, actor, st, s, list));
    if (teaching) {
      if (input.plans || (Array.isArray(input.applications) && input.applications.length)) fail("serviceType","授课服务不能登记学校申请");
      if (input.phase && input.phase !== "progress") fail("phase", "新建授课服务从正在授课开始");
      s.serviceType = "teaching";
      s.teaching = teachingHours(payload);
      reference(list, "channel", s.channel, "channel");
      sql.push(...record(db, "services", null, s, actor, "建立授课服务", st.id, s.id));
      return { sql, result: { id: s.id, studentId: st.id, serviceId: s.id } };
    }
    s.targets.sort();
    initializeCurrentTargets(s);
    const raw = (Array.isArray(input.applications) ? input.applications : []).map(object);
    if (scope && input.phase!=="completed" && raw.some(a=>a.admitted===true || a.final===true))
      fail("admitted","请在递交后单独登记合格");
    const planned = (Array.isArray(input.plans) ? input.plans : []).map(object);
    const {apps,plans} = scope ? newSchoolRows(scope,s,raw,planned,list)
      : {apps:raw.map(row=>application(row,s.id,list)),plans:[]};
    validateService(s, list, apps);
    const phase = string(input.phase) || "progress";
    if (!Object.hasOwn(phases, phase)) fail("phase", "阶段无效");
    if (phase === "paused") transition(s, "pause", input, apps, actor);
    if (phase === "applying") transition(s, "apply", input, apps, actor);
    if (phase === "completed")
      transition(s, "close", object(input.closure), apps, actor);
    sql.push(
      ...record(
        db,
        "services",
        null,
        s,
        actor,
        "建立服务 · " + phases[s.phase],
        st.id,
        s.id,
      ),
    );
    if (plans.length && s.phase==="completed") fail("phase","结案时不能新增拟出愿或出愿中记录");
    for (const plan of plans)
      sql.push(...record(db,"application_plans",null,plan,actor,"建立服务 · 新增" + schoolStages[planStage(plan)],st.id,s.id));
    for (const a of apps)
      sql.push(
        ...record(
          db,
          "applications",
          null,
          a,
          actor,
          "登记已递交申请",
          st.id,
          s.id,
        ),
      );
    const tailEvent = apps.some(a => a.admitted && !a.voided) ? "admitted" : s.phase === "completed" ? "closed" : undefined;
    return { sql, result: { id: s.id, studentId: st.id, serviceId: s.id, ...(tailEvent && { tailEvent }),
      ...(s.performance?.status === "pending" && { performancePending: true as const }) } };
  }
  if ((section === "services" && key) || section === "applications") {
    const oldApp =
      section === "applications"
        ? await one<Application>(db, "applications", key)
        : undefined;
    const serviceId = oldApp?.serviceId || key;
    const { service: old, apps, catalogs: list } =
      await serviceEditContext(db, serviceId, !!oldApp || child === "applications");
    expect(old, oldApp ? input.serviceVersion : input.expectedVersion);
    const s = bump(old);
    let action = "";
    if (s.serviceType === "teaching") {
      if (section !== "services") fail("serviceType", "授课服务没有学校申请");
      action = editTeaching(s, p, method, input, actor);
      return { sql: record(db, "services", old, s, actor, action, s.studentId, s.id), result: { id: s.id, serviceId: s.id } };
    }
    if ((section === "services" && child === "applications") || oldApp) {
      if (rollout && (await all<import("./model").ApplicationPlan>(db,"application_plans","WHERE service_id=?",[s.id])).some(p=>p.state==="active"))
        throw new Problem(403,"该服务已有拟出愿或出愿中记录，请由试用教务核对后登记");
      if (oldApp) {
        if (oldApp.planId || oldApp.submittedOn || oldApp.withdrawnOn) throw new Problem(403,"该申请需从新版出愿入口更正");
        expect(oldApp, input.expectedVersion);
        if (oldApp.voided) fail("voided", "申请已作废");
      }
      const a =
        child === "void" && oldApp
          ? { ...bump(oldApp), voided: true }
          : application(input, s.id, list, oldApp);
      const next = [...apps.filter((v) => v.id !== a.id), a];
      activeAdmission(s, next);
      validateService(s, list, next, old);
      action = a.voided
        ? "作废学校申请"
        : oldApp
          ? "修改学校申请"
          : "登记已递交申请";
      sql.push(
        ...record(db, "services", old, s, actor, action, s.studentId, s.id),
        ...record(
          db,
          "applications",
          oldApp || null,
          a,
          actor,
          action,
          s.studentId,
          s.id,
        ),
      );
      const beforeAdmission = apps.some(app => app.admitted && !app.voided);
      const afterAdmission = next.some(app => app.admitted && !app.voided);
      const tailEvent = !beforeAdmission && afterAdmission ? "admitted"
        : beforeAdmission && !afterAdmission && s.phase === "completed" ? "closed" : undefined;
      return { sql, result: { id: a.id, serviceId: s.id, ...(tailEvent && { tailEvent }) } };
    }
    if (child === "actions") {
      if (scope && (arg === "apply" || arg === "return")) requirePlan(scope, s);
      action = transition(s, arg, input, apps, actor, !!scope && allowed(scope, s));
    } else if (child === "performance" && p.length === 3 && method === "PUT") {
      action = handlePerformance(s, list, input, actor);
      return { sql: record(db, "services", old, s, actor, action, s.studentId, s.id),
        result: { id: s.id, serviceId: s.id } };
    } else if (child === "rewards") {
      fail("performance", "请刷新页面，使用「绩效确认」统一办理教务和学管的奖励");
    } else if (!child && method === "PATCH") {
      Object.assign(s, fields(emptyService, input, old), {
        version: old.version + 1,
        updatedAt: stamp(),
      });
      checkAssignment(actor, "teacher", s.teacher, old.teacher);
      if (Object.hasOwn(input, "original")) s.original.sort();
      if (
        (old.phase === "paused" || old.phase === "completed") &&
        s.status !== old.status
      )
        fail("status", "请先恢复服务或撤回结案再修改学生状况");
      if (Object.hasOwn(input, "targets")) s.targets.sort();
      else if (!old.original.length && s.original.length) initializeCurrentTargets(s);
      updateExceptions(s, input);
      if (s.channel !== old.channel) s.channelMode = "manual";
      action = "修改服务资料";
      if (input.student !== undefined) {
        const student = await one<Student>(db, "students", s.studentId);
        sql.push(...studentChange(db, actor, object(input.student), list, student).sql);
      }
    } else throw new Problem(404, "此服务操作不存在");
    validateService(s, list, apps, old);
    if (rollout) await checkPlanAccess(db, scope, old, s);
    sql.push(...record(db, "services", old, s, actor, action, s.studentId, s.id));
    return { sql, result: { id: s.id, serviceId: s.id,
      ...(child === "actions" && arg === "close" && { tailEvent: "closed" as const,
        ...(s.performance?.status === "pending" && { performancePending: true as const }) }) } };
  }
  if (
    (section === "students" && child === "entries") ||
    section === "entries"
  ) {
    const old =
      section === "entries" ? await one<Entry>(db, "entries", key) : null;
    if (old) {
      expect(old, input.expectedVersion);
      if (old.voided) fail("voided", "记录已作废");
    }
    const sid = old?.studentId || key;
    let linked = old?.serviceId || string(input.serviceId);
    if (!old) linked = await entryService(db, sid, linked);
    else if (linked) {
      const svc = await one<Service>(db, "services", linked);
      if (svc.studentId !== sid || svc.serviceType === "teaching") fail("serviceId", "请选择该生的申请服务");
    }
    const e: Entry = old
      ? bump(old)
      : {
          ...meta(id("EN")),
          studentId: sid,
          kind: input.kind as EntryKind,
          body: "",
          date: tokyoDay(),
          precision: "date",
          rawDate: "",
          recorded: stamp(),
          voided: false,
          source: "",
        };
    if (linked) e.serviceId = linked;
    if (child === "void" && old) e.voided = true;
    else {
      e.body = string(input.body ?? e.body);
      if (!e.body) fail("body", "请填写记录正文");
      if (!Object.hasOwn(entryKinds, e.kind)) fail("kind", "请选择记录分类");
      if (!old || (Object.hasOwn(input, "date") && input.date !== old.date)) {
        e.date = string(input.date) || (!old ? tokyoDay() : "");
        if (!day(e.date) || e.date > tokyoDay())
          fail("date", "请选择今天或过去的有效日期");
        e.precision = "date";
      }
    }
    sql = record(
      db,
      "entries",
      old,
      e,
      actor,
      e.voided ? "作废记录" : old ? "修改记录" : "新增" + entryKinds[e.kind],
      sid,
      linked,
    );
    return { sql, result: { id: e.id, studentId: sid } };
  }
  throw new Problem(404, "接口不存在");
}
