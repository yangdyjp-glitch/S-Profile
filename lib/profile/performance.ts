import { isYearMonth, tokyoDay, type Reward, type Service } from "./model.ts";

export const rewardRoles = ["teacher", "manager"] as const;
export type RewardRole = (typeof rewardRoles)[number];
export const performanceLabels = {
  pending: "绩效待确认", legacy: "历史待核对", included: "已计入工资", partial: "部分计入工资",
  excluded: "不计绩效", ongoing: "服务未结束",
} as const;
export type PerformanceStatus = keyof typeof performanceLabels;
export const handlingMonth = (now = new Date()) => tokyoDay(now).slice(0, 7);
export function booked(reward?: Reward): reward is Reward & { confirmed: true } {
  return !!reward?.confirmed && !!reward.recipient && isYearMonth(reward.month);
}
export function performanceStatus(s: Service): PerformanceStatus {
  const recorded = rewardRoles.filter(role => booked(s.rewards[role])).length;
  if (recorded === rewardRoles.length) return "included";
  if (s.performance?.status === "excluded" || s.performance?.status === "included") return recorded ? "partial" : "excluded";
  if (s.phase === "completed" && s.performance?.status === "pending") return "pending";
  if (s.phase === "completed" || rewardRoles.some(role => !!s.rewards[role])) return "legacy";
  return "ongoing";
}
export function performanceText(s: Service) {
  const status = performanceStatus(s);
  if (status === "included" || status === "partial") {
    const months = [...new Set(rewardRoles.flatMap(role => booked(s.rewards[role]) ? [s.rewards[role]!.month] : []))];
    if (months.length === 1) return (status === "partial" ? "部分计入 " : "已计入 ") + months[0] + " 工资";
  }
  return performanceLabels[status];
}
export function startPerformanceReview(s: Service, endedAt: string) {
  const status = performanceStatus(s);
  if (status !== "included" && status !== "excluded" && status !== "partial")
    s.performance = { status: "pending", endedAt };
}
