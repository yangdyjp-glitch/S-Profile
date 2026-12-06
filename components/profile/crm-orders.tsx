"use client";
import { useCallback, useEffect, useState } from "react";
import { studentNameKey, type CrmOrder } from "../../lib/profile/crm-orders";
import { durationLabel, labelOf, servicePhaseLabel, type Service } from "../../lib/profile/model";
import { ServiceEditor } from "./editors";
import { TeachingEditor } from "./teaching";
import { Empty, ErrorBox, FormShell, request, Select, studentPath, useSite, useValues } from "./ui";
import { PageHead } from "./workbench";

function LinkOrder({ order, choices, after }: { order: CrmOrder; choices: [Service,string][]; after: () => void }) {
  const b = useValues({ serviceId: "" });
  return <FormShell submit="确认关联" after={after} save={(_,key,write) =>
    write("crm-orders/" + order.order_no + "/link", "POST", { serviceId: b.v.serviceId }, key)}>
    <p>{order.order_no} · {order.student_name} · {order.product}</p>
    <Select b={b} k="serviceId" title="对应服务" required items={choices.map(([s,label]) => [s.id,label] as const)} />
  </FormShell>;
}
export function CrmOrders({ no }: { no?: string }) {
  const { w, go, open } = useSite();
  const [rows,setRows] = useState<CrmOrder[] | null>(null), [error,setError] = useState(""), [q,setQ] = useState("");
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision(v=>v+1), []);
  useEffect(() => {
    let active = true;
    request<CrmOrder[]>("crm-orders" + (no ? "/" + encodeURIComponent(no) : "")).then(r => {
      if (active) { setRows(r); setError(""); }
    }).catch(e => { if (active) setError(e.message); });
    return () => { active=false; };
  }, [no,revision]);
  useEffect(() => { window.addEventListener("focus",refresh); return () => window.removeEventListener("focus",refresh); }, [refresh]);
  function serviceLabel(s: Service) {
    return (s.serviceType === "teaching" ? "授课 · " + durationLabel(s.teaching!.totalMinutes) : s.projects.map(id=>labelOf(w.catalogs,id)).join("、"))
      + " · " + servicePhaseLabel(s) + " · " + s.id.slice(-6);
  }
  const list = (rows || []).filter(o => (o.order_no + o.student_name + o.product).includes(q.trim()));
  return <><PageHead title="CRM 签约订单" actions={<button className="btn" onClick={refresh}>刷新订单</button>} />
    <ErrorBox message={error}/><section className="panel"><div className="section-pad actions">
      <input className="compact" aria-label="搜索订单" placeholder="姓名、订单号或产品" value={q} onChange={e=>setQ(e.target.value)} />
      {no && <button className="link" onClick={()=>go("crm-orders")}>查看全部已开启订单</button>}</div>
      {list.length ? <div className="table-scroll"><table className="data-table"><thead><tr>
        {["学生姓名","CRM 订单","签约产品","签约渠道","S Profile 服务","操作"].map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{list.map(o=>{
          const linked = w.services.filter(s=>o.service_ids.includes(s.id));
          const students = w.students.filter(s=>studentNameKey(s.name)===studentNameKey(o.student_name));
          const candidates: [Service,string][] = w.services.filter(s => students.some(st=>st.id===s.studentId)
            && !o.service_ids.includes(s.id) && (o.category!=="申请" || s.serviceType!=="teaching")
            && (o.category!=="授课" || s.serviceType==="teaching")).map(s=>[s,serviceLabel(s)]);
          return <tr key={o.order_no}><td>{o.student_name}</td><td>{o.order_no}<br/><small>{o.signed_day}</small></td>
            <td>{o.product}</td><td>{o.channel || "—"}</td><td>{linked.length ? linked.map(s=>
              <div key={s.id}><button className="link" onClick={()=>go(studentPath(s.studentId,s.id))}>{serviceLabel(s)}</button></div>) : "待关联"}</td>
            <td><div className="actions">{!!candidates.length && <button className="btn" onClick={()=>
              open("关联已有服务",<LinkOrder order={o} choices={candidates} after={refresh} />)}>关联已有服务</button>}
            {!o.service_ids.length && o.category!=="授课" && <button className="btn" onClick={()=>open("由订单建立申请服务",<ServiceEditor order={o} />,true)}>新建申请服务</button>}
            {!o.service_ids.length && o.category!=="申请" && <button className="btn" onClick={()=>open("由订单建立授课服务",<TeachingEditor order={o} />)}>新建授课服务</button>}</div></td></tr>;
        })}</tbody></table></div> : !error && <Empty title={rows===null ? "正在读取签约订单" : no ? "未找到已开启同步的订单" : q ? "没有匹配的订单" : "暂无已开启同步的签约订单"} />}
    </section></>;
}
