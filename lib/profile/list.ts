import {
  choices,
  compareNewestEntry,
  currentClosure,
  phases,
  type Application,
  type Entry,
  type Service,
  type Student,
  type Workspace,
} from "./model.ts";
import { compareStudentNames, type StudentSort } from "./student-list.ts";
export { compareStudentNames };
export const workbenchGroups = {
  progress: phases.progress,
  paused: phases.paused,
  applying: phases.applying,
  admitted: "已合格",
  completed: "已结单",
} as const;
export type WorkbenchGroup = keyof typeof workbenchGroups;

export function admissionsByService(applications: Application[]) {
  const grouped = new Map<string, Application[]>();
  for (const app of applications) {
    if (!app.admitted || app.voided) continue;
    const existing = grouped.get(app.serviceId);
    if (existing) existing.push(app);
    else grouped.set(app.serviceId, [app]);
  }
  return grouped;
}

export function workbenchGroup(service: Service, admissions: ReadonlyMap<string, Application[]>): WorkbenchGroup {
  return admissions.has(service.id) ? "admitted" : service.phase;
}

// In the pilot, admission is a result filter. Other schools may still be in progress.
export function serviceGroups(service: Service, admissions: ReadonlyMap<string, Application[]>, managed: Set<string>): WorkbenchGroup[] {
  const group = workbenchGroup(service, admissions);
  return group === "admitted" && managed.has(service.id) ? [service.phase, group] : [group];
}

// Business date selects the text. Save times determine when the row was updated.
export function latestEntries(entries: Entry[]) {
  const index = new Map<string, Entry>();
  for (const entry of entries) {
    if (entry.voided || !entry.serviceId) continue;
    const key = entry.serviceId + "|" + entry.kind, previous = index.get(key);
    if (!previous || compareNewestEntry(entry, previous) < 0) index.set(key, entry);
  }
  return index;
}

export function workbenchEntry(s: Service, latest: ReadonlyMap<string, Entry>) {
  return latest.get(s.id + (s.phase === "applying" ? "|application" : "|progress"));
}

export function workbenchUpdatedAt(s: Service, entry?: Entry): string {
  const serviceTime = Date.parse(s.updatedAt);
  if (entry) {
    const entryTime = Date.parse(entry.updatedAt);
    if (Number.isFinite(entryTime) && (!Number.isFinite(serviceTime) || entryTime > serviceTime)) return entry.updatedAt;
  }
  return Number.isFinite(serviceTime) ? s.updatedAt : "";
}

export const serviceSortLabels = {
  updated: "更新时间", name: "姓名", target: "目标时间", status: "学生状况",
  project: "合同项目", teacher: "教务", manager: "学管", progress: "申请进度",
} as const;
export const filterColumns = {
  status: { label: "学生状况", missing: "状况待补" },
  intake: { label: "目标时间", missing: "目标待补" },
  project: { label: "合同项目", missing: "项目待补" },
  teacher: { label: "教务", missing: "待分配" },
  manager: { label: "学管", missing: "待分配" },
  progress: { label: "申请进度", missing: "待补" },
  channel: { label: "甲方渠道", missing: "渠道待补" },
  risk: { label: "潜在风险", missing: "风险待补" },
  location: { label: "所在地", missing: "所在地待补" },
  closure: { label: "结单情况", missing: "结单情况待补" },
} as const;
export type ColumnFilter = keyof typeof filterColumns;
export const columnFilterKeys = Object.keys(filterColumns) as ColumnFilter[];
export const isColumnFilter = (key: string): key is ColumnFilter => Object.hasOwn(filterColumns, key);
export const missingFilterValue = "none";
export type FilterCounts = { total: number; byValue: Map<string, number> };
export type ServiceSortField = keyof typeof serviceSortLabels;
type Direction = StudentSort["direction"];
export interface Filters {
  phase: WorkbenchGroup;
  q: string;
  teacher: string;
  manager: string;
  channel: string;
  project: string;
  status: string;
  risk: string;
  progress: string;
  intake: string;
  location: string;
  closure: string;
  sort: ServiceSortField;
  sortDirection?: Direction;
}
export const defaultFilters: Filters = {
  phase: "progress",
  q: "",
  teacher: "",
  manager: "",
  channel: "",
  project: "",
  status: "",
  risk: "",
  progress: "",
  intake: "",
  location: "",
  closure: "",
  sort: "updated",
};
export function showsWorkbenchProgress(phase: WorkbenchGroup) {
  return phase === "progress" || phase === "paused";
}
export function isResultGroup(group: WorkbenchGroup) {
  return group === "admitted" || group === "completed";
}
export function canSortWorkbench(group: WorkbenchGroup, field: string) {
  return Object.hasOwn(serviceSortLabels, field)
    && (field !== "progress" || showsWorkbenchProgress(group))
    && (field !== "status" || !isResultGroup(group));
}
export function activeWorkbenchFilters(filters: Filters) {
  const showProgress = showsWorkbenchProgress(filters.phase);
  const sort = canSortWorkbench(filters.phase, filters.sort) ? filters.sort : "updated";
  const explicit = sort === filters.sort ? filters.sortDirection : undefined;
  const sortDirection: Direction = explicit === "ascending" || explicit === "descending"
    ? explicit : sort === "updated" ? "descending" : "ascending";
  return {
    ...filters, sort, sortDirection,
    progress: showProgress ? filters.progress : "", risk: showProgress ? filters.risk : "",
    status: isResultGroup(filters.phase) ? "" : filters.status,
    closure: filters.phase === "completed" ? filters.closure : "",
  };
}

