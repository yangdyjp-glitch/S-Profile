import { type Revision, type Workspace } from "./model";
import type { Source } from "./excel-model";
import { type Filters, activeWorkbenchFilters, defaultFilters, serviceRows } from "./list";
import {
  type Input,
  revisionSelect,
  visibleRevision,
  visibleServiceReference,
  unpackWorkspace,
  workspaceQueries,
} from "./store";
import { Problem, stamp } from "./validation";
import { showLessonNames, teacherDirectory, type Teacher } from "./lesson-names";
import { planData, planHistory, type PlanScope } from "./plan-access";
export interface ExportData extends Workspace {
  at: string;
  scope: "full" | "filtered";
  filters: Filters;
  revisions: Revision[];
  sources: Source[];
  imports: Record<string, unknown>[];
}
export async function exportData(
  db: D1Database,
  bucket: R2Bucket,
  input: Input,
  scope?: PlanScope,
): Promise<ExportData> {
  const full = input.scope === "full",
    filters = activeWorkbenchFilters({ ...defaultFilters, ...(input.filters as Partial<Filters>) });
  const queries = workspaceQueries(db);
  if (full)
    queries.push(
      db.prepare(`${revisionSelect} WHERE student_id NOT IN (SELECT student_id FROM deleted_students) AND ${visibleRevision} ORDER BY seq`),
      db.prepare("SELECT * FROM imports ORDER BY at"),
      db.prepare(`SELECT * FROM sources WHERE (student_id IS NULL OR student_id NOT IN (SELECT student_id FROM deleted_students)) AND ${visibleServiceReference} ORDER BY batch_id,sheet,row`),
    );
  queries.push(teacherDirectory(db));
  const rows = await db.batch<Record<string, unknown>>(queries),
    w = unpackWorkspace(rows);
  showLessonNames(w.services, rows[queries.length - 1].results as Teacher[]);
  await planData(db,scope,w);
  const data: ExportData = {
    ...w,
    at: stamp(),
    scope: full ? "full" : "filtered",
    filters,
    revisions: full ? await planHistory(db,scope,rows[5].results as unknown as Revision[]) : [],
    imports: full ? rows[6].results : [],
    sources: [],
  };
  if (!full) {
    data.services = serviceRows(w, filters);
    const sids = new Set(data.services.map((s) => s.studentId)),
      vids = new Set(data.services.map((s) => s.id));
    data.students = w.students.filter((s) => sids.has(s.id));
    data.applications = w.applications.filter((a) => vids.has(a.serviceId));
    if (w.plans) data.plans=w.plans.filter(p=>vids.has(p.serviceId));
    data.entries = w.entries.filter((e) => sids.has(e.studentId));
    return data;
  }
  for (const r of rows[7].results) {
    let raw = JSON.parse(r.raw as string);
    if (raw.object) {
      const b = await bucket.get(raw.object);
      if (!b) throw new Problem(500, "一份来源资料暂不可用，请稍后重试导出");
      raw = JSON.parse(await b.text());
    }
    data.sources.push({
      ...r,
      raw,
      issues: JSON.parse(r.issues as string),
      proposal: JSON.parse(r.proposal as string),
    } as Source);
  }
  return data;
}
