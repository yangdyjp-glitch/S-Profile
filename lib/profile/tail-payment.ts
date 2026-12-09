export const manualTailLabels = { none: "无尾款", pending: "有尾款 · 待确认回收", received: "尾款已回收" } as const;
export type ManualTailState = keyof typeof manualTailLabels;
export type CrmTailState = ManualTailState | "review" | "stopped";
export type TailEvent = "admitted" | "closed";
export type TailSnapshot = { states: Record<string, CrmTailState> } | "unavailable" | null;
export const tailLabels = {
  ...manualTailLabels, review: "尾款需核对", stopped: "订单已终止", unknown: "尾款待核对",
  unavailable: "尾款暂未核实", loading: "正在核对尾款…",
} as const;
export const isManualTail = (value: unknown): value is ManualTailState => typeof value === "string" && Object.hasOwn(manualTailLabels, value);
export const isCrmTail = (value: unknown): value is CrmTailState => isManualTail(value) || value === "review" || value === "stopped";

export function tailInfo(service: { id: string; tailPayment?: ManualTailState }, snapshot: TailSnapshot) {
  if (snapshot === null) return { state: "loading", source: "loading" } as const;
  if (snapshot === "unavailable") return { state: "unavailable", source: "unavailable" } as const;
  const crm = snapshot.states[service.id];
  if (isCrmTail(crm)) return { state: crm, source: "crm" } as const;
  if (isManualTail(service.tailPayment)) return { state: service.tailPayment, source: "manual" } as const;
  return { state: "unknown", source: "unlinked" } as const;
}
export type TailInfo = ReturnType<typeof tailInfo>;
export function tailMessage(info: TailInfo, refund = false) {
  switch (info.state) {
    case "none": return "这份服务没有单列尾款。";
    case "received": return info.source === "crm" ? "CRM 已确认尾款到账，无需重复催收。" : "这份服务已手工登记尾款回收。";
    case "pending": return refund ? "该服务按退款结单，请核对尾款是否已回收及退款记录，避免重复催收。"
      : info.source === "crm" ? "请核对尾款是否已经回收。款项到账后，请在 CRM 确认收款。" : "请核对尾款是否已经回收。确认后可更新本服务的尾款记录。";
    case "review": return "关联订单的收款资料需要核对，请确认有无尾款及实际回收情况。";
    case "stopped": return "关联订单已退款或取消，请先核对终止记录，避免继续催收。";
    case "unknown": return "未找到已关联并开启同步的 CRM 订单。请核对合同，可在本服务手工登记尾款。";
    case "unavailable": return "暂时无法读取 CRM，请稍后刷新核对。";
    case "loading": return "正在读取最新尾款状态。";
  }
}