const statuses = [...choices.status, "暂停中"];
function choiceRank(value: string, order: readonly string[]) {
  const index = order.indexOf(value);
  return index < 0 ? value : index;
}
function sortValue(field: ServiceSortField, s: Service, student: Student, names: Map<string, string>, latest: ReadonlyMap<string, Entry>): string | number {
  switch (field) {
    case "name": return student.name;
    case "status": return choiceRank(s.status, statuses);
    case "progress": return choiceRank(s.progress, choices.progress);
    case "target": return [...s.targets].sort().join(" / ");
    case "project": return s.projects.map((id) => names.get(id)).filter(Boolean).join("、");
    case "teacher": return names.get(s.teacher) || "";
    case "manager": return names.get(student.manager) || "";
    case "updated": {
      const updatedAt = workbenchUpdatedAt(s, workbenchEntry(s, latest));
      return updatedAt ? Date.parse(updatedAt) : "";
    }
  }
}
function compareValues(a: string | number, b: string | number, sign: number) {
  if (a === b) return 0;
  if (a === "") return 1;
  if (b === "") return -1;
  if (typeof a === "number" && typeof b === "number") return sign * (a - b);
  // Keep unrecognized historical choices after the configured workflow steps.
  if (typeof a === "number") return -1;
  if (typeof b === "number") return 1;
  return sign * compareStudentNames(a, b);
}
function distinctFilterValues(values: string[]) {
  const distinct = [...new Set(values.filter(Boolean))];
  return distinct.length ? distinct : [missingFilterValue];
}

export function workbenchList(w: Workspace, filters: Filters, admissions = admissionsByService(w.applications), latest = latestEntries(w.entries)) {
  const f = activeWorkbenchFilters(filters);
  const students = new Map(w.students.map((s) => [s.id, s])),
    term = f.q.toLowerCase().trim();
  const usesCatalog = f.sort === "teacher" || f.sort === "manager" || f.sort === "project";
  const names = new Map(usesCatalog ? w.catalogs.map((c) => [c.id, c.name]) : []);
  const sign = f.sortDirection === "ascending" ? 1 : -1;
  const matching = new Set<string>();
  if (term) {
    for (const entry of w.entries) {
      if (!entry.voided && entry.serviceId && entry.body.toLowerCase().includes(term)) matching.add(entry.serviceId);
    }
  }
  const counts = Object.fromEntries(columnFilterKeys.map(key =>
    [key, { total: 0, byValue: new Map<string, number>() }])) as Record<ColumnFilter, FilterCounts>;
  const managed = new Set(w.planAccess?.services);
  const matched: { service: Service; name: string; value: string | number }[] = [];
  for (const s of w.services) {
    const st = students.get(s.studentId);
    if (!st || s.serviceType === "teaching" || !serviceGroups(s, admissions, managed).includes(f.phase)) continue;
    if (term && !st.name.toLowerCase().includes(term) && !matching.has(s.id)) continue;
    const values = {
      status: [s.status || missingFilterValue], intake: distinctFilterValues(s.targets),
      project: distinctFilterValues(s.projects), teacher: [s.teacher || missingFilterValue],
      manager: [st.manager || missingFilterValue], progress: [s.progress || missingFilterValue],
      channel: [s.channel || missingFilterValue], risk: [s.risk || missingFilterValue],
      location: [st.location || missingFilterValue],
      closure: [(f.phase === "completed" ? currentClosure(s)?.kind : "") || missingFilterValue],
    };
    const mismatches = columnFilterKeys.filter(key => f[key] && !values[key].includes(f[key]));
    if (mismatches.length > 1) continue;
    // Each column offers the alternatives that satisfy all the other active filters.
    for (const key of mismatches.length ? mismatches : columnFilterKeys) {
      const count = counts[key];
      count.total++;
      for (const value of values[key]) count.byValue.set(value, (count.byValue.get(value) ?? 0) + 1);
    }
    if (!mismatches.length) matched.push({ service: s, name: st.name, value: sortValue(f.sort, s, st, names, latest) });
  }
  matched.sort((a, b) => compareValues(a.value, b.value, sign) || compareStudentNames(a.name, b.name) || a.service.id.localeCompare(b.service.id));
  return { rows: matched.map(({ service }) => service), counts };
}

export function serviceRows(w: Workspace, filters: Filters, admissions = admissionsByService(w.applications)): Service[] {
  return workbenchList(w, filters, admissions).rows;
}
