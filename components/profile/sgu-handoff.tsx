"use client";
import { useEffect, useState } from "react";
import { serviceIdentity, tokyoDay } from "../../lib/profile/model";
import { studentNameKey } from "../../lib/profile/crm-orders";
import { usesTyai } from "../../lib/profile/portal";
import { EntryEditor } from "./editors";
import { ErrorBox, studentPath, useSite } from "./ui";
import { PageHead } from "./workbench";

interface Brief { name: string; body: string; simulation: boolean }
export function SguHandoff({ id, index }: { id?: string; index?: string }) {
  const { w, open, go } = useSite();
  const [brief,setBrief] = useState<Brief>();
  const valid = usesTyai() && !!id && /^[a-zA-Z0-9_-]{1,100}$/.test(id) && !!index && /^\d{1,6}$/.test(index);
  const [error,setError] = useState("");
  const [query,setQuery] = useState("");
  const [selected,setSelected] = useState("");
  useEffect(() => {
    if (!valid || !id) return;
    const ctrl = new AbortController();
    fetch("/sgu/api/matches/" + encodeURIComponent(id) + "?brief=" + index, {
      signal: ctrl.signal, cache:"no-store", redirect:"error", credentials:"same-origin",
    }).then(async r => {
      if (!r.ok) throw Error();
      const data = await r.json() as Brief;
      if (!data || typeof data.name !== "string" || typeof data.body !== "string" || !data.body) throw Error();
      if (!ctrl.signal.aborted) { setBrief(data); setQuery(studentNameKey(data.name)); }
    }).catch(() => { if (!ctrl.signal.aborted) setError("无法读取交接摘要，请核对 SGU 权限和匹配记录。"); });
    return () => ctrl.abort();
  },[id,index,valid]);
  const names = new Map(w.students.map(s=>[s.id,s.name]));
  const choices = w.services.filter(s => s.serviceType !== "teaching" && names.has(s.studentId)
    && studentNameKey(names.get(s.studentId)!).includes(studentNameKey(query)));
  const current = choices.find(s=>s.id===selected);
  const description = (s: typeof choices[number]) => names.get(s.studentId) + " · " + serviceIdentity(s,w.catalogs,w.services);
  return <><PageHead title="SGU 选校交接" scope={brief?.simulation ? "模拟结果" : undefined} actions={<button className="btn" onClick={()=>go("services")}>返回申请服务</button>} />
    <ErrorBox message={valid ? error : "交接链接无效，请从集团工作台的 SGU 匹配结果重新打开。"} />
    <section className="panel section-pad form-stack handoff-form">{brief ? <>
      <strong>来自 SGU · {brief.name} {brief.simulation && " · 仅模拟"}</strong>
      <p className="handoff-brief">{brief.body}</p>
      <label>查找学生 <input value={query} onChange={e=>{setQuery(e.target.value);setSelected("");}} /></label>
      <label>接收服务 <select value={selected} onChange={e=>setSelected(e.target.value)}>
        <option value="">{choices.length ? "请核对学生和申请服务后选择" : "没有匹配的申请服务"}</option>
        {choices.map(s=><option key={s.id} value={s.id}>{description(s)}</option>)}
      </select></label>
      <p>仅在保存后写入出愿跟进，不增加正式递交数。</p>
      <button className="btn" disabled={!current} onClick={()=>current && open("核对出愿跟进",<>
        <p>{description(current)}</p>
        <EntryEditor kind="application" serviceId={current.id} studentId={current.studentId}
          handoff={{simulation:brief.simulation,after:()=>go(studentPath(current.studentId,current.id))}}
          draft={{date:tokyoDay(),body:brief.body}} />
      </>)}>预填出愿跟进</button></> : valid && !error && <div role="status" className="desk-loading">正在读取选校摘要…</div>}</section></>;
}
