import type { Catalog } from "./model";
import type { Input } from "./store";
import { fail, Problem, string } from "./validation";

export interface CrmOrder {
  order_no: string;
  student_name: string;
  product: string;
  category: string;
  channel: string;
  signed_day: string;
  service_ids: string[];
}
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
export async function canViewCrmOrders(db: D1Database, crmLocalId?: string) {
  if (!crmLocalId || !/^[1-9]\d*$/.test(crmLocalId)) return false;
  try {
    return await db.prepare("SELECT crm.profile_account_active(?) AS active")
      .bind(crmLocalId).first<boolean>("active") === true;
  } catch {
    throw new Problem(503, "暂时无法核对 CRM 权限，请稍后重试");
  }
}
export async function crmOrders(db: D1Database, no?: string) {
  try {
    const q = no ? " WHERE order_no=?" : " ORDER BY signed_day DESC, order_no DESC";
    const stmt = db.prepare("SELECT * FROM crm.profile_sync_orders" + q);
    return (await (no ? stmt.bind(no) : stmt).all<CrmOrder>()).results;
  } catch { throw new Problem(503, "CRM 签约单暂不可用，请稍后刷新"); }
}
export async function attachCrmOrder(db: D1Database, input: Input, serviceId: string, teacher: string, creating: boolean) {
  const no = string(input.crmOrderNo);
  const [order] = await crmOrders(db, no);
  if (!order) fail("crmOrderNo", "订单已关闭同步或不存在");
  if (creating && order.service_ids.length) fail("crmOrderNo", "订单已有关联服务，请刷新查看");
  return db.prepare("SELECT crm.attach_profile_service(?,?,?,?)").bind(no, serviceId, creating, teacher);
}
