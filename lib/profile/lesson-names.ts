import type { Account, Service } from "./model";

export type Teacher = Pick<Account, "id" | "username" | "name">;
const loginKey = (value: string) => value.trim().toLowerCase();

export function teacherDirectory(db: D1Database) {
  // Include inactive teachers. Their previous lessons still belong to them.
  return db.prepare('SELECT id,username,name FROM "user"');
}

// Use only on response copies. Persistence and revision history retain the
// original attribution, even when another member corrects the lesson later.
export function showLessonNames(services: Service[], accounts: Teacher[]) {
  const byId = new Map<string, string>();
  const byLogin = new Map<string, string>();
  const displayNames = new Set<string>();
  for (const account of accounts) {
    const name = account.name?.trim();
    const login = loginKey(account.username || "");
    if (name && loginKey(name) !== login) {
      byId.set(account.id, name);
      displayNames.add(loginKey(name));
    }
    if (login) byLogin.set(login, byLogin.has(login) ? "" : account.id);
  }

  for (const service of services) {
    for (const lesson of service.teaching?.lessons || []) {
      const recorded = lesson.teacher?.trim() || "";
      const key = loginKey(recorded);
      // Older lessons had no ID. Only resolve a unique login, never another
      // person's display name or a partial match inside an imported label.
      const id = lesson.teacherId ?? (displayNames.has(key) ? undefined : byLogin.get(key));
      // An unresolved login must not be shown as a teacher's name. Keep labels
      // that do not correspond to a login (e.g. externally imported teachers).
      const placeholder = id && id === byLogin.get(key);
      lesson.teacher = (id && byId.get(id)) || (placeholder ? "姓名待补充" : recorded);
    }
  }
}

export async function resolveLessonNames(db: D1Database, services: Service[]) {
  if (!services.some(s => s.teaching?.lessons?.length)) return;
  const teachers = await teacherDirectory(db).all<Teacher>();
  showLessonNames(services, teachers.results);
}
