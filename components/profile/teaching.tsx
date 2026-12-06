"use client";
import { useEffect, useId, useState } from "react";
import { durationLabel, serviceLabel, servicePhaseLabel, taughtMinutes, tokyoDay, type Lesson, type Service, type Student } from "../../lib/profile/model";
import { orderChannel, studentNameKey, type CrmOrder } from "../../lib/profile/crm-orders";
import { ServiceEditor, StudentEditor } from "./editors";
import { Empty, ErrorBox, Facts, Field, FormShell, request, Section, Select, studentPath, Text, useSite, useValues } from "./ui";
import { PageHead } from "./workbench";

function versionSource(s: Service) {
  return [{ path: "services/" + s.id, row: s, key: "expectedVersion" }];
}
function TeachingOrderPicker({ studentName, selected, choose, busy }: {
  studentName?: string; selected?: CrmOrder; choose: (order?: CrmOrder) => void; busy: boolean;
}) {
  const fieldId = useId();
  const [orders, setOrders] = useState<CrmOrder[] | null>(null), [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    let current = true;
    request<CrmOrder[]>("crm-orders?available=teaching").then(rows => {
      if (current) setOrders(rows);
    }).catch(e => { if (current) setError(e.message); });
    return () => { current = false; };
  }, [revision]);
  const rows = (orders ?? []).filter(o => studentName === undefined || studentNameKey(o.student_name) === studentNameKey(studentName));
  const loading = !orders && !error;
  function refresh() {
    choose(undefined);
    setOrders(null);
    setError("");
    setRevision(v => v + 1);
  }
  return <div className="field wide-field">
    <div className="field-label"><label htmlFor={fieldId}>CRM 授课订单 <b aria-hidden="true">*</b></label>
      <button type="button" className="btn mini" disabled={busy || loading} onClick={refresh}>刷新订单</button></div>
    <select id={fieldId} name="crmOrderNo" required disabled={busy || !rows.length} value={selected?.order_no ?? ""}
      onChange={e => choose(rows.find(o => o.order_no === e.target.value))}>
      <option value="">{loading ? "正在读取订单…" : error ? "订单读取失败" : rows.length ? "请选择授课订单" : "暂无可导入的授课订单"}</option>
      {rows.map(o => <option key={o.order_no} value={o.order_no}>{o.student_name} · {o.product} · {o.order_no} · {o.signed_day}</option>)}
    </select>
    {orders && !rows.length && <small>可在 CRM 的对应授课订单中开启「同步到 S Profile」，然后刷新订单。</small>}
    <ErrorBox message={error} />
  </div>;
}
export function TeachingEditor({ old, studentId, order }: { old?: Service; studentId?: string; order?: CrmOrder }) {
  const { w, go, close, canViewCrmOrders } = useSite();
  const [importing, setImporting] = useState(false);
  const [picked, setPicked] = useState<CrmOrder>(), [chosenArchive, setChosenArchive] = useState("");
  const sourceOrder = importing ? picked : order;
  const matches = sourceOrder ? w.students.filter(s => studentNameKey(s.name) === studentNameKey(sourceOrder.student_name)) : [];
  const archive = studentId || (matches.length === 1 ? matches[0].id : "");
  const b = useValues({ archive: archive ? "existing" : "new", studentId: archive, name: order?.student_name || "",
    total: old?.teaching ? old.teaching.totalMinutes / 60 : "", opening: (old?.teaching?.openingMinutes || 0) / 60 });
  const importArchiveId = archive || matches.find(s => s.id === chosenArchive)?.id || "";
  const needsArchive = importing && matches.length > 1 && !importArchiveId;
  useEffect(() => {
    if (importing && !canViewCrmOrders) close();
  }, [importing, canViewCrmOrders, close]);
  function choose(next?: CrmOrder) {
    setPicked(next);
    setChosenArchive("");
  }
  if (importing && !canViewCrmOrders) return null;
  return <FormShell sources={old ? versionSource(old) : []} submit={old ? "保存时长" : "建立授课服务"}
    unchanged={importing && (!picked || needsArchive)}
    successMessage={importing ? "授课服务已建立并关联 CRM 订单" : "已保存"}
    after={r => { if (!old) go(studentPath(r.studentId, r.id)); }}
    save={(vs, key, write) => {
      const hours = { totalMinutes: Math.round(Number(b.v.total) * 60), openingMinutes: Math.round(Number(b.v.opening) * 60) };
      if (old) return write("services/" + old.id + "/teaching", "PATCH", { ...hours, expectedVersion: vs.expectedVersion ?? old.version }, key);
      const service = { serviceType: "teaching", channel: sourceOrder ? orderChannel(sourceOrder, w.catalogs) : "", ...hours };
      if (importing) {
        if (!picked || needsArchive) throw new Error("请选择授课订单并核对学生档案");
        return write("crm-orders/" + encodeURIComponent(picked.order_no) + "/teaching-service", "POST",
          { studentId: importArchiveId, student: { name: picked.student_name }, service }, key);
      }
      return write("services", "POST", { studentId: b.v.archive === "existing" ? b.v.studentId : "",
        student: { name: b.v.name }, crmOrderNo: order?.order_no, service }, key);
    }}>
    {busy => <>
      {!old && !order && canViewCrmOrders && <div className="segmented" role="group" aria-label="学生信息来源">
        <button type="button" className={!importing ? "selected" : ""} aria-pressed={!importing} disabled={busy}
          onClick={() => { setImporting(false); choose(undefined); }}>手动填写</button>
        <button type="button" className={importing ? "selected" : ""} aria-pressed={importing} disabled={busy}
          onClick={() => setImporting(true)}>从 CRM 导入</button>
      </div>}
      <div className="form-grid">
        {importing ? <>
          <TeachingOrderPicker busy={busy} studentName={studentId ? w.students.find(s => s.id === studentId)?.name ?? "" : undefined}
            selected={picked} choose={choose} />
          {picked && <Field label="学生姓名" wide hint={importArchiveId ? "将使用已有学生档案" : !matches.length ? "保存时将建立学生档案" : undefined}>
            <input name="signedName" value={picked.student_name} readOnly />
          </Field>}
          {picked && matches.length > 1 && !studentId && <Field label="对应学生档案" wide required>
            <select name="matchedStudentId" value={importArchiveId} required disabled={busy}
              onChange={e => setChosenArchive(e.target.value)}>
              <option value="">有多份同名档案，请选择</option>
              {matches.map(s => <option key={s.id} value={s.id}>{[s.name, s.orderMonth, s.location, s.id].filter(Boolean).join(" · ")}</option>)}
            </select>
          </Field>}
        </> : !old && <>
          {!studentId && <Select b={b} k="archive" title="学生档案" items={[[ "new","新学生" ],[ "existing","已有档案" ]]} />}
          {b.v.archive === "existing" ? <Select b={b} k="studentId" title="学生姓名" required disabled={!!studentId}
            items={(order ? matches : w.students).map(s => [s.id, s.name] as const)} /> :
            <Text b={b} k="name" title="学生姓名" required />}
        </>}
        <Text b={b} k="total" title="授课总时长（小时）" type="number" required />
        <Text b={b} k="opening" title="建档前已授时长（小时）" type="number" hint="之后登记的每节课会自动累计。" />
      </div>
    </>}
  </FormShell>;
}

