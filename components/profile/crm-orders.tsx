"use client";

import { Facts, Note, usePreview } from "./Preview";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { closedOrder, orderChannel, orderIdentity, studentNameKey, type OrderPage, type OrderTab, type CrmOrder } from "../../lib/profile/crm-orders";
import { serviceIdentity, type Service } from "../../lib/profile/model";
import { usesTyai } from "../../lib/profile/portal";
import { ServiceEditor } from "./editors";
import { TeachingEditor } from "./teaching";
import { Empty, ErrorBox, FormShell, request, Select, studentPath, useSite, useValues } from "./ui";
import { PageNav, SearchBox, WorkbenchToolbar } from "./workbench";

function LinkOrder({ order, choices, after }: { order: CrmOrder; choices: [Service,string][]; after: () => void }) {
  const { w } = useSite();
  const channelId = orderChannel(order,w.catalogs);
  const channel = w.catalogs.find(c => c.id === channelId);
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
      {channel && <p>学管渠道　{channel.name}
        {selection && !selection[0].channel && "（关联时自动补齐）"}
        {selection?.[0].channel && selection[0].channel !== channel.id && "（与所选服务不一致，请先核对）"}
      </p>}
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

function ChannelMode({order, service, refresh}:{order:CrmOrder; service:Service; refresh:()=>void}) {
  const { write, notice, refresh:reload }=useSite();
  const [busy,setBusy]=useState(false);
  const state=order.channel_states?.[service.id];
  if (!state) return null;
  const {manual,issue,target,pending}=state;
  async function toggle() {
    setBusy(true);
    try {
      await write("crm-orders/"+encodeURIComponent(order.order_no)+"/channel-mode","POST",{
        serviceId:service.id,expectedVersion:service.version,mode:manual?"auto":"manual",target,
      });
      notice(manual?"已恢复渠道自动同步":"已保留当前签约机构，可在学生档案中修改");
    } catch (error) {
      notice(error instanceof Error?error.message:"请刷新后核对签约机构");
    } finally {
      setBusy(false);
      refresh();
      void reload().catch(()=>notice("请刷新核对服务资料"));
    }
  }
  return <div className="crm-channel-mode">
    <span data-mode={manual?"manual":issue?"review":"auto"}>{manual?"手动指定":issue?"需核对":pending?"待同步":"自动同步"}</span>
    {(!manual || target) && <button type="button" className="link" disabled={busy || service.version!==state.version}
      onClick={toggle}>{manual?"恢复自动同步 · "+target:"保留当前机构"}</button>}
  </div>;
}

const emptyOrderList: Record<OrderTab,string> = {
  all:"暂无已开启同步的签约订单",
  pending:"暂无待关联的签约订单",
  linked:"暂无已关联的签约订单",
  review:"目前没有需要核对的签约订单",
};

export function CrmOrders({ no }: { no?: string }) {
  const { w, go, refresh:reload } = useSite();
  const [q,setQ] = useState("");
  const [tab,setTab] = useState<OrderTab>("all"), [revision,setRevision] = useState(0);
  const [page,setPage] = useState(1);
  const [response,setResponse] = useState<{ key:string; revision:number; data?:OrderPage; error?:string }>();
  const last = useRef<{ key:string; data:OrderPage; time:number } | null>(null);
  const refresh = useCallback(() => setRevision(v=>v+1), []);
  const size = 24, term = q.trim();
  const key = "crm-orders" + (no ? "/" + encodeURIComponent(no) : "") + "?" + new URLSearchParams({page:String(page),q:term,tab});
  const current = response?.key === key ? response : undefined;
  const loading = current?.revision !== revision;
  const result = current?.data, error = loading ? "" : current?.error || "";
  useEffect(() => {
    let active = true;
    // A known version is only useful together with its rows. Keep that pair while
    // another tab or search loads, but never render rows for a different query.
    const cached = last.current?.key === key ? last.current.data : undefined;
    const timer = window.setTimeout(() => {
      request<OrderPage | { unchanged:true }>(key + (cached ? "&known=" + encodeURIComponent(cached.version) : "")).then(r => {
        if (!active) return;
        const data = "unchanged" in r ? cached : r;
        if (!data) throw new Error("请刷新订单后重试");
        const end = Math.max(1,Math.ceil(data.counts[tab]/size));
        if (page > end) { setPage(end); return; }
        last.current = { key, data, time:Date.now() };
        setResponse({key,revision,data});
      }).catch(e => {
        if (!active) return;
        last.current = null;
        setResponse({key,revision,error:e.message || "读取订单失败，请重试"});
      });
    }, term && !cached ? 180 : 0);
    return () => { active=false; clearTimeout(timer); };
  }, [key,term,page,tab,revision]);
  useEffect(() => {
    function focus() { if (!loading && Date.now()-(last.current?.time ?? 0)>15000) refresh(); }
    window.addEventListener("focus",focus);
    const timer=window.setInterval(()=>{if(!document.hidden)focus();},20000);
    return () => {window.clearInterval(timer);window.removeEventListener("focus",focus);};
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
  const preview = usePreview({
    rows: list, id: o => o.order_no, heading: "签约订单",
    describe: o => {
      const linked = [...new Set(o.service_ids)].map(id => index.byId.get(id)).filter((s): s is Service => !!s);
      const channelId = orderChannel(o,w.catalogs);
      const institution = w.catalogs.find(c => c.id === channelId)?.name;
      return {
        title:o.student_name, subtitle:o.order_no, badge:o.category,
        tabs:[{label:"订单概况", body:<>
          <Facts values={[["签约日期",o.signed_day],["签约产品",o.product],["签约渠道",o.channel],["签约课时",o.teaching_units]]} />
          {institution && <Note label="对应学管渠道">{institution}</Note>}
          <Note label="关联服务">{linked.length ? linked.map(s => <div key={s.id}><button className="link" type="button"
            onClick={() => go(studentPath(s.studentId,s.id))}>{serviceIdentity(s,w.catalogs,w.services)}</button></div>) :
            o.service_ids.length ? "关联服务当前不可见" : closedOrder(o) ? "不可关联" : "待关联"}</Note>
          {o.reason && <Note label="核对提示">{o.reason}</Note>}
        </>}],
        action:usesTyai() && o.order_id ? <a href={"/crm/orders/"+o.order_id} target="_blank" rel="noreferrer">查看 CRM 订单</a> : null,
      };
    },
  });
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
        {preview.toggle}
        <button className="btn primary create-service" disabled={loading} aria-busy={loading} onClick={()=>{
          refresh();void reload().catch(()=>setResponse({key,revision:revision+1,error:"服务读取失败，请重试"}));
        }}>
          {loading ? "正在读取订单…" : "刷新订单"}
        </button>
      </WorkbenchToolbar>
      {list.length ? <div {...preview.frame}><div className="table-scroll"><table className="data-table workbench-orders"><thead><tr>
        {["学生姓名","CRM 订单","签约产品","签约渠道","S Profile 服务","操作"].map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{list.map(o=>{
          const linked = [...new Set(o.service_ids)].map(id => index.byId.get(id)).filter((s): s is Service => !!s);
          const candidates: [Service,string][] = (index.byName.get(studentNameKey(o.student_name)) || []).filter(s =>
            !o.service_ids.includes(s.id) && (o.category!=="申请" || s.serviceType!=="teaching")
            && (o.category!=="授课" || s.serviceType==="teaching")).map(s=>[s,serviceIdentity(s,w.catalogs,w.services)
              + " · 关联同步订单 " + (result?.links[s.id] ?? 0) + " 份"]);
          const canLink = !closedOrder(o) && !loading && o.reason!=="关联服务不可见";
          return <tr key={o.order_no} tabIndex={0} data-peek-key={o.order_no} className={preview.selected(o.order_no)}><td>{o.student_name}</td><td>{usesTyai() && o.order_id
              ? <a className="link" href={"/crm/orders/"+o.order_id} target="_blank" rel="noreferrer">{o.order_no}</a> : o.order_no}
              <br/><small>{o.signed_day}</small>{o.reason && <div>{o.reason}</div>}</td>
            <td>{o.product}{o.teaching_units != null && <><br/><small>签约 {o.teaching_units} 课时</small></>}
              {o.service_hints?.map(hint => <div key={hint}><small>备注 · {hint}</small></div>)}
            </td><td>{o.channel || "—"}</td><td>{linked.length ? linked.map(s=>
              <div key={s.id}><button className="link" onClick={()=>go(studentPath(s.studentId,s.id))}>{serviceIdentity(s,w.catalogs,w.services)}</button>
                <ChannelMode order={o} service={s} refresh={refresh} /></div>)
              : o.service_ids.length ? "关联服务当前不可见" : closedOrder(o) ? "不可关联" : "待关联"}</td>
            <td>{canLink && <OrderActions order={o} choices={candidates} refresh={refresh} />}</td></tr>;
        })}</tbody></table></div>{preview.panel}</div> : !error && (loading ? <div role="status" className="desk-loading">正在读取签约订单</div> : <Empty title={
        term ? "没有匹配的订单"
          : no ? "未找到已开启同步的订单" : emptyOrderList[tab]
      } />)}
      {!!result && !no && <PageNav page={page} size={size} total={result.counts[tab]} change={setPage} />}
    </section></>;
}
