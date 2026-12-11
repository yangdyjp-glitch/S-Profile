import type { Account, Service } from "./model";
import { activeWhere, bump, expect, one, record, type Input } from "./store";
import { isCrmTail, isManualTail, manualTailLabels, type CrmTailState } from "./tail-payment";
import { Problem } from "./validation";

export async function crmTailStates(db: D1Database, enabled: boolean, serviceId?: string) {
  if (!enabled) return {};
  try {
    const stmt = db.prepare(`SELECT service_id,state FROM crm.profile_service_tail_payments
      WHERE service_id IN (SELECT id FROM services ${activeWhere("services")})` + (serviceId ? " AND service_id=?" : ""));
    const rows = await (serviceId ? stmt.bind(serviceId) : stmt).all<{service_id: string; state: string}>();
    return Object.fromEntries(rows.results.map(row => [row.service_id, isCrmTail(row.state) ? row.state : "review"])) as Record<string, CrmTailState>;
  } catch {
    throw new Problem(503, "CRM 尾款暂时无法核对，请稍后刷新", "tailPayment");
  }
}

export async function editManualTail(db: D1Database, actor: Account, id: string, input: Input, enabled: boolean) {
  const old = await one<Service>(db, "services", id);
  expect(old, input.expectedVersion);
  const value = input.state;
  if (value !== "" && !isManualTail(value)) throw new Problem(422, "请选择有效的尾款状态", "tailPayment");
  const crm = await crmTailStates(db, enabled, id);
  if (Object.hasOwn(crm, id)) throw new Problem(409, "这份服务的尾款由 CRM 同步，请在 CRM 核对", "tailPayment");
  const next = bump(old);
  if (value) next.tailPayment = value;
  else delete next.tailPayment;
  return { sql: record(db, "services", old, next, actor, "登记尾款 · " + (value ? manualTailLabels[value] : "待核对"), old.studentId, id),
    result: { id, serviceId: id } };
}
