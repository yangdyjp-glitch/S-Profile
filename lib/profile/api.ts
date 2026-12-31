import {
  accountAdmin,
  authentication,
  bootstrap,
  member,
  setupAvailable,
} from "./auth";
import { legacyApplication, allowService, planData, planHistory, planScope, teacherForAccount } from "./plan-access";
import type { Application, Workspace } from "./model";
import { business } from "./business";
import { channelStates, setChannelMode } from "./channel-sync";
import { managesAcademics } from "./account-access.mjs";
export { reconcileChannels } from "./channel-sync";
import { attachCrmOrder, crmOrderCategories, crmOrders, crmOrderPage, orderIdentity, hasActiveCrmAccount, syncOrder, type CrmServiceType } from "./crm-orders";
import {
  automatic,
  batches,
  original,
  prepare,
  resolve,
  review,
  sourceRow,
  upload,
} from "./imports";
import { exportData } from "./exports";
import { resolveLessonNames } from "./lesson-names";
import { minutesPerCourseUnit, type Account, type Catalog, type Service } from "./model";
import { activeServiceGuard, all, catalogItem, commit, history, isUniqueViolation, one, snapshot, workspaceUpdate, type Input } from "./store";
import { changeStudentVisibility, recycleBin, requireStudentDeletion } from "./student-recycle";
import { deletedTeachingServices, removeTeachingService, restoreTeachingService } from "./teaching-recycle";
import { changeApplicationVisibility, deletedApplicationServices } from "./application-recycle";
import { Problem } from "./validation";
import { crmTailStates, editManualTail } from "./tail-payment-store";
import { requirePerformanceSupervisor } from "./performance-store";

