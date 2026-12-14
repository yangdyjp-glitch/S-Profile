import type { Workspace } from "./model.ts";
import { booked, performanceStatus, rewardRoles, settledWithoutMonth, type PerformanceStatus } from "./performance.ts";

const byName = new Intl.Collator("zh-CN").compare;
const order: Record<PerformanceStatus, number> = { pending: 0, legacy: 1, included: 2, settled: 3, partial: 4, excluded: 5, ongoing: 6 };
export function payrollRows(w: Workspace) {
  const students = new Map(w.students.map(s => [s.id, s])), names = new Map(w.catalogs.map(c => [c.id, c.name]));
  return w.services.filter(s => s.serviceType !== "teaching").flatMap(service => {
    const status = performanceStatus(service);
    if (status === "ongoing") return [];
    const student = students.get(service.studentId), studentName = student?.name || "姓名待补";
    const rewards = rewardRoles.map(role => {
      const saved = service.rewards[role], assigned = role === "teacher" ? service.teacher : student?.manager;
      const undated = settledWithoutMonth(service, role), registered = booked(saved);
      const recipient = saved?.recipient || (undated ? "" : assigned || "");
      return { role, recipient, name: names.get(recipient) || "", registered, undated,
        otherAssignee: recipient !== (assigned || "") ? names.get(assigned || "") || "待分配" : "",
        // null is an explicit non-award. An empty string denotes an unknown or pending month.
        month: registered ? saved.month : undated ? "" : ["excluded", "partial", "settled"].includes(status) ? null : "" };
    });
    return [{ service, status, studentName, projects: service.projects.map(id => names.get(id) || "项目待补").join("、"), rewards }];
  }).sort((a, b) => order[a.status] - order[b.status] || byName(a.studentName, b.studentName) || a.service.id.localeCompare(b.service.id));
}

// A period can be all records, an unregistered month (""), YYYY or YYYY-MM.
export function payrollList(all: ReturnType<typeof payrollRows>, search: string, status: string, period: string) {
  const term = search.trim().toLowerCase();
  const yearCounts = new Map<string, number>(), monthCounts = new Map<string, number>(), statusCounts = new Map<string, number>();
  const count = (map: Map<string, number>, key: string) => map.set(key, (map.get(key) ?? 0) + 1);
  const rows = all.flatMap(row => {
    const studentMatches = row.studentName.toLowerCase().includes(term);
    // Teacher and manager can be paid in different months for the same service.
    const years = new Set<string>(), months = new Set<string>();
    const rewards = row.rewards.map(reward => {
      const nameMatches = studentMatches || reward.name.toLowerCase().includes(term);
      const year = reward.registered ? reward.month?.slice(0, 4) : undefined;
      if (nameMatches) {
        months.add("all");
        if (reward.month !== null && !reward.undated) months.add(reward.month);
        if (year) years.add(year);
      }
      return { ...reward, matches: nameMatches && (period === "all" || year === period || (!reward.undated && reward.month === period)) };
    });
    const matchesStatus = !status || row.status === status;
    if (matchesStatus) {
      for (const year of years) count(yearCounts, year);
      for (const month of months) count(monthCounts, month);
    }
    if (!rewards.some(reward => reward.matches)) return [];
    count(statusCounts, ""); count(statusCounts, row.status);
    return matchesStatus ? [{ ...row, rewards }] : [];
  });
  const summary = rewardRoles.map(role => {
    const people = new Map<string, { name: string; count: number }>();
    if (period && period !== "all") for (const row of rows) {
      const reward = row.rewards.find(r => r.role === role && r.matches && r.registered);
      if (!reward) continue;
      const person = people.get(reward.recipient) ?? { name: reward.name || "名称待核", count: 0 };
      person.count++; people.set(reward.recipient, person);
    }
    return { role, people: [...people.entries()].sort(([, a], [, b]) => byName(a.name, b.name)) };
  });
  return { rows, yearCounts, monthCounts, statusCounts, summary };
}
