import { identity, isYearMonth, type Service, type Student } from "./model.ts";

export const studentColumns = [
  ["name", "学生姓名"],
  ["orderMonth", "首次签单"],
  ["location", "所在地"],
  ["language", "语言情况"],
  ["managerName", "学管"],
  ["serviceCount", "服务数"],
] as const;

export type StudentSort = {
  field: (typeof studentColumns)[number][0];
  direction: "ascending" | "descending";
};
export const studentNameOrder: StudentSort = { field: "name", direction: "ascending" };
export type StudentListRow = Pick<Student, "id" | "name" | "orderMonth" | "location"> & {
  language: string;
  managerName: string;
  serviceCount: number;
};

export const compareStudentNames = new Intl.Collator("zh-CN").compare;
const compareText = new Intl.Collator("zh-CN", { numeric: true }).compare;

const searchName = (name: string) => identity(name.normalize("NFKC")).toLowerCase();
export function findStudentServices(students: Student[], services: Service[], query: string) {
  const term = searchName(query);
  const results: { student: Student; service?: Service }[] = [];
  if (!term) return results;

  const matches = students.map(student => ({ student, name: searchName(student.name) }))
    .filter(({ name }) => name.includes(term));
  const rank = (name: string) => name === term ? 0 : name.startsWith(term) ? 1 : 2;
  matches.sort((a, b) => rank(a.name) - rank(b.name) || compareStudentNames(a.name, b.name)
    || a.student.id.localeCompare(b.student.id));
  const byStudent = new Map(matches.map(({ student }) => [student.id, [] as Service[]]));
  for (const service of services) byStudent.get(service.studentId)?.push(service);
  for (const { student } of matches) {
    const linked = byStudent.get(student.id)!;
    linked.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
    if (!linked.length) results.push({ student });
    for (const service of linked) results.push({ student, service });
  }
  return results;
}

export const missingOrderMonth = "none";
export function orderPeriodLabel(period: string) {
  if (!period) return "全部";
  if (period === missingOrderMonth) return "签单年月待补";
  const [year, month] = period.split("-");
  return month ? year + "年" + Number(month) + "月" : year + "年全年";
}

export function studentList(
  students: StudentListRow[], term: string, entryMatches: ReadonlySet<string>, sort: StudentSort | null,
  orderPeriod = "",
) {
  const nameMatches = (row: StudentListRow) => row.name.toLowerCase().includes(term);
  const rows: StudentListRow[] = [], years = new Set<string>(), counts = new Map<string, number>();
  const count = (key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  // Keep the selected year available if the last matching archive is edited while this list is open.
  if (orderPeriod && orderPeriod !== missingOrderMonth) years.add(orderPeriod.slice(0, 4));
  for (const row of students) {
    const month = isYearMonth(row.orderMonth) ? row.orderMonth : missingOrderMonth;
    const year = month === missingOrderMonth ? "" : month.slice(0, 4);
    if (year) years.add(year);
    if (term && !nameMatches(row) && !entryMatches.has(row.id)) continue;
    count("");
    if (year) count(year);
    count(month);
    if (!orderPeriod || orderPeriod === month || orderPeriod === year) rows.push(row);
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
  return { rows, years: [...years].sort().reverse(), counts };
}
