import { catalogOptionLabel, identity, isYearMonth, languageStatus, type Catalog, type Service, type Student } from "./model.ts";

export const studentColumns = [
  ["name", "学生姓名"],
  ["orderMonth", "首次签单"],
  ["institutionName", "签约机构"],
  ["location", "所在地"],
  ["language", "语言情况"],
  ["managerName", "学管"],
  ["serviceCount", "服务数"],
  ["updatedAt", "更新"],
] as const;

export type StudentSort = {
  field: (typeof studentColumns)[number][0];
  direction: "ascending" | "descending";
};
export const studentNameOrder: StudentSort = { field: "name", direction: "ascending" };
export type StudentListRow = Pick<Student, "id" | "name" | "orderMonth" | "location" | "updatedAt"> & {
  student: Student;
  services: Service[];
  institutionIds: ReadonlySet<string>;
  institutionName: string;
  language: string;
  managerName: string;
  serviceCount: number;
};

export const compareStudentNames = new Intl.Collator("zh-CN").compare;
const compareText = new Intl.Collator("zh-CN", { numeric: true }).compare;
const servicePriority = { progress: 0, applying: 0, paused: 1, completed: 2 };
export function archiveServiceOrder(a: Service, b: Service) {
  return servicePriority[a.phase] - servicePriority[b.phase] || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
}
export function firstArchiveService(services: Service[]) {
  return services.reduce<Service | undefined>((best, s) => !best || archiveServiceOrder(s, best) < 0 ? s : best, undefined);
}

function lastArchiveUpdate(student: Student, services: Service[]) {
  let last = Date.parse(student.updatedAt);
  for (const service of services) {
    const time = Date.parse(service.updatedAt);
    if (Number.isFinite(time) && (!Number.isFinite(last) || time > last)) last = time;
  }
  // Fixed-width UTC timestamps also sort chronologically across source offsets.
  return Number.isFinite(last) ? new Date(last).toISOString() : "";
}

export function studentArchiveData(archives: Student[], services: Service[], catalogs: Catalog[], selectedInstitution = "") {
  const managers = new Map(catalogs.filter(c => c.kind === "manager").map(c => [c.id, c.name]));
  const channels = new Map(catalogs.filter(c => c.kind === "channel").map(c => [c.id, c]));
  const byStudent = new Map<string, { services: Service[]; institutions: Set<string> }>();
  for (const service of services) {
    let group = byStudent.get(service.studentId);
    if (!group) {
      group = { services: [], institutions: new Set() };
      byStudent.set(service.studentId, group);
    }
    group.services.push(service);
    if (channels.has(service.channel)) group.institutions.add(service.channel);
  }
  const used = new Set<string>();
  const students: StudentListRow[] = archives.map(student => {
    const group = byStudent.get(student.id);
    const linked = group?.services ?? [];
    const institutionIds = group?.institutions ?? new Set<string>(
      student.pendingInstitution && channels.has(student.pendingInstitution) ? [student.pendingInstitution] : []);
    const labels = Array.from(institutionIds, id => {
      used.add(id);
      return catalogOptionLabel(channels.get(id)!);
    }).sort(compareStudentNames);
    return {
      student, services: linked, updatedAt: lastArchiveUpdate(student, linked),
      id: student.id, name: student.name, orderMonth: student.orderMonth || "", location: student.location || "",
      institutionIds, institutionName: labels.join("、"), language: languageStatus(student, ""),
      managerName: managers.get(student.manager) ?? "", serviceCount: linked.length,
    };
  });
  const institutionNames = new Map([...channels.values()].filter(c => !c.deleted || used.has(c.id) || c.id === selectedInstitution)
    .sort((a, b) => compareStudentNames(a.name, b.name) || a.id.localeCompare(b.id)).map(c => [c.id, catalogOptionLabel(c)]));
  return { students, institutionNames };
}

