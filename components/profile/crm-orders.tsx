"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { closedOrder, orderIdentity, studentNameKey, type OrderPage, type OrderTab, type CrmOrder } from "../../lib/profile/crm-orders";
import { serviceIdentity, type Service } from "../../lib/profile/model";
import { usesTyai } from "../../lib/profile/portal";
import { ServiceEditor } from "./editors";
import { TeachingEditor } from "./teaching";
import { Empty, ErrorBox, FormShell, request, Select, studentPath, useSite, useValues } from "./ui";
import { PageNav, SearchBox, WorkbenchToolbar } from "./workbench";

function LinkOrder({ order, choices, after }: { order: CrmOrder; choices: [Service,string][]; after: () => void }) {
  const b = useValues({ serviceId: "" });
  const selection = choices.find(([s])=>s.id===b.v.serviceId);
  return <FormShell submit="确认关联" after={after} save={(_,key,write) =>
    write("crm-orders/" + encodeURIComponent(order.order_no) + "/link", "POST", {
      serviceId:b.v.serviceId,serviceVersion:selection?.[0].version,
      expectedOrder:orderIdentity(order),
    }, key)}>
    <Select b={b} k="serviceId" title="对应服务" required items={choices.map(([s,label]) => [s.id,label] as const)} />
    <div className="actions">
      <p>签约订单　{[order.order_no,order.student_name,order.product,order.channel,order.signed_day,order.teaching_units && order.teaching_units+" 课时"].filter(Boolean).join(" · ")}</p>
      <p>接收服务　{selection?.[1] || "请先选择服务"}</p>
    </div>
  </FormShell>;
}
function OrderActions({ order, choices, refresh }: { order: CrmOrder; choices: [Service,string][]; refresh: () => void }) {
  const { open } = useSite();
  const [more, setMore] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const create = !order.service_ids.length && <>
    {order.category !== "授课" && <button className="btn" aria-haspopup="dialog"
      onClick={() => open("由订单建立申请服务", <ServiceEditor order={order} />, true)}>新建申请服务</button>}
    {order.category !== "申请" && <button className="btn" aria-haspopup="dialog"
      onClick={() => open("由订单建立授课服务", <TeachingEditor order={order} />)}>新建授课服务</button>}
  </>;
  if (!choices.length) return <div className="order-actions">{create}</div>;
  return <div className="order-actions" onKeyDown={event => {
    if (event.key === "Escape" && more) { setMore(false); toggle.current?.focus(); }
  }}>
    <button className="btn" aria-haspopup="dialog"
      onClick={() => open("关联已有服务", <LinkOrder order={order} choices={choices} after={refresh} />)}>关联已有服务</button>
    {create && <button className="link" ref={toggle} aria-expanded={more} aria-label={"更多操作 · " + order.order_no}
      onClick={() => setMore(!more)}>{more ? "收起" : "更多"}</button>}
    {more && create}
  </div>;
}

