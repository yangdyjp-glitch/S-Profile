import type { Catalog } from "./model";
import { fail, Problem, string } from "./validation";

export interface CrmOrder {
  order_no: string;
  student_name: string;
  product: string;
  category: string;
  channel: string;
  channel_no?: string | null;
  acquisition_id?: string | null;
  channel_issue?: string | null;
  signed_day: string;
  service_ids: string[];
  teaching_units?: number | null;
  service_hints?: string[];
  order_id?: number;
  order_status?: string;
  reason?: string;
  channel_states?: Record<string,{manual:boolean;issue:string;target?:string;pending:boolean;version:number}>;
}
export function orderIdentity(o: CrmOrder) {
  return JSON.stringify([o.student_name,o.product,o.channel,o.channel_no,o.signed_day,o.teaching_units,o.service_ids,o.order_status,o.acquisition_id,o.channel_issue]);
}
export function closedOrder(order: CrmOrder) {
  return order.order_status === "REFUNDED" || order.order_status === "CANCELLED";
}
export type OrderTab = "all" | "pending" | "linked" | "review";
export type OrderPage = {
  items: CrmOrder[]; counts: Record<OrderTab, number>; links: Record<string,number>; version: string;
};
// Keep the scope, page, link counts and revision in one PostgreSQL snapshot.
export async function crmOrderPage(db: D1Database, query: URLSearchParams, no?: string, states:object={}) {
  const tab = query.get("tab") || "all", page = Number(query.get("page"));
  if (!["all","pending","linked","review"].includes(tab) || !Number.isSafeInteger(page) || page < 1 || page > 1000000)
    throw new Problem(422, "订单分页或筛选条件无效");
  try {
    const result = await db.prepare(`WITH orders AS MATERIALIZED (
      SELECT o.*,to_jsonb(o)->>'order_status' AS state,
        (SELECT jsonb_object_agg(sid,flags->sid) FROM unnest(o.service_ids) sid
          WHERE flags->sid IS NOT NULL) AS channel_states
      FROM crm.profile_sync_orders o CROSS JOIN (SELECT ?::jsonb AS flags) input
    ), links AS (
      SELECT sid,count(*) AS n FROM orders CROSS JOIN LATERAL unnest(service_ids) sid GROUP BY sid
    ), filtered AS (
      SELECT o.*, CASE
        WHEN state='REFUNDED' THEN '已退款' WHEN state='CANCELLED' THEN '已取消'
        WHEN EXISTS (SELECT 1 FROM unnest(service_ids) sid WHERE NOT EXISTS
          (SELECT 1 FROM crm_service_directory d WHERE d.service_id=sid)) THEN '关联服务不可见'
        WHEN to_jsonb(o)->>'channel_issue' IS NOT NULL THEN to_jsonb(o)->>'channel_issue'
        WHEN EXISTS (SELECT 1 FROM jsonb_each(channel_states) WHERE value->>'issue'<>'')
          THEN (SELECT string_agg(DISTINCT value->>'issue','、') FROM jsonb_each(channel_states) WHERE value->>'issue'<>'')
        WHEN cardinality(service_ids)>1 THEN '一单多服务'
        WHEN EXISTS (SELECT 1 FROM links WHERE sid=ANY(service_ids) AND n>1) THEN '组合订单'
        ELSE '' END AS reason
      FROM orders o WHERE (?::text='' OR order_no=?) AND
        strpos(lower(concat_ws(' ',order_no,student_name,product)), lower(?::text))>0
    ), classified AS (
      SELECT *, CASE WHEN reason<>'' THEN 'review' WHEN cardinality(service_ids)=0 THEN 'pending' ELSE 'linked' END AS bucket
      FROM filtered
    ), visible AS (
      SELECT * FROM classified WHERE (?::text='all' OR bucket=?)
      ORDER BY CASE WHEN ?::text='pending' THEN signed_day END ASC, signed_day DESC, order_no DESC
      LIMIT 24 OFFSET ?
    ), payload AS (
      SELECT jsonb_build_object(
        'items',coalesce((SELECT jsonb_agg(to_jsonb(v)-'state'-'bucket' ORDER BY
            CASE WHEN ?::text='pending' THEN signed_day END ASC, signed_day DESC,order_no DESC) FROM visible v),'[]'),
        'links',coalesce((SELECT jsonb_object_agg(sid,n) FROM links JOIN crm_service_directory d ON d.service_id=sid
          WHERE EXISTS (SELECT 1 FROM visible v WHERE
            lower(regexp_replace(regexp_replace(normalize(v.student_name,NFKC),'[(][^()]*[)][[:space:]]*$',''),'[[:space:]]+','','g'))
            = lower(regexp_replace(regexp_replace(normalize(d.student_name,NFKC),'[(][^()]*[)][[:space:]]*$',''),'[[:space:]]+','','g')))
          OR EXISTS (
            SELECT 1 FROM orders o JOIN visible v ON v.student_name=o.student_name WHERE sid=ANY(o.service_ids)
          )),'{}'),
        'counts',jsonb_build_object('all',count(*),'pending',count(*) FILTER (WHERE bucket='pending'),
          'linked',count(*) FILTER (WHERE bucket='linked'),'review',count(*) FILTER (WHERE bucket='review'))) AS data
      FROM classified
    ), versioned AS (SELECT data,md5(data::text) AS version FROM payload)
    SELECT version,CASE WHEN version=? THEN NULL ELSE data END AS data FROM versioned`)
      .bind(JSON.stringify(states),no || "", no || "", (query.get("q") || "").trim(),tab,tab,tab,(page-1)*24,tab,query.get("known") || "")
      .first<{ version: string; data: Omit<OrderPage,"version"> | null }>();
    if (!result) throw Error();
    return result.data ? { ...result.data, version:result.version } : { unchanged:true, version:result.version };
  } catch { throw new Problem(503, "CRM 签约单暂不可用，请稍后刷新"); }
}
export const crmOrderCategories = { application: "申请", teaching: "授课" } as const;
export type CrmServiceType = keyof typeof crmOrderCategories;
export const channelNames: Record<string, string> = {
  "行知学园（日本）": "东京行知", "行知学园（上海）": "上海行知", "上海灏陆": "上海行知",
  "一嘉一 · 昭延（南宁）": "广西昭延", "一嘉一 · 言叶桥（深圳）": "深圳言叶桥",
};
export function orderChannel(order: CrmOrder, catalogs: Catalog[]) {
  if (order.channel_issue || closedOrder(order)) return "";
  if (order.acquisition_id) {
    const rows = catalogs.filter(c => c.kind === "channel" && !c.deleted);
    const match = rows.find(c => c.crmAcquisitionId === order.acquisition_id)
      ?? rows.find(c => !c.crmAcquisitionId && !c.crmChannelNo && c.name === order.channel);
    return match?.active ? match.id : "";
  }
  if (order.channel_no) {
    const bound = catalogs.find(c => c.kind === "channel" && c.crmChannelNo === order.channel_no && !c.deleted);
    return bound?.active ? bound.id : "";
  }
  // Self-acquisition channels have no third-party number. Older projections had no such field.
  if (order.channel_no === null || !order.channel) return "";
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
      filters.push("category=? AND cardinality(service_ids)=0 AND coalesce(to_jsonb(profile_sync_orders)->>'order_status','') NOT IN ('REFUNDED','CANCELLED')");
      params.push(crmOrderCategories[available]);
    }
    const where = filters.length ? " WHERE " + filters.join(" AND ") : "";
    const stmt = db.prepare("SELECT * FROM crm.profile_sync_orders" + where + " ORDER BY signed_day DESC, order_no DESC");
    const rows = (await (params.length ? stmt.bind(...params) : stmt).all<CrmOrder>()).results;
    if (available) for (const row of rows) delete row.service_hints;
    return rows;
  } catch { throw new Problem(503, "CRM 签约单暂不可用，请稍后刷新"); }
}
export async function syncOrder(db: D1Database, orderNo: unknown) {
  const no = string(orderNo);
  if (!no) fail("crmOrderNo", "请选择 CRM 订单");
  const [order] = await crmOrders(db, no);
  if (!order) fail("crmOrderNo", "订单已关闭同步或不存在");
  if (closedOrder(order)) fail("crmOrderNo","订单已退款或已取消，请刷新订单");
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
