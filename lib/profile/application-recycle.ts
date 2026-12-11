import type { Account, DeletedApplicationService, Service, Student } from "./model";
import { requireStudentDeletion } from "./student-recycle";
import { activeStudentGuard, bump, expect, guard, one, restoredApplicationAction, type Input } from "./store";
import { Problem } from "./validation";

const archivedRows = `SELECT s.id,s.student_id,s.data,s.version,s.updated_at,d.deleted_at,d.deleted_by,st.data AS student
  FROM deleted_services d JOIN services s ON s.id=d.service_id JOIN students st ON st.id=s.student_id
  WHERE NOT EXISTS (SELECT 1 FROM deleted_students ds WHERE ds.student_id=st.id)`;
type ArchivedRow = { id: string; student_id: string; data: string; version: number; updated_at: string; deleted_at: string; deleted_by: string; student: string };

export async function deletedApplicationServices(db: D1Database, actor: Account): Promise<DeletedApplicationService[]> {
  requireStudentDeletion(actor);
  const { results } = await db.prepare(archivedRows + " ORDER BY d.deleted_at DESC,s.id").all<ArchivedRow>();
  return results.map(row => {
    const { projects, targets, phase, major } = JSON.parse(row.data) as Service;
    return { id: row.id, studentId: row.student_id, name: (JSON.parse(row.student) as Student).name, version: row.version,
      deletedAt: row.deleted_at, deletedBy: row.deleted_by, projects, targets, phase, major };
  });
}

// Applications, follow-ups and payroll all retain their original service ID.
export async function changeApplicationVisibility(db: D1Database, actor: Account, id: string, input: Input, restore: boolean) {
  requireStudentDeletion(actor);
  let service: Service;
  if (restore) {
    const row = await db.prepare(archivedRows + " AND s.id=?").bind(id).first<ArchivedRow>();
    if (!row) throw new Problem(404, "回收站中找不到这份申请服务");
    service = { ...JSON.parse(row.data), id, version: row.version, updatedAt: row.updated_at };
  } else {
    service = await one<Service>(db, "services", id);
    if (service.serviceType === "teaching") throw new Problem(422, "请选择要移入回收站的申请服务");
    if (input.studentId !== service.studentId) throw new Problem(422, "请核对这份申请服务所属的学生");
  }
  expect(service, input.expectedVersion);
  const next = bump(service), studentId = service.studentId;
  const sql = [
    activeStudentGuard(db, studentId),
    guard(db, "EXISTS(SELECT 1 FROM services WHERE id=? AND student_id=? AND version=?)", id, studentId, service.version),
    restore ? guard(db, "EXISTS(SELECT 1 FROM deleted_services WHERE service_id=?)", id) :
      guard(db, "NOT EXISTS(SELECT 1 FROM deleted_services WHERE service_id=?)", id),
    restore ? db.prepare("DELETE FROM deleted_services WHERE service_id=?").bind(id) :
      db.prepare("INSERT INTO deleted_services(service_id,deleted_at,deleted_by) VALUES(?,?,?)").bind(id, next.updatedAt, actor.name),
    db.prepare("UPDATE services SET version=?,updated_at=? WHERE id=?").bind(next.version, next.updatedAt, id),
    db.prepare("INSERT INTO revisions(entity,entity_id,student_id,service_id,version,action,actor,actor_id,at,before,after) VALUES('services',?,?,?,?,?,?,?,?,?,?)")
      .bind(id, studentId, id, next.version, restore ? restoredApplicationAction : "申请服务移入回收站", actor.name, actor.id,
        next.updatedAt, restore ? "{}" : JSON.stringify(service), restore ? JSON.stringify(next) : "{}"),
  ];
  return { sql, result: { id, serviceId: id, studentId } };
}