export function CrmOrders({ no }: { no?: string }) {
  const { w, go } = useSite();
  const [result,setResult] = useState<OrderPage>(), [error,setError] = useState(""), [q,setQ] = useState("");
  const [tab,setTab] = useState<OrderTab>("all"), [revision,setRevision] = useState(0);
  const [page,setPage] = useState(1), [loading,setLoading] = useState(true);
  const last = useRef({ key:"", version:"", time:0 });
  const refresh = useCallback(() => setRevision(v=>v+1), []);
  const size = 24, term = q.trim();
  const key = "crm-orders" + (no ? "/" + encodeURIComponent(no) : "") + "?" + new URLSearchParams({page:String(page),q:term,tab});
  useEffect(() => {
    let active = true;
    const same = last.current.key === key;
    if (!same) setResult(undefined);
    setLoading(true);
    const timer = window.setTimeout(() => {
      request<OrderPage | { unchanged:true }>(key + (same ? "&known=" + last.current.version : "")).then(r => {
        if (!active) return;
        if (!("unchanged" in r)) {
          const end = Math.max(1,Math.ceil(r.counts[tab]/size));
          if (page > end) { setPage(end); return; }
          setResult(r); last.current = {key,version:r.version,time:Date.now()};
        } else last.current.time=Date.now();
        setError("");
      }).catch(e=>{ if (active) { last.current.key=""; setResult(undefined); setError(e.message); } })
        .finally(()=>{ if (active) setLoading(false); });
    }, term && !same ? 180 : 0);
    return () => { active=false; clearTimeout(timer); };
  }, [key,term,page,tab,revision]);
  useEffect(() => {
    function focus() { if (!loading && Date.now()-last.current.time>15000) refresh(); }
    window.addEventListener("focus",focus);
    return () => window.removeEventListener("focus",focus);
  }, [refresh,loading]);
  const list = result?.items || [];
  const index = useMemo(() => {
    const byId = new Map<string, Service>(), byName = new Map<string, Service[]>();
    const students = new Map(w.students.map(s => [s.id, studentNameKey(s.name)]));
    for (const service of w.services) {
      byId.set(service.id, service);
      const name = students.get(service.studentId);
      if (name === undefined) continue;
      const same = byName.get(name);
      if (same) same.push(service); else byName.set(name, [service]);
    }
    return { byId, byName };
  }, [w.services, w.students]);
  return <>
    <div className="workbench-categories" role="group" aria-label="订单关联状态">
      {!no && (Object.entries({all:"全部",pending:"待关联",linked:"已关联",review:"需核对"}) as [OrderTab,string][]).map(([value,label]) =>
        <button key={value} aria-pressed={value===tab} className="btn" onClick={()=>{setPage(1);setTab(value);}}>
          {label} <strong>{result?.counts[value] ?? "…"}</strong></button>)}
      {no && <button className="link" onClick={()=>go("crm-orders")}>查看全部已开启订单</button>}
    </div>
    <ErrorBox message={error}/>
    <section className="panel list-panel" aria-labelledby="service-list-heading">
      <WorkbenchToolbar title="CRM 签约订单" count={result ? result.counts[tab] + " 单" : "—"}>
        <SearchBox label="搜索订单" placeholder="姓名、订单号或产品" value={q} change={v=>{setQ(v);setPage(1);}} />
        <button className="btn primary create-service" disabled={loading} aria-busy={loading} onClick={refresh}>
          {loading ? "正在读取订单…" : "刷新订单"}
        </button>
      </WorkbenchToolbar>
      {list.length ? <div className="table-scroll"><table className="data-table workbench-orders"><thead><tr>
        {["学生姓名","CRM 订单","签约产品","签约渠道","S Profile 服务","操作"].map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{list.map(o=>{
          const linked = [...new Set(o.service_ids)].map(id => index.byId.get(id)).filter((s): s is Service => !!s);
          const candidates: [Service,string][] = (index.byName.get(studentNameKey(o.student_name)) || []).filter(s =>
            !o.service_ids.includes(s.id) && (o.category!=="申请" || s.serviceType!=="teaching")
            && (o.category!=="授课" || s.serviceType==="teaching")).map(s=>[s,serviceIdentity(s,w.catalogs,w.services)
              + " · 关联同步订单 " + (result?.links[s.id] ?? 0) + " 份"]);
          const canLink = !closedOrder(o) && !loading && o.reason!=="关联服务不可见";
          return <tr key={o.order_no}><td>{o.student_name}</td><td>{usesTyai() && o.order_id
              ? <a className="link" href={"/crm/orders/"+o.order_id} target="_blank" rel="noreferrer">{o.order_no}</a> : o.order_no}
              <br/><small>{o.signed_day}</small>{o.reason && <div>{o.reason}</div>}</td>
            <td>{o.product}{o.teaching_units != null && <><br/><small>签约 {o.teaching_units} 课时</small></>}</td><td>{o.channel || "—"}</td><td>{linked.length ? linked.map(s=>
              <div key={s.id}><button className="link" onClick={()=>go(studentPath(s.studentId,s.id))}>{serviceIdentity(s,w.catalogs,w.services)}</button></div>)
              : o.service_ids.length ? "关联服务当前不可见" : closedOrder(o) ? "不可关联" : "待关联"}</td>
            <td>{canLink && <OrderActions order={o} choices={candidates} refresh={refresh} />}</td></tr>;
        })}</tbody></table></div> : !error && <Empty title={loading ? "正在读取签约订单" : no ? "未找到已开启同步的订单" : q ? "没有匹配的订单" : "暂无已开启同步的签约订单"} />}
      {!!result && !no && <PageNav page={page} size={size} total={result.counts[tab]} change={setPage} />}
    </section></>;
}
