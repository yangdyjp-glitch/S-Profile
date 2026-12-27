import type {
  Account,
  Application, ApplicationPlan,
  Catalog,
  Entry,
  Revision,
  Row,
  Service,
  Student,
  Workspace,
} from "./model";
import { identity } from "./model";
import { resolveLessonNames, showLessonNames, teacherDirectory, type Teacher } from "./lesson-names";
import { cleanStoredEntry } from "./entry-text.mjs";
import type { WorkspaceUpdate } from "./sync";
import { Problem, stamp } from "./validation";
export type Table =
  "students" | "services" | "applications" | "entries" | "catalogs" | "application_plans";
export type Entity = Student | Service | Application | ApplicationPlan | Entry | Catalog;
export type Input = Record<string, unknown>;
type SqlRow = { id: string; data: string; version: number; updated_at: string };
function entityData(table: Table, data: string) {
  const value = JSON.parse(data);
  return table === "entries" ? cleanStoredEntry(value) : value;
}
function unpack<T>(r: SqlRow, table: Table): T {
  return {
    ...entityData(table, r.data),
    id: r.id,
    version: r.version,
    updatedAt: r.updated_at,
  };
}
// Keep the original records and relationships so restoring also restores the original payroll.
const hiddenStudents = "SELECT student_id FROM deleted_students";
const hiddenServices = "SELECT service_id FROM deleted_services";
export const removedTeachingAction = "授课服务移入回收站";
export const visibleServiceReference = `(service_id IS NULL OR (service_id NOT IN (${hiddenServices}) AND service_id NOT IN (
  SELECT removed.entity_id FROM revisions removed WHERE removed.entity='services' AND removed.action='${removedTeachingAction}'
  AND NOT EXISTS(SELECT 1 FROM services live WHERE live.id=removed.entity_id))))`;
export const visibleRevision = `${visibleServiceReference} AND (entity<>'entries' OR entity_id NOT IN (SELECT id FROM deleted_service_entries))`;
const activeConditions = {
  students: `id NOT IN (${hiddenStudents})`,
  services: `student_id NOT IN (${hiddenStudents}) AND id NOT IN (${hiddenServices})`,
  applications: `service_id NOT IN (${hiddenServices}) AND service_id NOT IN (SELECT s.id FROM deleted_students d JOIN services s ON s.student_id=d.student_id)`,
  entries: `student_id NOT IN (${hiddenStudents}) AND id NOT IN (SELECT id FROM deleted_service_entries)`,
};
export function activeWhere(table: Table, where = "") {
  if (table === "catalogs") return where;
  const condition = activeConditions[table === "application_plans" ? "applications" : table];
  return where ? where + " AND " + condition : "WHERE " + condition;
}
export async function all<T>(
  db: D1Database,
  table: Table,
  where = "",
  args: unknown[] = [],
): Promise<T[]> {
  const result = await db
    .prepare(`SELECT id,data,version,updated_at FROM ${table} ${activeWhere(table, where)}`)
    .bind(...args)
    .all<SqlRow>();
  return result.results.map((r) => unpack<T>(r, table));
}
export async function one<T extends Row>(
  db: D1Database,
  table: Table,
  id: string,
): Promise<T> {
  const r = await db
    .prepare(`SELECT * FROM ${table} ${activeWhere(table, "WHERE id=?")}`)
    .bind(id)
    .first<SqlRow>();
  if (!r) throw new Problem(404, "这条记录不存在");
  return unpack<T>(r, table);
}
export async function catalogItem(db: D1Database, kind: string, id: string) {
  const item = await one<Catalog>(db, "catalogs", id);
  if (item.kind !== kind || item.deleted)
    throw new Problem(404, "名册项不存在或已删除");
  return item;
}
const selectEntities = (table: Table, where = "") =>
  `SELECT '${table}' AS entity,id,data,version,updated_at FROM ${table} ${activeWhere(table, where)}`;