const searchName = (name: string) => identity(name.normalize("NFKC")).toLowerCase();
export function studentSearchIndex(students: Student[], services: Service[]) {
  const names = students.map(student => ({ student, name: searchName(student.name) }));
  const byStudent = new Map<string, Service[]>();
  for (const service of services) {
    const list = byStudent.get(service.studentId);
    if (list) list.push(service);
    else byStudent.set(service.studentId, [service]);
  }
  for (const list of byStudent.values()) if (list.length > 1)
    list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  return { names, byStudent };
}
export function searchStudentIndex({ names, byStudent }: ReturnType<typeof studentSearchIndex>, query: string) {
  const term = searchName(query);
  const results: { student: Student; service?: Service }[] = [];
  if (!term) return results;

  const matches = names.filter(({ name }) => name.includes(term));
  const rank = (name: string) => name === term ? 0 : name.startsWith(term) ? 1 : 2;
  matches.sort((a, b) => rank(a.name) - rank(b.name) || compareStudentNames(a.name, b.name)
    || a.student.id.localeCompare(b.student.id));
  for (const { student } of matches) {
    const linked = byStudent.get(student.id) || [];
    if (!linked.length) results.push({ student });
    for (const service of linked) results.push({ student, service });
  }
  return results;
}
export function findStudentServices(students: Student[], services: Service[], query: string) {
  return searchStudentIndex(studentSearchIndex(students, services), query);
}

export const missingOrderMonth = "none";
export const missingInstitution = "none";
export function institutionFilterLabel(value: string, names: ReadonlyMap<string, string>) {
  if (!value) return "全部";
  return value === missingInstitution ? "机构待补" : names.get(value) || "机构名称待核";
}
export function orderPeriodLabel(period: string) {
  if (!period) return "全部";
  if (period === missingOrderMonth) return "签单年月待补";
  const [year, month] = period.split("-");
  return month ? year + "年" + Number(month) + "月" : year + "年全年";
}

export function studentList(
  students: StudentListRow[], term: string, entryMatches: ReadonlySet<string>, sort: StudentSort | null,
  orderPeriod = "", institution = "",
) {
  const nameMatches = (row: StudentListRow) => row.name.toLowerCase().includes(term);
  const rows: StudentListRow[] = [], years = new Set<string>();
  const counts = new Map<string, number>(), institutionCounts = new Map<string, number>();
  const count = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
  for (const row of students) {
    const month = isYearMonth(row.orderMonth) ? row.orderMonth : missingOrderMonth;
    const year = month === missingOrderMonth ? "" : month.slice(0, 4);
    if (term && !nameMatches(row) && !entryMatches.has(row.id)) continue;
    const matchesPeriod = !orderPeriod || orderPeriod === month || orderPeriod === year;
    const matchesInstitution = !institution || (institution === missingInstitution
      ? row.institutionIds.size === 0 : row.institutionIds.has(institution));
    if (matchesInstitution) {
      count(counts, "");
      if (year) {
        years.add(year);
        count(counts, year);
      }
      count(counts, month);
    }
    if (matchesPeriod) {
      count(institutionCounts, "");
      if (row.institutionIds.size) for (const id of row.institutionIds) count(institutionCounts, id);
      else count(institutionCounts, missingInstitution);
    }
    if (matchesPeriod && matchesInstitution) rows.push(row);
  }
  const { field, direction } = sort ?? studentNameOrder;
  const compare = field === "name" ? compareStudentNames : compareText;
  const sign = direction === "ascending" ? 1 : -1;
  rows.sort((a, b) => {
    if (!sort && term) {
      const byRelevance = Number(nameMatches(b)) - Number(nameMatches(a));
      if (byRelevance) return byRelevance;
    }
    const left = a[field], right = b[field];
    if ((left === "") !== (right === "")) return left === "" ? 1 : -1;
    const byField = typeof left === "number" && typeof right === "number"
      ? left - right
      : compare(String(left), String(right));
    return sign * byField || compareStudentNames(a.name, b.name) || a.id.localeCompare(b.id);
  });
  return { rows, years: [...years].sort().reverse(), counts, institutionCounts };
}
