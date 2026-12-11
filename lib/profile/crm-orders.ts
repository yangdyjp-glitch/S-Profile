import type { Catalog } from "./model";
import { fail, Problem, string } from "./validation";

export interface CrmOrder {
  order_no: string;
  student_name: string;
  product: string;
  category: string;
  channel: string;
  signed_day: string;
  service_ids: string[];
  teaching_units?: number | null;
}
export const crmOrderCategories = { application: "申请", teaching: "授课" } as const;
export type CrmServiceType = keyof typeof crmOrderCategories;
const channelNames: Record<string, string> = {
  "行知学园（日本）": "东京行知", "行知学园（上海）": "上海行知", "上海灏陆": "上海行知",
  "一嘉一 · 昭延（南宁）": "广西昭延", "一嘉一 · 言叶桥（深圳）": "深圳言叶桥",
};
export function orderChannel(order: CrmOrder, catalogs: Catalog[]) {
  const name = channelNames[order.channel] ?? order.channel;
  return catalogs.find(c => c.kind === "channel" && c.active && !c.deleted && c.name === name)?.id || "";
}
export function studentNameKey(value: string) {
  return value.normalize("NFKC").replace(/\([^()]*\)\s*$/, "").replace(/\s/g, "").toLowerCase();
}
export async function hasActiveCrmAccount(db: D1Database, crmLocalId?: string) {
  if (!crmLocalId || !/^[1-9]\d*$/.test(crmLocalId)) return false;
  try {
    return await db.prepare("SELECT crm.profile_account_active(?) AS active")
      .bind(crmLocalId).first<boolean>("active") === true;
  } catch {
    throw new Problem(503, "暂时无法核对 CRM 权限，请稍后重试");
  }
}
export async function crmOrders(db: D1Database, no?: string, available?: CrmServiceType) {
  try {
    const filters: string[] = [], params: string[] = [];
    if (no) {
      filters.push("order_no=?");
      params.push(no);
    }
    if (available) {
      filters.push("category=? AND cardinality(service_ids)=0");
      params.push(crmOrderCategories[available]);
    }
    const where = filters.length ? " WHERE " + filters.join(" AND ") : "";
    const stmt = db.prepare("SELECT * FROM crm.profile_sync_orders" + where + " ORDER BY signed_day DESC, order_no DESC");
    return (await (params.length ? stmt.bind(...params) : stmt).all<CrmOrder>()).results;
  } catch { throw new Problem(503, "CRM 签约单暂不可用，请稍后刷新"); }
}
export async function syncOrder(db: D1Database, orderNo: unknown) {
  const no = string(orderNo);
  if (!no) fail("crmOrderNo", "请选择 CRM 订单");
  const [order] = await crmOrders(db, no);
  if (!order) fail("crmOrderNo", "订单已关闭同步或不存在");
  return order;
}
export function attachCrmOrder(db: D1Database, order: CrmOrder, serviceId: string, teacher: string, mode: "link" | "create" | CrmServiceType) {
  const no = order.order_no;
  const creating = mode !== "link";
  if (creating && order.service_ids.length) fail("crmOrderNo", "订单已有关联服务，请刷新查看");
  if (mode === "teaching" || mode === "application") {
    const category = crmOrderCategories[mode];
    if (order.category !== category) fail("crmOrderNo", "请刷新订单并重新选择" + category + "类订单");
    // Recheck the category in the same transaction that creates the service and locks the order.
    return db.prepare(`SELECT crm.attach_profile_service(
      (SELECT order_no FROM crm.profile_sync_orders WHERE order_no=? AND category=?),?,?,?)`).bind(no, category, serviceId, true, teacher);
  }
  return db.prepare("SELECT crm.attach_profile_service(?,?,?,?)").bind(no, serviceId, creating, teacher);
}
