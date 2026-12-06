import {
  choices,
  currentClosure,
  phases,
  type Application,
  type Service,
  type Student,
  type Workspace,
} from "./model";
import { compareStudentNames, type StudentSort } from "./student-list";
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

export const serviceSortLabels = {
  updated: "更新时间", name: "姓名", target: "目标时间", status: "学生状况",
  project: "合同项目", teacher: "教务", manager: "学管", progress: "申请进度",
} as const;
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
function sortValue(field: ServiceSortField, s: Service, student: Student, names: Map<string, string>): string | number {
  switch (field) {
    case "name": return student.name;
    case "status": return choiceRank(s.status, statuses);
    case "progress": return choiceRank(s.progress, choices.progress);
    case "target": return [...s.targets].sort().join(" / ");
    case "project": return s.projects.map((id) => names.get(id)).filter(Boolean).join("、");
    case "teacher": return names.get(s.teacher) || "";
    case "manager": return names.get(student.manager) || "";
    case "updated": {
      const time = Date.parse(s.updatedAt);
      return Number.isFinite(time) ? time : "";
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
export function serviceRows(w: Workspace, filters: Filters, admissions = admissionsByService(w.applications)): Service[] {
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
  return w.services
    .filter((s) => {
      const st = students.get(s.studentId);
      if (!st || s.serviceType === "teaching" || workbenchGroup(s, admissions) !== f.phase) return false;
      if (
        term &&
        !st.name.toLowerCase().includes(term) &&
        !matching.has(s.id)
      )
        return false;
      return (
        (!f.teacher || (s.teacher || "none") === f.teacher) &&
        (!f.manager || (st.manager || "none") === f.manager) &&
        (!f.channel || s.channel === f.channel) &&
        (!f.project || s.projects.includes(f.project)) &&
        (!f.status || s.status === f.status) &&
        (!f.risk || s.risk === f.risk) &&
        (!f.progress || s.progress === f.progress) &&
        (!f.intake || s.targets.includes(f.intake)) &&
        (!f.location || st.location === f.location) &&
        (!f.closure || currentClosure(s)?.kind === f.closure)
      );
    })
    .map((service) => {
      const student = students.get(service.studentId)!;
      return { service, name: student.name, value: sortValue(f.sort, service, student, names) };
    })
    .sort((a, b) => compareValues(a.value, b.value, sign) || compareStudentNames(a.name, b.name) || a.service.id.localeCompare(b.service.id))
    .map(({ service }) => service);
}