export async function serviceEditContext(db: D1Database, id: string, includeSchools: boolean) {
  const sql = [
    selectEntities("services", "WHERE id=?"),
    selectEntities("applications", "WHERE service_id=?"),
    selectEntities("catalogs", includeSchools ? "" : "WHERE kind<>'school'"),
  ].join(" UNION ALL ");
  const { results } = await db.prepare(sql).bind(id, id).all<SqlRow & { entity: Table }>();
  let service: Service | undefined;
  const apps: Application[] = [], catalogs: Catalog[] = [];
  for (const row of results) {
    if (row.entity === "services") service = unpack<Service>(row, row.entity);
    else if (row.entity === "applications") apps.push(unpack<Application>(row, row.entity));
    else catalogs.push(unpack<Catalog>(row, row.entity));
  }
  if (!service) throw new Problem(404, "这条记录不存在");
  return { service, apps, catalogs };
}
// A new follow-up needs both the archive and the candidate service. Fetch them
// in one database snapshot, including the no-service and ambiguous cases.
export async function entryService(db: D1Database, studentId: string, serviceId: string) {
  const { results } = await db.prepare(`SELECT 'student' AS kind,id,NULL AS data FROM students ${activeWhere("students", "WHERE id=?")}
    UNION ALL SELECT 'service' AS kind,id,data FROM services ${activeWhere("services", "WHERE " + (serviceId ? "id" : "student_id") + "=?")}`)
    .bind(studentId, serviceId || studentId).all<{ kind: string; id: string; data: string }>();
  if (!results.some(row => row.kind === "student")) throw new Problem(404, "这条记录不存在");
  const options = results.filter(row => row.kind === "service");
  if (serviceId && !options.length) throw new Problem(404, "这条记录不存在");
  const candidates = options.filter(row => {
    const s = JSON.parse(row.data) as Service;
    return s.studentId === studentId && s.serviceType !== "teaching";
  });
  if (serviceId && !candidates.length) throw new Problem(422, "请选择该生的申请服务", "serviceId");
  if (candidates.length > 1) throw new Problem(422, "请选择这条跟进所属的申请服务", "serviceId");
  return candidates[0]?.id || "";
}
export const tables: Table[] = [
  "students",
  "services",
  "applications",
  "entries",
  "catalogs",
];
export const workspaceQueries = (db: D1Database) =>
  tables.map((t) => db.prepare(`SELECT id,data,version,updated_at FROM ${t} ${activeWhere(t)}`));
export function unpackWorkspace(results: D1Result[]): Workspace {
  return Object.fromEntries(
    tables.map((t, i) => [
      t,
      results[i].results.map((r) => unpack(r as SqlRow, t)),
    ]),
  ) as unknown as Workspace;
}
export async function snapshot(db: D1Database) {
  return (await fullWorkspace(db)).data;
}
const revisionHead = "SELECT COALESCE(MAX(seq),0) AS cursor FROM revisions";
// One statement gives the revision head and the entity rows the same database snapshot.
// D1 accepts at most five terms in one compound SELECT.
const snapshotSql = `SELECT NULL AS entity,NULL AS id,NULL AS data,NULL AS version,NULL AS updated_at,
  COALESCE(MAX(seq),0) AS cursor FROM revisions
  UNION ALL SELECT entity,id,data,version,updated_at,NULL
  FROM (${tables.map((table) => selectEntities(table)).join(" UNION ALL ")}) AS workspace_rows`;
async function fullWorkspace(db: D1Database): Promise<WorkspaceUpdate> {
  const [{ results }, teachers] = await Promise.all([
    db.prepare(snapshotSql).all<(SqlRow & { entity: Exclude<Table, "application_plans"> }) | { entity: null; cursor: number }>(),
    teacherDirectory(db).all<Teacher>(),
  ]);
  const data: Workspace = { students: [], services: [], applications: [], entries: [], catalogs: [] };
  let cursor = 0;
  for (const row of results) {
    if (row.entity === null) cursor = Number(row.cursor);
    else data[row.entity].push(unpack(row, row.entity));
  }
  showLessonNames(data.services, teachers.results);
  return { full: true, cursor, data };
}
const deltaLimit = 250;
export const restoredStudentAction = "恢复学生档案";
export const restoredTeachingAction = "恢复授课服务";
export const restoredApplicationAction = "恢复申请服务";
const restoreActions = new Set([restoredStudentAction, restoredTeachingAction, restoredApplicationAction]);
type ChangeRow = { cursor: number; seq: number | null; entity: Table; entity_id: string; after: string; action: string };
function changesAfter(db: D1Database, since: number) {
  return db.prepare(`SELECT head.cursor, change.seq, change.entity, change.entity_id, change.after, change.action
    FROM (${revisionHead}) AS head LEFT JOIN
    (SELECT seq,entity,entity_id,after,action FROM revisions WHERE seq>? ORDER BY seq LIMIT ${deltaLimit + 1}) AS change
    ON 1=1 ORDER BY change.seq`).bind(since);
}
export async function workspaceUpdate(
  db: D1Database, since: number | null, included?: D1Result,
): Promise<WorkspaceUpdate> {
  if (since !== null) {
    const rows = (included?.results ?? (await changesAfter(db, since).all()).results) as ChangeRow[];
    const cursor = rows[0].cursor;
    // A removed entity has an empty after-image in the audit log. A full snapshot
    // also clears its old rows from clients that only know how to merge updates.
    if (since <= cursor && rows.length <= deltaLimit && !rows.some(row => row.after === "{}" ||
      restoreActions.has(row.action))) {
      const latest = new Map<string, ChangeRow>();
      for (const row of rows) {
        if (row.seq !== null && row.entity !== "application_plans") latest.set(row.entity + "/" + row.entity_id, row);
      }
      const data: Workspace = { students: [], services: [], applications: [], entries: [], catalogs: [] };
      for (const row of latest.values()) if (row.entity !== "application_plans") data[row.entity].push(entityData(row.entity, row.after));
      await resolveLessonNames(db, data.services);
      return { cursor, full: false, data };
    }
  }
  return fullWorkspace(db);
}
export function expect(row: Row, v: unknown) {
  if (row.version !== v)
    throw new Problem(
      409,
      "其他成员已修改此记录。请核对最新版本，再保存当前输入。",
      "",
      row,
    );
}
export function guard(db: D1Database, test: string, ...params: unknown[]) {
  return db
    .prepare(`INSERT INTO guards(ok) SELECT 0 WHERE NOT (${test})`)
    .bind(...params);
}
export const activeStudentGuard = (db: D1Database, studentId: string) =>
  guard(db, "NOT EXISTS(SELECT 1 FROM deleted_students WHERE student_id=?)", studentId);