function LessonEditor({ s, lesson, voiding }: { s: Service; lesson?: Lesson; voiding?: boolean }) {
  const { user } = useSite();
  const b = useValues({ date: lesson?.date || tokyoDay(), minutes: lesson?.minutes ?? "", body: lesson?.body || "" });
  return <FormShell sources={versionSource(s)} submit={voiding ? "确认作废" : "保存授课总结"}
    save={(vs, key, write) => write("services/" + s.id + "/lessons" + (lesson ? "/" + lesson.id : "") + (voiding ? "/void" : ""),
      lesson && !voiding ? "PATCH" : "POST", { date: b.v.date, minutes: Number(b.v.minutes), body: b.v.body, expectedVersion: vs.expectedVersion ?? s.version }, key)}>
    {voiding ? <p>作废 {lesson?.date} 的课次后，已授时长将扣除 {durationLabel(lesson!.minutes)}。</p> :
      <div className="form-grid"><Text b={b} k="date" title="授课日期" type="date" required />
        <Text b={b} k="minutes" title="本节时长（分钟）" type="number" required />
        <Text b={b} k="body" title="授课总结" type="area" wide required />
        <small>授课老师 · {lesson?.teacher || user.name}</small>
      </div>}
  </FormShell>;
}

function TeachingState({ s }: { s: Service }) {
  const finish = s.phase === "progress";
  return <FormShell sources={versionSource(s)} submit={finish ? "结束授课" : "恢复授课"}
    save={(vs, key, write) => write("services/" + s.id + "/actions/" + (finish ? "finish-teaching" : "resume-teaching"),
      "POST", { expectedVersion: vs.expectedVersion ?? s.version }, key)}>
    <p>{finish ? "将这份服务移入「结束授课」，保存全部授课记录和剩余时长。" : "将这份服务移回「正在授课」，可以继续登记课次。"}</p>
  </FormShell>;
}
function lessonsOf(s: Service) {
  return [...s.teaching!.lessons].reverse().filter(l => !l.voided).sort((a,b) => b.date.localeCompare(a.date));
}
export function TeachingDetail({ st, s }: { st: Student; s: Service }) {
  const { w, go, open } = useSite();
  const siblings = w.services.filter(other => other.studentId === st.id);
  const t = s.teaching!, used = taughtMinutes(t), lessons = lessonsOf(s);
  return <><PageHead title={st.name} actions={<>
    <button className="btn" onClick={() => open("修改学生姓名", <StudentEditor old={st} field="name" />)}>修改姓名</button>
    <button className="btn" onClick={() => open("新建申请服务", <ServiceEditor studentId={st.id} />, true)}>新建申请服务</button>
    <button className="btn" onClick={() => open("新建授课服务", <TeachingEditor studentId={st.id} />)}>新建授课服务</button>
  </>} />
  <div className="stack"><Section title="授课服务" action={siblings.length > 1 && <select aria-label="切换服务" className="compact" value={s.id}
    onChange={e => go(studentPath(st.id, e.target.value))}>{siblings.map(item => <option key={item.id} value={item.id}>
      {serviceLabel(item, w.catalogs)}</option>)}</select>}>
    <Facts values={[[ "授课状态", servicePhaseLabel(s) ],[ "授课总时长", durationLabel(t.totalMinutes) ],
      [ "已授课时长", durationLabel(used) ],[ "剩余时长", durationLabel(t.totalMinutes-used) ]]} />
    <div className="section-pad actions"><button className="btn" onClick={() => open("调整授课时长",<TeachingEditor old={s} />)}>调整时长</button>
      <button className="btn" onClick={() => open(s.phase === "progress" ? "结束授课" : "恢复授课",<TeachingState s={s} />)}>{s.phase === "progress" ? "结束授课" : "恢复授课"}</button></div>
  </Section>
  <Section title="授课总结" action={s.phase === "progress" && <button className="btn primary" onClick={() => open("登记课次",<LessonEditor s={s} />)}>登记课次</button>}>
    {lessons.length ? <div className="timeline">{lessons.map(l => <article key={l.id}>
      <div className="timeline-meta"><strong>{l.date}</strong><span>{l.teacher} · {durationLabel(l.minutes)}</span></div><p>{l.body}</p>
      <div className="actions end"><button className="row-action edit" onClick={() => open("更正课次",<LessonEditor s={s} lesson={l} />)}>编辑</button>
      <button className="row-action deactivate" onClick={() => open("作废课次",<LessonEditor s={s} lesson={l} voiding />)}>作废</button></div>
    </article>)}</div> : <Empty title="暂无授课总结" />}
  </Section></div></>;
}
export function TeachingWorkbench() {
  const { w, go, open } = useSite();
  const [phase,setPhase] = useState("progress"), [q,setQ] = useState("");
  const rows = w.services.filter(s => s.serviceType === "teaching" && s.phase === phase)
    .map(s => ({ s, name: w.students.find(st => st.id === s.studentId)?.name || "" }))
    .filter(r => r.name.includes(q.trim())).sort((a,b) => b.s.updatedAt.localeCompare(a.s.updatedAt));
  return <><PageHead title="授课服务" actions={<button className="btn primary" onClick={() => open("新建授课服务",<TeachingEditor />)}>新建授课服务</button>} />
    <section className="panel"><div className="section-pad actions"><div className="segmented">
      {[["progress","正在授课"],["completed","结束授课"]].map(([v,label]) => <button key={v} className={phase===v?"selected":""}
        onClick={() => setPhase(v)}>{label}</button>)}</div>
      <input className="compact" aria-label="按学生姓名搜索" placeholder="搜索学生姓名" value={q} onChange={e=>setQ(e.target.value)} /></div>
    {rows.length ? <div className="table-scroll"><table className="data-table"><thead><tr>
      {["学生姓名","授课总时长","已授课时长","剩余时长","最近授课总结"].map(h=><th key={h}>{h}</th>)}</tr></thead>
    <tbody>{rows.map(({s,name}) => { const t=s.teaching!, used=taughtMinutes(t); return <tr key={s.id}>
      <td><button className="link" onClick={()=>go(studentPath(s.studentId,s.id))}>{name}</button></td>
      <td>{durationLabel(t.totalMinutes)}</td><td>{durationLabel(used)}</td><td>{durationLabel(t.totalMinutes-used)}</td>
      <td>{lessonsOf(s)[0]?.body || "—"}</td></tr>; })}</tbody></table></div> : <Empty title={q ? "没有匹配的学生" : "暂无" + (phase==="progress"?"正在授课":"结束授课") + "的服务"} />}</section></>;
}
