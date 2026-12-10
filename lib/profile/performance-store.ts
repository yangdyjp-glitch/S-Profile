import { currentClosure, roles, type Account, type Catalog, type Service } from "./model";
import { booked, handlingMonth, performanceStatus, rewardRoles, settledWithoutMonth, unknownHistoricalRecipient } from "./performance";
import { fail, month, Problem, reference, stamp, string } from "./validation";
import type { Input } from "./store";

const object = (value: unknown): Input => value && typeof value === "object" && !Array.isArray(value) ? value as Input : {};

export function requirePerformanceSupervisor(actor: Account) {
  if (actor.role !== "admin" && actor.canConfirmPerformance !== true) throw new Problem(403, "只有教务主管或管理员可以确认或更正绩效", "academicSupervisor");
}

// Persist both roles and their decision as a single versioned service update.
export function handlePerformance(s: Service, list: Catalog[], input: Input, actor: Account, at = stamp()) {
  requirePerformanceSupervisor(actor);
  const status = performanceStatus(s), reason = string(input.reason);
  const endedAt = s.performance?.endedAt || currentClosure(s)?.at || "";
  const defaultMonth = handlingMonth(new Date(at));
  const decision = input.decision;
  const rewards = { ...s.rewards };
  if (decision === "adjust") {
    if (!reason) fail("reason", "请说明本次更正的原因");
    const changes = object(input.changes);
    let changed = false;
    for (const role of rewardRoles) {
      if (!Object.hasOwn(changes, role)) continue;
      const old = rewards[role], next = object(changes[role]);
      if (!old || (!booked(old) && !settledWithoutMonth(s, role))) fail(role, "只能更正已登记的绩效");
      const recipient = string(next.recipient), payroll = string(next.month);
      if (settledWithoutMonth(s, role) && !payroll) {
        if (!recipient && old.recipient) fail(role, "请保留或更正已有的奖励归属人");
      } else if (!recipient || !month(payroll)) fail(role, "请填写" + roles[role] + "的归属人和有效工资年月");
      if (recipient) reference(list, role, recipient, role, old.recipient);
      if (old.recipient === recipient && old.month === payroll) continue;
      rewards[role] = { recipient, month: payroll, confirmed: true };
      changed = true;
    }
    if (!changed) fail("changes", "没有需要保存的绩效更改");
    s.rewards = rewards;
    // Partial legacy records stay in historical review even after a correction.
    s.performance = { ...(s.performance ?? { status: "legacy", endedAt }), adjustment: { at, by: actor.name, reason } };
    return "更正绩效 · " + reason;
  }
  if (decision === "settleUndated") {
    if (s.serviceType === "teaching" || s.phase !== "completed" || status !== "legacy")
      fail("decision", "只有已结束且待核对的历史申请服务可以这样登记");
    if (input.month !== undefined) fail("month", "无工资月的历史结算不能指定工资年月");
    const recipients = object(input.recipients);
    let newlySettled = false;
    for (const role of rewardRoles) {
      const old = rewards[role];
      if (booked(old)) continue;
      const value = recipients[role];
      if (value === null) {
        if (old?.confirmed) fail(role, "原记录已有奖励归属，请核对后保留");
        delete rewards[role];
        continue;
      }
      if (typeof value !== "string" || !value.trim()) fail(role, "请选择" + roles[role] + "的原奖励归属");
      const recipient = value === unknownHistoricalRecipient ? "" : string(value);
      if (recipient) reference(list, role, recipient, role, old?.recipient);
      else if (old?.recipient) fail(role, "已有奖励归属人，不能改为姓名未登记");
      rewards[role] = { recipient, month: "", confirmed: true };
      newlySettled = true;
    }
    if (!newlySettled) fail("decision", "请至少登记一项已结但不填写工资月的奖励");
    s.rewards = rewards;
    s.performance = { status: "settled", endedAt, handledAt: at, handledBy: actor.name, reason };
    return "登记绩效已结（不登记工资月）" + (reason ? " · " + reason : "");
  }
  if (decision !== "include" && decision !== "exclude") fail("decision", "请选择绩效办理方式");
  if (s.phase !== "completed") fail("phase", "这份服务尚未结束，办理结案后才能确认绩效");
  if (status === "settled") fail("decision", "这份服务的历史绩效已结，如需补充归属或工资月请使用更正绩效");
  if (status === "included") fail("decision", "这份服务的绩效已经登记，如需调月请使用更正");
  if (status === "excluded" || status === "partial") {
    if (decision === "exclude") fail("decision", "这份服务已经处理");
    if (!reason) fail("reason", "请说明重新计入绩效的原因");
  }
  if (decision === "include") {
    // An untouched default is resolved at submission, including across Tokyo midnight.
    const payroll = input.month === undefined ? defaultMonth : string(input.month);
    if (!month(payroll)) fail("month", "请填写有效的工资年月");
    if (payroll !== defaultMonth && !reason) fail("reason", "请说明调整工资月的原因");
    const recipients = object(input.recipients);
    for (const role of rewardRoles) {
      if (booked(rewards[role])) continue; // Never replace a previously recorded month while completing the other role.
      if (recipients[role] === null) continue; // This role was explicitly marked ineligible in the joint confirmation.
      const recipient = string(recipients[role]);
      if (!recipient) fail(role, "请选择" + roles[role] + "奖励归属人");
      reference(list, role, recipient, role, rewards[role]?.recipient);
      rewards[role] = { recipient, month: payroll, confirmed: true };
    }
    if (!rewardRoles.some(role => booked(rewards[role]))) fail("decision", "两方均不计绩效时，请选择「不计绩效」");
    if (status === "partial" && !rewardRoles.some(role => !booked(s.rewards[role]) && booked(rewards[role])))
      fail("recipients", "未新增计入绩效的归属人");
    s.rewards = rewards;
  }
  s.performance = { status: decision === "include" ? "included" : "excluded", endedAt,
    handledAt: at, handledBy: actor.name, defaultMonth, reason };
  return (decision === "include" ? "确认计入绩效" : "确认未登记部分不计绩效") + (reason ? " · " + reason : "");
}
