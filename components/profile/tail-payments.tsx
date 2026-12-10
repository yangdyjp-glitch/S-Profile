"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { currentClosure, labelOf, type Service } from "../../lib/profile/model";
import { manualTailLabels, tailInfo, tailLabels, tailMessage, type CrmTailState, type ManualTailState, type TailEvent, type TailInfo, type TailSnapshot } from "../../lib/profile/tail-payment";
import { Dialog, Field, FormShell, request, studentPath, useSite } from "./ui";

const TailContext = createContext<{ snapshot: TailSnapshot; refresh: () => Promise<void> } | null>(null);
function useTails() {
  const value = useContext(TailContext);
  if (!value) throw new Error("TailPaymentsProvider is required");
  return value;
}
export function TailPaymentsProvider({ active = true, children }: { active?: boolean; children: ReactNode }) {
  const [snapshot, setSnapshot] = useState<TailSnapshot>(null);
  const pending = useRef<Promise<void> | null>(null);
  const refresh = useCallback(() => {
    if (pending.current) return pending.current;
    const task = request<{ states: Record<string, CrmTailState> }>("tail-payments").then(data => {
      if (!data?.states || typeof data.states !== "object" || Array.isArray(data.states)) throw new Error("尾款状态未返回");
      if (pending.current === task) setSnapshot(data);
    }).catch(() => { if (pending.current === task) setSnapshot("unavailable"); })
      .finally(() => { if (pending.current === task) pending.current = null; });
    pending.current = task;
    return task;
  }, []);
  useEffect(() => {
    if (!active) {
      pending.current = null;
      setSnapshot(null);
      return;
    }
    const visible = () => { if (document.visibilityState === "visible") void refresh(); };
    visible();
    window.addEventListener("focus", visible);
    document.addEventListener("visibilitychange", visible);
    const timer = window.setInterval(visible, 60000);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", visible);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [active, refresh]);
  const value = useMemo(() => ({ snapshot, refresh }), [snapshot, refresh]);
  return <TailContext.Provider value={value}>{children}</TailContext.Provider>;
}

function sourceLabel(info: TailInfo) {
  return info.source === "crm" ? "CRM 同步" : info.source === "manual" ? "服务手工登记"
    : info.source === "unlinked" ? "无可同步的关联订单" : "";
}
function Badge({ info }: { info: TailInfo }) {
  return <span className="tag tail-tag" data-tail={info.state} title={[sourceLabel(info), tailMessage(info)].filter(Boolean).join(" · ")}>
    {tailLabels[info.state]}</span>;
}
export function TailBadge({ service }: { service: Service }) {
  const { snapshot } = useTails();
  return <Badge info={tailInfo(service, snapshot)} />;
}
function ManualTailEditor({ service }: { service: Service }) {
  const { snapshot, refresh } = useTails();
  const { w } = useSite();
  const current = w.services.find(s => s.id === service.id) ?? service;
  const info = tailInfo(current, snapshot);
  const canEdit = info.source === "manual" || info.source === "unlinked";
  const [state, setState] = useState<ManualTailState | "">(service.tailPayment || "");
  return <FormShell submit="保存尾款记录" unchanged={!canEdit || state === (service.tailPayment || "")}
    sources={[{ path: "services/" + service.id, row: service, key: "expectedVersion" }]} after={() => { void refresh(); }}
    save={(vs, key, write) => write("services/" + service.id + "/tail-payment", "PATCH", { expectedVersion: vs.expectedVersion ?? service.version, state }, key)}>
    <p className="context-note">{canEdit ? "仅登记这份服务的核对结果。关联并开启同步后，将显示 CRM 的尾款状态。" : tailMessage(info)}</p>
    <Field label="尾款状态"><select name="tailPayment" disabled={!canEdit} value={state} onChange={e => setState(e.target.value as ManualTailState | "")}>
      <option value="">待核对</option>
      {Object.entries(manualTailLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></Field>
  </FormShell>;
}
export function TailField({ service }: { service: Service }) {
  const { snapshot, refresh } = useTails();
  const { open } = useSite();
  const info = tailInfo(service, snapshot);
  return <div className="tail-field">
    <Badge info={info} />
    {sourceLabel(info) && <small>{sourceLabel(info)}</small>}
    <div className="actions">
      {(info.source === "manual" || info.source === "unlinked") &&
        <button type="button" className="link" onClick={() => open("登记尾款", <ManualTailEditor service={service} />)}>登记尾款</button>}
      <button type="button" className="link" onClick={() => { void refresh(); }}>刷新尾款</button>
    </div>
  </div>;
}

export type TailNotice = { key: string; serviceId: string; event: TailEvent };
function ReminderBody({ serviceId, dismiss }: { serviceId: string; dismiss: () => void }) {
  const { w, go, open } = useSite();
  const { snapshot, refresh } = useTails();
  const [fresh, setFresh] = useState(false);
  useEffect(() => {
    let active = true;
    void refresh().then(() => { if (active) setFresh(true); });
    return () => { active = false; };
  }, [refresh]);
  const s = w.services.find(s => s.id === serviceId);
  const student = w.students.find(st => st.id === s?.studentId);
  const info = tailInfo(s || { id: serviceId }, fresh ? snapshot : null);
  return <>
    <div className="dialog-body tail-reminder">
      {student && <strong>{[student.name, s?.projects.map(id => labelOf(w.catalogs, id)).join("、")].filter(Boolean).join(" · ")}</strong>}
      <div role="status"><Badge info={info} /><p>{tailMessage(info, !!s && currentClosure(s)?.kind === "refund")}</p>
        {sourceLabel(info) && <small>{sourceLabel(info)}</small>}</div>
      {info.source === "unavailable" && <button className="link" type="button" onClick={() => { void refresh(); }}>重新核对</button>}
    </div>
    <footer className="dialog-foot">
      {s && (info.source === "manual" || info.source === "unlinked") && <button type="button" className="btn"
        onClick={() => { dismiss(); open("登记尾款", <ManualTailEditor service={s} />); }}>登记尾款</button>}
      {s && <button type="button" className="btn" onClick={() => { dismiss(); go(studentPath(s.studentId, s.id)); }}>查看服务</button>}
      <button className="btn primary" type="button" onClick={dismiss}>知道了</button>
    </footer>
  </>;
}
export function TailReminder({ item, dismiss }: { item: TailNotice; dismiss: () => void }) {
  const view = useMemo(() => ({
    title: (item.event === "admitted" ? "已合格" : "已结单") + " · 尾款提醒",
    node: <ReminderBody key={item.key} serviceId={item.serviceId} dismiss={dismiss} />,
  }), [item, dismiss]);
  return <Dialog view={view} close={dismiss} />;
}
