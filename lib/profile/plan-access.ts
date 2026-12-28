import type {
  Account,
  Application,
  ApplicationPlan,
  Catalog,
  ProfessorSnapshot,
  Revision,
  Service,
  Workspace,
} from "./model";
import { all, one } from "./store";
import { Problem } from "./validation";
import { managesAcademics } from "./account-access.mjs";
import { responsibleTeacher } from "./teacher-links.mjs";

type Flags = {
  APP_PLAN_ENABLED?: string;
  APP_PLAN_USERS?: string;
  TEACHER_LINKS?: Map<string, string>;
  MAIL?: { planContacts(student: string, service: string): ProfessorSnapshot[] };
};
export type PlanScope = {
  manager: boolean;
  teacher: string;
  crm: boolean;
  contacts: (s: Service) => ProfessorSnapshot[];
};
export async function planScope(
  db: D1Database,
  env: Cloudflare.Env,
  actor: Account,
): Promise<PlanScope | undefined> {
  const settings = env as Flags;
  const ids = (settings.APP_PLAN_USERS || "").split(",").map((v) => v.trim());
  if (settings.APP_PLAN_ENABLED !== "1" || !actor.username || !ids.includes(actor.username)) return;
  const manager = managesAcademics(actor);
  const teacher = await teacherForAccount(db,env,actor);
  return {
    manager,
    teacher,
    crm: env.CRM_TAIL_SYNC === true,
    contacts: (s) => settings.MAIL?.planContacts(s.studentId, s.id) || [],
  };
}
export async function teacherForAccount(db: D1Database, env: Cloudflare.Env, actor: Account) {
  const [users, teachers] = await Promise.all([
    db.prepare('SELECT id FROM "user" WHERE coalesce(banned,0)=0 AND name=?')
      .bind(actor.name).all<{ id: string }>(),
    all<Catalog>(db, "catalogs", "WHERE kind='teacher'"),
  ]);
  return responsibleTeacher((env as Flags).TEACHER_LINKS ?? new Map(), actor, users.results, teachers);
}
export function allowed(scope: PlanScope, s: Service) {
  return s.serviceType !== "teaching" && (scope.manager || Boolean(scope.teacher && scope.teacher === s.teacher));
}
export function requirePlan(scope: PlanScope | undefined, s: Service): asserts scope is PlanScope {
  if (s.serviceType === "teaching") throw new Problem(422, "授课服务没有学校申请");
  if (!scope || !allowed(scope, s)) throw new Problem(403, "请由本服务负责教务、教务主管或管理员办理");
}
export async function allowService(db: D1Database, scope: PlanScope | undefined, id: string) {
  if (!scope) throw new Problem(403, "当前账号未启用拟出愿");
  const s = await one<Service>(db, "services", id);
  requirePlan(scope, s);
  return s;
}

// Plans are a scoped replacement on every delta. A reassignment removes the prior owner's rows immediately.
export async function planData(db: D1Database, scope: PlanScope | undefined, w: Workspace, partial = false) {
  if (!scope) {
    w.applications = w.applications.map(legacyApplication);
    return w;
  }
  const [services, plans] = await Promise.all([
    partial ? all<Service>(db, "services") : w.services,
    all<ApplicationPlan>(db, "application_plans"),
  ]);
  const ids = new Set(services.filter((s) => allowed(scope, s)).map((s) => s.id));
  w.planAccess = { manager: scope.manager, teacher: scope.teacher, services: [...ids] };
  w.plans = plans.filter((p) => ids.has(p.serviceId));
  // Include existing formal rows when a student changes hands without an application edit.
  const apps = partial ? await all<Application>(db, "applications") : w.applications;
  w.applications = apps.filter((a) => ids.has(a.serviceId));
  return w;
}
export async function planHistory(db: D1Database, scope: PlanScope | undefined, rows: Revision[]) {
  if (!scope)
    return rows
      .filter((r) => r.entity !== "application_plans")
      .map((r) => {
        if (r.entity !== "applications") return r;
        const sanitize = (v: string) => JSON.stringify(legacyApplication(JSON.parse(v)));
        return { ...r, before: r.before && sanitize(r.before), after: sanitize(r.after) };
      });
  if (scope.manager) return rows;
  const services = new Set((await all<Service>(db, "services")).filter((s) => allowed(scope, s)).map((s) => s.id));
  return rows.filter(
    (r) => !["application_plans", "applications"].includes(r.entity) || services.has(r.serviceId),
  );
}

// The old interface keeps the formal fact but has no access to pilot preparation notes or contacts.
export function legacyApplication(a: Application) {
  const result = { ...a };
  for (const k of [
    "professor",
    "professorId",
    "verifiedOffer",
    "remarks",
    "guide",
    "planId",
    "rejected",
    "withdrawalReason",
    "voidReason",
  ] as const)
    delete result[k];
  return result;
}
