"use client";
import { useEffect, useId, useState } from "react";
import { crmOrderCategories, studentNameKey, type CrmOrder, type CrmServiceType } from "../../lib/profile/crm-orders";
import { ErrorBox, Field, request, useSite } from "./ui";

export function useCrmOrderImport(studentId?: string) {
  const { w, canImportCrmOrders, close } = useSite();
  const [selection, setSelection] = useState<{ order?: CrmOrder; archiveChoice?: string } | null>(null);
  const active = selection !== null, order = selection?.order;
  const denied = active && !canImportCrmOrders;
  useEffect(() => { if (denied) close(); }, [denied, close]);

  const name = order ? studentNameKey(order.student_name) : "";
  const matches = name ? w.students.filter(s => studentNameKey(s.name) === name) : [];
  const archiveId = studentId || (matches.length === 1 ? matches[0].id : matches.find(s => s.id === selection?.archiveChoice)?.id) || "";
  const fixedName = studentId ? w.students.find(s => s.id === studentId)?.name ?? "" : undefined;
  return {
    active, allowed: canImportCrmOrders, denied, order, matches, archiveId, fixedName,
    ready: !!order && (matches.length < 2 || !!archiveId),
    start: () => setSelection(current => current ?? {}),
    stop: () => setSelection(null),
    choose: (order?: CrmOrder) => setSelection({ order }),
    chooseArchive: (archiveChoice: string) => setSelection(current => current && { ...current, archiveChoice }),
  };
}
type OrderImport = ReturnType<typeof useCrmOrderImport>;

export function CrmImportSource({ draft, busy }: { draft: OrderImport; busy: boolean }) {
  if (!draft.allowed) return null;
  return <div className="segmented" role="group" aria-label="学生信息来源">
    <button type="button" className={!draft.active ? "selected" : ""} aria-pressed={!draft.active}
      disabled={busy} onClick={draft.stop}>手动填写</button>
    <button type="button" className={draft.active ? "selected" : ""} aria-pressed={draft.active}
      disabled={busy} onClick={draft.start}>从 CRM 导入</button>
  </div>;
}

export function CrmImportFields({ type, draft, busy }: { type: CrmServiceType; draft: OrderImport; busy: boolean }) {
  const label = crmOrderCategories[type] + "订单";
  const fieldId = useId();
  const [orders, setOrders] = useState<CrmOrder[] | null>(null), [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true;
    request<CrmOrder[]>("crm-orders?available=" + type).then(rows => {
      if (current) setOrders(rows);
    }).catch(e => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [type, revision]);
  const rows = (orders ?? []).filter(o => draft.fixedName === undefined || studentNameKey(o.student_name) === studentNameKey(draft.fixedName));
  const loading = !orders && !error;
  function refresh() {
    draft.choose(undefined);
    setOrders(null);
    setError("");
    setRevision(v => v + 1);
  }
  return <>
    <div className="field wide-field">
      <div className="field-label"><label htmlFor={fieldId}>CRM {label} <b aria-hidden="true">*</b></label>
        <button type="button" className="btn mini" disabled={busy || loading} onClick={refresh}>刷新订单</button></div>
      <select id={fieldId} name="crmOrderNo" required disabled={busy || !rows.length} value={draft.order?.order_no ?? ""}
        onChange={e => draft.choose(rows.find(o => o.order_no === e.target.value))}>
        <option value="">{loading ? "正在读取订单…" : error ? "订单读取失败" : rows.length ? "请选择" + label : "暂无可导入的" + label}</option>
        {rows.map(o => <option key={o.order_no} value={o.order_no}>{o.student_name} · {o.product}{o.teaching_units != null ? " · " + o.teaching_units + " 课时" : ""} · {o.order_no} · {o.signed_day}</option>)}
      </select>
      {orders && !rows.length && <small>可在 CRM 的对应{label}中开启「同步到 S Profile」，然后刷新订单。</small>}
      <ErrorBox message={error} />
    </div>
    {draft.order && <Field label="学生姓名" wide hint={draft.archiveId ? "将使用已有学生档案" : !draft.matches.length ? "保存时将建立学生档案" : undefined}>
      <input name="signedName" value={draft.order.student_name} readOnly />
    </Field>}
    {draft.order && draft.matches.length > 1 && draft.fixedName === undefined && <Field label="对应学生档案" wide required>
      <select name="matchedStudentId" value={draft.archiveId} required disabled={busy}
        onChange={e => draft.chooseArchive(e.target.value)}>
        <option value="">有多份同名档案，请选择</option>
        {draft.matches.map(s => <option key={s.id} value={s.id}>{[s.name, s.orderMonth, s.location, s.id].filter(Boolean).join(" · ")}</option>)}
      </select>
    </Field>}
  </>;
}
