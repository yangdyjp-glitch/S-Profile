import type { Account, Catalog, Service, Student } from "./model";
import { activeWhere, all, bump, expect, guard, one, record, type Input } from "./store";
import { fail, Problem, updateExceptions } from "./validation";

export async function editInstitution(db: D1Database, actor: Account, table: "students" | "services", id: string, input: Input) {
  if (typeof input.channel !== "string") fail("channel", "请选择签约机构");
  const channel = input.channel.trim();
  const sql: D1PreparedStatement[] = [];
  if (channel) {
    const list = await all<Catalog>(db, "catalogs", "WHERE id=? AND kind='channel'", [channel]);
    const c = list[0];
    if (!c || c.deleted || !c.active) fail("channel", "请选择可用的签约机构");
    sql.push(guard(db, "EXISTS(SELECT 1 FROM catalogs WHERE id=? AND version=?)", channel, c.version));
  }
  if (table === "students") {
    const student = await one<Student>(db, "students", id);
    expect(student, input.expectedVersion);
    const services = "SELECT 1 FROM services " + activeWhere("services", "WHERE student_id=?");
    if (await db.prepare(services + " LIMIT 1").bind(id).first())
      throw new Problem(409, "该生已有服务，请按对应服务修改签约机构", "channel");
    sql.push(guard(db, `NOT EXISTS(${services})`, id));
    const next = bump(student);
    if (channel) next.pendingInstitution = channel;
    else delete next.pendingInstitution;
    sql.push(...record(db, "students", student, next, actor, "修改签约机构", id));
    return { sql, result: { id, studentId: id } };
  }
  const service = await one<Service>(db, "services", id);
  expect(service, input.expectedVersion);
  if (!channel && service.serviceType !== "teaching" && !service.missing?.includes("channel"))
    fail("channel", "申请服务需要选择签约机构");
  const next = { ...bump(service), channel };
  if (channel !== service.channel) next.channelMode = "manual";
  updateExceptions(next, { channel });
  sql.push(...record(db, "services", service, next, actor, "修改签约机构", service.studentId, id));
  return { sql, result: { id, studentId: service.studentId, serviceId: id } };
}

// Transfer an archive-only choice to its first service in the service creation transaction.
// A selection made explicitly for that service (including a CRM order) takes precedence.
export function consumePendingInstitution(db: D1Database, actor: Account, student: Student, service: Service, catalogs: Catalog[]) {
  if (!student.pendingInstitution)
    return [guard(db, "EXISTS(SELECT 1 FROM students WHERE id=? AND version=?)", student.id, student.version)];
  const saved = student.pendingInstitution;
  if (!service.channel && catalogs.some(c => c.id === saved && c.kind === "channel" && c.active && !c.deleted))
    service.channel = saved;
  const next = bump(student);
  delete next.pendingInstitution;
  return record(db, "students", student, next, actor, "签约机构已登记到首份服务", student.id, service.id);
}
