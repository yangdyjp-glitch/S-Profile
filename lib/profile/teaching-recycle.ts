import type { Account, DeletedTeachingService, Service, Student } from "./model";
import { requireStudentDeletion } from "./student-recycle";
import { activeStudentGuard, bump, expect, guard, one, removedTeachingAction, restoredTeachingAction, type Input } from "./store";
import { Problem, stamp } from "./validation";

// A teaching service owns its lessons and hour balances in one row. Its full
// before-image is kept in the append-only revision log in the same transaction.
const archivedRows = `SELECT r.entity_id AS id,r.student_id,r.version,r.before AS snapshot,
  r.actor AS deleted_by,r.at AS deleted_at,st.data AS student FROM revisions r
  JOIN students st ON st.id=r.student_id
  WHERE r.entity='services' AND r.action=? AND r.after='{}'
  AND NOT EXISTS(SELECT 1 FROM deleted_students d WHERE d.student_id=r.student_id)
  AND NOT EXISTS(SELECT 1 FROM services s WHERE s.id=r.entity_id)
  AND NOT EXISTS(SELECT 1 FROM revisions newer WHERE newer.entity=r.entity AND newer.entity_id=r.entity_id AND newer.version>r.version)`;
type ArchivedRow = { id: string; student_id: string; version: number; snapshot: string; student: string; deleted_by: string; deleted_at: string };

export async function deletedTeachingServices(db: D1Database, actor: Account): Promise<DeletedTeachingService[]> {
  requireStudentDeletion(actor);
  const { results } = await db.prepare(archivedRows + " ORDER BY r.at DESC,r.entity_id").bind(removedTeachingAction).all<ArchivedRow>();
  return results.map(row => {
    const service = JSON.parse(row.snapshot) as Service;
    return { id: row.id, studentId: row.student_id, version: row.version, name: (JSON.parse(row.student) as Student).name,
      totalMinutes: service.teaching!.totalMinutes, lessonCount: service.teaching!.lessons.filter(l => !l.voided).length,
      deletedBy: row.deleted_by, deletedAt: row.deleted_at };
  });
}

const audit = `INSERT INTO revisions(entity,entity_id,student_id,service_id,version,action,actor,actor_id,at,before,after)
  VALUES('services',?,?,?,?,?,?,?,?,?,?)`;

export async function removeTeachingService(db: D1Database, actor: Account, id: string, input: Input) {
  requireStudentDeletion(actor);
  const service = await one<Service>(db, "services", id);
  if (service.serviceType !== "teaching" || !service.teaching) throw new Problem(422, "请选择要移入回收站的授课服务");
  expect(service, input.expectedVersion);
  const studentId = service.studentId;
  if (input.studentId !== studentId || input.totalMinutes !== service.teaching.totalMinutes)
    throw new Problem(422, "请核对这份授课服务的学生和总时长");
  const sql = [
    activeStudentGuard(db, studentId),
    guard(db, "EXISTS(SELECT 1 FROM services WHERE id=? AND student_id=? AND version=?)", id, studentId, service.version),
    db.prepare(audit).bind(id, studentId, id, service.version + 1, removedTeachingAction, actor.name, actor.id, stamp(), JSON.stringify(service), "{}"),
    db.prepare("DELETE FROM services WHERE id=? AND student_id=? AND version=?").bind(id, studentId, service.version),
  ];
  return { sql, result: { id, serviceId: id, studentId } };
}

export async function restoreTeachingService(db: D1Database, actor: Account, id: string, input: Input) {
  requireStudentDeletion(actor);
  const row = await db.prepare(archivedRows + " AND r.entity_id=?").bind(removedTeachingAction, id).first<ArchivedRow>();
  if (!row) throw new Problem(404, "回收站中找不到这份授课服务");
  const original = JSON.parse(row.snapshot) as Service;
  const archived = { ...original, version: row.version, updatedAt: row.deleted_at };
  expect(archived, input.expectedVersion);
  const restored = bump(archived);
  const { id: serviceId, version, updatedAt, ...body } = restored;
  const studentId = row.student_id;
  const sql = [
    activeStudentGuard(db, studentId),
    guard(db, "NOT EXISTS(SELECT 1 FROM services WHERE id=?) AND (SELECT MAX(version) FROM revisions WHERE entity='services' AND entity_id=?)=?",
      id, id, row.version),
    db.prepare("INSERT INTO services(id,student_id,data,version,updated_at) VALUES(?,?,?,?,?)")
      .bind(serviceId, studentId, JSON.stringify(body), version, updatedAt),
    // CRM derives edit times for older lessons by comparing revision images.
    // Restoring visibility does not edit any of those lessons.
    db.prepare(audit).bind(id, studentId, id, version, restoredTeachingAction, actor.name, actor.id, updatedAt, JSON.stringify(archived), JSON.stringify(restored)),
  ];
  return { sql, result: { id, serviceId: id, studentId } };
}
