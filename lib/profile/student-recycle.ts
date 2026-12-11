import type { Account, DeletedStudent, Student } from "./model";
import { activeStudentGuard, bump, expect, guard, one, restoredStudentAction, type Input } from "./store";
import { Problem } from "./validation";

export function requireStudentDeletion(actor: Account) {
  if (actor.role !== "admin" && actor.canDeleteStudents !== true)
    throw new Problem(403, "只有教务主管或管理员可以删除或恢复学生档案及服务", "academicSupervisor");
}

const deletedRows = `SELECT s.id,s.data,s.version,s.updated_at,d.deleted_at,d.deleted_by
  FROM deleted_students d JOIN students s ON s.id=d.student_id`;
type DeletedRow = { id: string; data: string; version: number; updated_at: string; deleted_at: string; deleted_by: string };
export async function recycleBin(db: D1Database, actor: Account): Promise<DeletedStudent[]> {
  requireStudentDeletion(actor);
  const { results } = await db.prepare(deletedRows + " ORDER BY d.deleted_at DESC,s.id").all<DeletedRow>();
  return results.map(row => ({ id: row.id, name: JSON.parse(row.data).name, version: row.version,
    deletedAt: row.deleted_at, deletedBy: row.deleted_by }));
}

export async function changeStudentVisibility(db: D1Database, actor: Account, id: string, input: Input, restore: boolean) {
  requireStudentDeletion(actor);
  let student: Student;
  if (restore) {
    const row = await db.prepare(deletedRows + " WHERE s.id=?").bind(id).first<DeletedRow>();
    if (!row) throw new Problem(404, "回收站中没有这名学生，可能已恢复");
    student = { ...JSON.parse(row.data), id, version: row.version, updatedAt: row.updated_at };
  } else {
    student = await one<Student>(db, "students", id);
    if (typeof input.name !== "string" || input.name.trim() !== student.name.trim())
      throw new Problem(422, "请输入完整的学生姓名以确认删除", "name");
  }
  expect(student, input.expectedVersion);
  const next = bump(student), action = restore ? restoredStudentAction : "删除学生档案";
  const sql = [
    guard(db, "EXISTS(SELECT 1 FROM students WHERE id=? AND version=?)", id, student.version),
    restore ? guard(db, "EXISTS(SELECT 1 FROM deleted_students WHERE student_id=?)", id) : activeStudentGuard(db, id),
    restore ? db.prepare("DELETE FROM deleted_students WHERE student_id=?").bind(id)
      : db.prepare("INSERT INTO deleted_students(student_id,deleted_at,deleted_by) VALUES(?,?,?)").bind(id, next.updatedAt, actor.name),
    db.prepare("UPDATE students SET version=?,updated_at=? WHERE id=?").bind(next.version, next.updatedAt, id),
    db.prepare("INSERT INTO revisions(entity,entity_id,student_id,service_id,version,action,actor,actor_id,at,before,after) VALUES('students',?,?,'',?,?,?,?,?,?,?)")
      .bind(id, id, next.version, action, actor.name, actor.id, next.updatedAt,
        restore ? "{}" : JSON.stringify(student), restore ? JSON.stringify(next) : "{}"),
  ];
  return { sql, result: { id, studentId: id } };
}