const encoder = new TextEncoder();
function json(data: unknown, status = 200) {
  const bytes = encoder.encode(JSON.stringify(data));
  return new Response(bytes, {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "private, no-store",
      Vary: "Cookie",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
function cursorValue(raw: string | null) {
  if (raw === null) return null;
  const cursor = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(cursor))
    throw new Problem(422, "资料同步位置无效，请刷新页面");
  return cursor;
}
export async function api(
  request: Request,
  env: Cloudflare.Env,
  isSetupOwner?: boolean,
  portal?: { member: Account; crmLocalId?: string; platformAdmin?: boolean },
) {
  try {
    const url = new URL(request.url),
      p = url.pathname
        .slice(5)
        .split("/")
        .filter(Boolean)
        .map(decodeURIComponent);
    const [section, key, child, arg] = p,
      method = request.method,
      db = env.DB;
    if (!db) throw new Problem(503, "数据库暂不可用");
    if (
      !["GET", "HEAD"].includes(method) &&
      request.headers.get("origin") !== url.origin
    )
      throw new Problem(403, "请求来源无效，请刷新后再试");
    const auth = authentication(env, url.origin);
    if (portal && (section === "auth" || section === "setup" || (section === "admin" && key === "users")))
      throw new Problem(403, "请在 TYAI 管理账号和密码");
    if (section === "auth") {
      const path = p.slice(1).join("/");
      if (
        method !== "POST" ||
        !["sign-in/username", "sign-out", "change-password"].includes(path)
      )
        throw new Problem(404, "认证接口不存在");
      let req = request;
      if (path === "change-password") {
        const body = (await request.json()) as Input;
        req = new Request(request, {
          body: JSON.stringify({ ...body, revokeOtherSessions: true }),
        });
      }
      const res = await auth.handler(req),
        h = new Headers(res.headers);
      h.set("Cache-Control", "private, no-store");
      h.set("Vary", "Cookie");
      if (path === "sign-in/username" && !res.ok)
        return json(
          {
            message:
              res.status === 429
                ? "尝试过于频繁，请稍后再试"
                : "用户名或密码不正确，或账号已停用",
          },
          res.status,
        );
      if (res.ok)
        return new Response(JSON.stringify({ ok: true }), {
          headers: h,
          status: 200,
        });
      return new Response(res.body, { status: res.status, headers: h });
    }
    const body = async (): Promise<Input> => {
      if (!request.headers.get("content-type")?.includes("application/json"))
        throw new Problem(422, "请使用 JSON 提交表单");
      try {
        const v = await request.json();
        if (v && typeof v === "object" && !Array.isArray(v)) return v as Input;
      } catch {
        /* invalid body */
      }
      throw new Problem(422, "提交内容无效");
    };
    if (section === "setup" && method === "POST")
      return json(
        await bootstrap(request, env, auth, key, await body(), isSetupOwner),
      );
    const actor = portal?.member || await member(auth, request.headers);
    const scope = actor && section!=="mail" ? await planScope(db,env,actor) : undefined;
    const attach = async (update: {data:Workspace; full:boolean}) => {
      await planData(db,scope,update.data,!update.full);
      return update;
    };
    const saved = async (result: Record<string,unknown>) => {
      if (result.workspace) await attach(result.workspace as {data:Workspace; full:boolean});
      return json(result);
    };
    if (section === "access" && method === "GET") {
      const since = actor ? cursorValue(url.searchParams.get("since")) : null;
      const [canImportCrmOrders, workspace, alias] = actor ? await Promise.all([
        hasActiveCrmAccount(db, portal?.crmLocalId).catch(() => false),
        since !== null || url.searchParams.get("workspace") === "1" ? workspaceUpdate(db, since) : undefined,
        portal ? db.prepare("SELECT name FROM module_names WHERE user_id=?").bind(actor.id).first<{name:string}>() : null,
      ]) : [false, undefined, null];
      return json({
        user: actor && alias?.name ? {...actor,moduleName:alias.name} : actor,
        canViewCrmOrders: managesAcademics(actor) && canImportCrmOrders,
        canManageAccounts: portal ? portal.platformAdmin === true : actor?.role === "admin",
        canImportCrmOrders,
        canSetup: !actor && (await setupAvailable(request, env, isSetupOwner)),
        ...(workspace && { workspace:await attach(workspace) }),
      });
    }
    if (!actor) throw new Problem(401, "请先使用内部账号登录");
    // Keep account names intact: older teacher scopes still resolve by name.
    if (section === "module-names") {
      if (portal?.platformAdmin!==true) throw new Problem(403,"仅 TYAI 平台管理员可管理显示名");
      if (method==="GET") return json((await db.prepare(`SELECT u.id,u.username,u.name,
        COALESCE(m.name,'') AS alias FROM "user" u LEFT JOIN module_names m ON m.user_id=u.id ORDER BY u.username`).all()).results);
      if (method!=="POST") throw new Problem(405,"请求方式无效");
      const input=await body();
      const {id,name,previous}=input;
      if (typeof id!=="string" || typeof name!=="string" || typeof previous!=="string" ||
          name.trim().length>50 || /[\u0000-\u001f\u007f]/.test(name) ||
          Object.keys(input).some(k=>!["id","name","previous"].includes(k))) throw new Problem(422,"请填写有效的显示名");
      const result=await db.prepare(`INSERT INTO module_names(user_id,name,changed_by,changed_at)
        SELECT id,?,?,? FROM "user" WHERE id=? AND COALESCE((SELECT name FROM module_names WHERE user_id=?),'')=?
        ON CONFLICT(user_id) DO UPDATE SET name=excluded.name,changed_by=excluded.changed_by,changed_at=excluded.changed_at
        WHERE module_names.name=?`).bind(name.trim(),actor.id,Date.now(),id,id,previous,previous).run();
      if (!result.meta.changes) throw new Problem(409,"成员信息已变化，请刷新后重试");
      return json({ok:true});
    }
    if (section === "mail") {
      const mail = (env as Cloudflare.Env & {
        MAIL?: { handle(req: Request, actor: Account, body: () => Promise<Input>): Promise<Response> }
      }).MAIL;
      if (!mail) throw new Problem(404, "当前环境未启用邮件同步");
      return await mail.handle(request, actor, body);
    }
    if (section === "recycle-bin" && p.length === 1 && method === "GET") {
      requireStudentDeletion(actor);
      const [students, applications, teaching] = await Promise.all([recycleBin(db, actor), deletedApplicationServices(db, actor), deletedTeachingServices(db, actor)]);
      return json([
        ...students.map(row => ({ ...row, kind: "student" })), ...applications.map(row => ({ ...row, kind: "application" })),
        ...teaching.map(row => ({ ...row, kind: "teaching" })),
      ].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt) || a.id.localeCompare(b.id)));
    }
    const deleteService = section === "services" && p.length === 3 && (child === "teaching" || child === "application") && method === "DELETE";
    const serviceBin = section === "deleted-teaching-services" || section === "deleted-application-services";
    if (deleteService || serviceBin) {
      requireStudentDeletion(actor);
      const teaching = child === "teaching" || section === "deleted-teaching-services";
      if (serviceBin && p.length === 1 && method === "GET") return json(teaching ? await deletedTeachingServices(db, actor) : await deletedApplicationServices(db, actor));
      const restore = serviceBin && p.length === 3 && child === "restore" && method === "POST";
      if (!deleteService && !restore) throw new Problem(404, "回收站操作不存在");
      const input = await body();
      return await saved(await commit(db, actor, request.headers.get("idempotency-key"), method + " " + url.pathname, input,
        () => {
          if (!teaching) return changeApplicationVisibility(db, actor, key, input, restore);
          return restore ? restoreTeachingService(db, actor, key, input) : removeTeachingService(db, actor, key, input);
        },
        cursorValue(request.headers.get("x-workspace-since"))));
    }
    const deleteStudent = section === "students" && p.length === 2 && method === "DELETE";
    const restoreStudent = section === "deleted-students" && p.length === 3 && child === "restore" && method === "POST";
    if (section === "deleted-students" || deleteStudent) {
      requireStudentDeletion(actor);
      if (section === "deleted-students" && p.length === 1 && method === "GET") return json(await recycleBin(db, actor));
      if (!deleteStudent && !restoreStudent) throw new Problem(404, "回收站操作不存在");
      const input = await body();
      return await saved(await commit(db, actor, request.headers.get("idempotency-key"), method + " " + url.pathname, input,
        () => changeStudentVisibility(db, actor, key, input, restoreStudent), cursorValue(request.headers.get("x-workspace-since"))));
    }
    if (section === "services" && p.length === 3 && child === "performance" && method === "PUT")
      requirePerformanceSupervisor(actor);
    if (section === "tail-payments" && p.length === 1 && method === "GET")
      return json({ states: await crmTailStates(db, env.CRM_TAIL_SYNC === true) });
    const requireCrmAccess = async (scope: "page" | "import") => {
      if (scope === "page" && !managesAcademics(actor))
        throw new Problem(403, "CRM 签约订单页面仅向管理员和教务主管开放", "crmOrdersPage");
      if (!await hasActiveCrmAccount(db, portal?.crmLocalId))
        throw new Problem(403, "签约订单需要同时拥有 S Profile 和 CRM 权限", "crmOrderNo");
    };
    if (section === "services" && p.length === 3 && child === "crm-hints" && method === "GET") {
      await requireCrmAccess("import");
      const service = await one<Service>(db, "services", key);
      if (!managesAcademics(actor)) {
        const teacher = scope?.teacher ?? await teacherForAccount(db, env, actor);
        if (!teacher || teacher !== service.teacher) return json([]);
      }
      // A shared order can cover different students. Never attribute its full quota to each.
      const rows = await db.prepare(`SELECT cardinality(service_ids) AS n,
        to_jsonb(o)->'service_hints' AS hints FROM crm.profile_sync_orders o
        WHERE ?=ANY(service_ids) ORDER BY signed_day DESC, order_no DESC`)
        .bind(key).all<{n:number;hints:string[] | null}>();
      return json([...new Set(rows.results.flatMap(({n,hints}) =>
        !hints?.length ? [] : n === 1 ? hints : ["同一订单关联多份服务，请主管核对备注适用范围"]))]);
    }
    let importType: CrmServiceType | undefined;
    if (section === "crm-orders") {
      if (p.length === 3 && method === "POST") {
        if (child === "application-service") importType = "application";
        if (child === "teaching-service") importType = "teaching";
      }
      const available = url.searchParams.get("available");
      const importList = method === "GET" && p.length === 1 && (available === "application" || available === "teaching");
      await requireCrmAccess(importList || importType ? "import" : "page");
      const syncActive=(env as {CRM_CHANNEL_SYNC?:boolean}).CRM_CHANNEL_SYNC===true;
      if (key && child==="channel-mode" && p.length===3 && method==="POST") {
        if (!syncActive) throw new Problem(409,"签约渠道自动同步尚未启用");
        const input=await body();
        return await saved(await commit(db,actor,request.headers.get("idempotency-key"),url.pathname,input,
          ()=>setChannelMode(db,actor,key,input),cursorValue(request.headers.get("x-workspace-since"))));
      }
      if (method === "GET" && p.length <= 2) {
        if (available !== null && available !== "teaching" && available !== "application")
          throw new Problem(422, "订单服务类型无效");
        if (!available && url.searchParams.has("page")) return json(await crmOrderPage(db,url.searchParams,key,
          syncActive ? await channelStates(db) : {}));
        return json(await crmOrders(db, key, available ?? undefined));
      }
    }
    if (section === "crm-orders" && key && child === "link" && method === "POST") {
      const input = await body();
      return await saved(await commit(db, actor, request.headers.get("idempotency-key"), url.pathname, input, async () => {
        const s = await one<Service>(db, "services", String(input.serviceId));
        const order = await syncOrder(db,key);
        if (input.serviceVersion !== undefined && input.serviceVersion !== s.version)
          throw new Problem(409,"服务已变更，请刷新后重新核对");
        if (input.expectedOrder && input.expectedOrder !== orderIdentity(order))
          throw new Problem(409,"订单已变更，请刷新后重新核对");
        const stmt = attachCrmOrder(db, order, s.id, actor.name, "link");
        return { sql: [activeServiceGuard(db, s.studentId, s.id), stmt], result: { id: s.id } };
      }, cursorValue(request.headers.get("x-workspace-since"))));
    }
    if (section === "workspace" && method === "GET") {
      const since = cursorValue(url.searchParams.get("since"));
      return json(since !== null || url.searchParams.has("sync")
        ? await attach(await workspaceUpdate(db, since)) : await planData(db,scope,await snapshot(db)));
    }
    if (section === "admin" && key === "users")
      return json(
        await accountAdmin(
          db,
          auth,
          actor,
          method,
          child,
          method === "GET" ? {} : await body(),
        ),
      );
    if (section === "history" && method === "GET")
      return json(
        await planHistory(db,scope,await history(
          db,
          key,
          child,
          Number(url.searchParams.get("before")) || Number.MAX_SAFE_INTEGER,
        )),
      );
    if (section === "exports" && method === "POST")
      return json(await exportData(db, env.BUCKET!, await body(),scope));
    if (section === "imports") {
      if (actor.role !== "admin") throw new Problem(403, "导入核对仅向管理员开放");
      if (!env.BUCKET) throw new Problem(503, "文件存储暂不可用");
      if (!key && method === "GET") return json(await batches(db));
      if (!key && method === "POST")
        return json(await upload(request, db, env.BUCKET, actor));
      if (child === "original" && method === "GET")
        return await original(db, env.BUCKET, key);
      if (child === "prepare" && method === "POST")
        return json(await prepare(db, env.BUCKET, key));
      if (child === "advance" && method === "POST")
        return json(await automatic(db, env.BUCKET, actor, key));
      if (child === "review" && method === "GET")
        return json(
          arg
            ? await sourceRow(db, env.BUCKET, key, arg)
            : await review(
                db,
                key,
                url.searchParams.get("state") || "pending",
                Math.max(0, Number(url.searchParams.get("offset")) || 0),
              ),
        );
      if (child === "resolve" && method === "POST") {
        const input = await body();
        return json(
          await commit(
            db,
            actor,
            request.headers.get("idempotency-key"),
            url.pathname,
            input,
            () => resolve(db, env.BUCKET!, actor, key, input),
            cursorValue(request.headers.get("x-workspace-since")),
          ),
        );
      }
      throw new Problem(404, "导入操作不存在");
    }
    if (method === "GET") {
      if (section==="services" && child==="plan-contacts") {
        const s=await allowService(db,scope,key);
        return json(scope!.contacts(s));
      }
      if (section==="plans") {
        if (!scope) throw new Problem(403,"未启用拟出愿");
        const row=await one<import("./model").ApplicationPlan>(db,"application_plans",key);
        await allowService(db,scope,row.serviceId);
        return json(row);
      }
      if (scope && section==="services" && child==="applications") await allowService(db,scope,key);
      if (scope && section==="applications") {
        if (!key) return json((await planData(db,scope,await snapshot(db))).applications);
        const a=await one<Application>(db,"applications",key);
        await allowService(db,scope,a.serviceId);
        return json(a);
      }
      if (section === "students" && child === "entries")
        return json(await all(db, "entries", "WHERE student_id=?", [key]));
      if (section === "services" && child === "applications")
        return json((await all<Application>(db, "applications", "WHERE service_id=?", [key])).map(a=>scope?a:legacyApplication(a)));
      if (section==="applications")
        return json(key?legacyApplication(await one<Application>(db,"applications",key)):(await all<Application>(db,"applications")).map(legacyApplication));
      if (section === "catalogs") {
        if (child) return json(await catalogItem(db, key, child));
        const items = await all<Catalog>(db, "catalogs", "WHERE kind=?", [key]);
        return json(items.filter((c) => !c.deleted));
      }
      if (section === "services") {
        const services = key ? [await one<Service>(db, "services", key)] : await all<Service>(db, "services");
        await resolveLessonNames(db, services);
        return json(key ? services[0] : services);
      }
      if (
        section === "students" ||
        section === "entries"
      )
        return json(key ? await one(db, section, key) : await all(db, section));
      throw new Problem(404, "接口不存在");
    }
    const input = await body();
    if (importType && (input.service as Input | undefined)?.serviceType !== importType)
      throw new Problem(422, "请选择" + crmOrderCategories[importType] + "服务", "serviceType");
    const creatingFromOrder = section === "services" && !key && method === "POST" && Boolean(input.crmOrderNo);
    if (creatingFromOrder) await requireCrmAccess("page");
    return await saved(
      await commit(
        db,
        actor,
        request.headers.get("idempotency-key"),
        method + " " + url.pathname,
        input,
        async () => {
          if (section === "services" && p.length === 3 && child === "tail-payment" && method === "PATCH")
            return editManualTail(db, actor, key, input, env.CRM_TAIL_SYNC === true);
          const order = importType || creatingFromOrder ? await syncOrder(db, importType ? key : input.crmOrderNo) : undefined;
          let payload = input;
          const service = (input.service ?? input) as Input;
          if (service.serviceType === "teaching" && order?.category === "授课" && order.teaching_units != null) {
            const units = order.teaching_units;
            if ((service.totalUnits !== undefined && service.totalUnits !== units) ||
                (service.totalMinutes !== undefined && service.totalMinutes !== units * minutesPerCourseUnit))
              throw new Problem(409, "CRM 签约课时已变化，请刷新订单后重新建档", "totalUnits");
            payload = input.service ? { ...input, service: { ...service, totalUnits: units } } : { ...input, totalUnits: units };
          }
          const plan = await business(db, actor, method, importType ? ["services"] : p, payload, order, scope,
            (env as {APP_PLAN_ENABLED?:string}).APP_PLAN_ENABLED==="1");
          if (order) plan.sql.push(attachCrmOrder(db, order, plan.result.id, actor.name, importType ?? "create"));
          return plan;
        },
        cursorValue(request.headers.get("x-workspace-since")),
      ),
    );
  } catch (e) {
    if (e instanceof Problem)
      return json(
        { message: e.message, field: e.field, latest: e.latest },
        e.status,
      );
    const message = String(e);
    if (message.includes("PROFILE_LINK:")) return json({ message: message.split("PROFILE_LINK:")[1].split("\n")[0].trim() }, 409);
    if (isUniqueViolation(e))
      return json({ message: "名称或用户名已存在" }, 409);
    if (/version_guard/.test(message))
      return json({ message: "资料已更新，请重新核对" }, 409);
    console.error(
      "S-Profile request failed",
      request.method,
      new URL(request.url).pathname,
      e instanceof Error ? e.name : "Error",
    );
    return json(
      { message: "操作暂未完成，请重试；如持续出现，请联系管理员。" },
      500,
    );
  }
}