export const activeServiceGuard = (db: D1Database, studentId: string, serviceId: string) =>
  guard(db, `EXISTS(SELECT 1 FROM services ${activeWhere("services", "WHERE student_id=? AND id=?")})`, studentId, serviceId);
// Live name keys are lowercase. A separate key frees the name while keeping its historical ID.
const deletedCatalogKey = (id: string) => "DELETED:" + id;
function catalogReferences(row: Entity | null): Record<string, string[]> {
  if (!row) return {};
  if ("manager" in row) return { manager: [row.manager], channel: [row.pendingInstitution || ""] };
  if ("school" in row) return { school: [row.school], project: [row.project] };
  if ("rewards" in row) {
    return {
      channel: [row.channel],
      teacher: [row.teacher],
      projects: row.projects,
      teacherReward: [row.rewards.teacher?.recipient || ""],
      managerReward: [row.rewards.manager?.recipient || ""],
    };
  }
  return {};
}
export function record(
  db: D1Database,
  table: Table,
  prior: Entity | null,
  next: Entity,
  actor: Account,
  action: string,
  studentId = "",
  serviceId = "",
): D1PreparedStatement[] {
  if (table === "entries") next = cleanStoredEntry(next as Entry);
  const { id, version, updatedAt, ...body } = next;
  const extras: Record<string, string> = {};
  if (table === "students") extras.identity = identity((next as Student).name);
  if (table === "catalogs") {
    const c = next as Catalog;
    extras.kind = c.kind;
    extras.name_key = c.deleted
      ? deletedCatalogKey(c.id)
      : c.name.trim().toLowerCase();
  }
  if (table === "services" || table === "entries")
    extras.student_id = (next as Service | Entry).studentId;
  if (table === "applications" || table === "application_plans")
    extras.service_id = (next as Application).serviceId;
  const cols = Object.keys(extras),
    vals = Object.values(extras),
    data = JSON.stringify(body);
  const sqls: D1PreparedStatement[] = [];
  // Existing rows are checked for both visibility and version in the same query below.
  if (serviceId && (table === "entries" || table === "applications" || table === "application_plans") && (!prior || (prior as Entry | Application).serviceId !== serviceId))
    sqls.push(activeServiceGuard(db, studentId, serviceId));
  else if (studentId && !prior && table !== "students") sqls.push(activeStudentGuard(db, studentId));
  // A deletion can commit between form validation and this write. Keep prior links valid.
  const previousRefs = catalogReferences(prior);
  const newRefs = new Set(
    Object.entries(catalogReferences(next)).flatMap(([field, ids]) =>
      ids.filter((id) => id && !previousRefs[field]?.includes(id)),
    ),
  );
  for (const id of newRefs) {
    sqls.push(guard(
      db,
      "EXISTS(SELECT 1 FROM catalogs WHERE id=? AND name_key<>?)",
      id,
      deletedCatalogKey(id),
    ));
  }
  if (prior) {
    sqls.push(
      guard(
        db,
        `EXISTS(SELECT 1 FROM ${table} ${activeWhere(table, "WHERE id=? AND version=?")})`,
        id,
        prior.version,
      ),
    );
    sqls.push(
      db
        .prepare(
          `UPDATE ${table} SET data=?,version=?,updated_at=?,${cols.map((k) => k + "=?").join(",")} WHERE id=?`,
        )
        .bind(data, version, updatedAt, ...vals, id),
    );
  } else {
    sqls.push(
      db
        .prepare(
          `INSERT INTO ${table}(id,data,version,updated_at,${cols.join(",")}) VALUES(?,?,?,?${",?".repeat(cols.length)})`,
        )
        .bind(id, data, version, updatedAt, ...vals),
    );
  }
  sqls.push(
    db
      .prepare(
        "INSERT INTO revisions(entity,entity_id,student_id,service_id,version,action,actor,actor_id,at,before,after) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
      )
      .bind(
        table,
        id,
        studentId,
        serviceId,
        version,
        action,
        actor.name,
        actor.id,
        updatedAt,
        prior ? JSON.stringify(prior) : null,
        JSON.stringify(next),
      ),
  );
  return sqls;
}
export const bump = <T extends Row>(r: T): T => ({
  ...r,
  version: r.version + 1,
  updatedAt: stamp(),
});
export const meta = (id: string) => ({ id, version: 1, updatedAt: stamp() });
export async function digest(data: ArrayBuffer | Uint8Array | string) {
  const bytes =
    typeof data === "string" ? new TextEncoder().encode(data) : data;
  return Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", bytes as BufferSource),
    ),
    (v) => v.toString(16).padStart(2, "0"),
  ).join("");
}
export function isUniqueViolation(error: unknown) {
  return (error as { code?: string } | null)?.code === "23505" ||
    String(error).includes("UNIQUE constraint failed");
}
export async function commit(
  db: D1Database,
  actor: Account,
  key: string | null,
  route: string,
  input: Input,
  plan: () => Promise<{ sql: D1PreparedStatement[]; result: Record<string, unknown> }>,
  since: number | null = null,
) {
  if (!key || !/^[\w-]{12,100}$/.test(key))
    throw new Problem(422, "请求标识无效，请重试");
  const signature = await digest(route + " " + JSON.stringify(input));
  const previous = async () => {
    const r = await db
      .prepare("SELECT * FROM mutations WHERE id=?")
      .bind(key)
      .first<{ actor_id: string; fingerprint: string; result: string }>();
    if (r && (r.actor_id !== actor.id || r.fingerprint !== signature))
      throw new Problem(409, "请求内容已变化，请重新保存");
    return r ? JSON.parse(r.result) : null;
  };
  try {
    const { sql, result } = await plan();
    const writes = [
      db
        .prepare(
          "INSERT INTO mutations(id,actor_id,fingerprint,result) VALUES(?,?,?,?)",
        )
        .bind(key, actor.id, signature, JSON.stringify(result)),
      ...sql,
    ];
    // The unique mutation key is checked before any business write in this transaction.
    if (since !== null) writes.push(changesAfter(db, since));
    const saved = await db.batch(writes);
    return since === null ? result : { ...result, workspace: await workspaceUpdate(db, since, saved.at(-1)) };
  } catch (e) {
    const raced = await previous();
    if (raced) return since === null ? raced : { ...raced, workspace: await workspaceUpdate(db, since) };
    const msg = String(e);
    if (/version_guard|CHECK constraint failed/.test(msg))
      throw new Problem(409, "资料已更新，请核对最新版本后保存");
    if (isUniqueViolation(e) && /students\.identity|students_identity/.test(msg))
      throw new Problem(409, "已有同名学生档案。如果列表中找不到，请教务主管或管理员检查学生回收站。");
    if (isUniqueViolation(e))
      throw new Problem(409, "已有同名记录，请选择已有档案或名册项");
    throw e;
  }
}
export const revisionSelect =
  'SELECT seq,entity,entity_id AS "entityId",student_id AS "studentId",service_id AS "serviceId",version,action,actor,at,before,after FROM revisions';
export async function history(
  db: D1Database,
  type: string,
  id: string,
  before: number,
) {
  const where =
    type === "students"
      ? "student_id"
      : type === "services"
        ? "service_id"
        : "entity_id";
  const res = await db
    .prepare(
      `${revisionSelect} WHERE ${where}=? AND seq<? AND student_id NOT IN (${hiddenStudents}) AND ${visibleRevision} ORDER BY seq DESC LIMIT 50`,
    )
    .bind(id, before)
    .all<Revision>();
  return res.results;
}
