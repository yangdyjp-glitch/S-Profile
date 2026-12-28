"use client";

import { Facts as PreviewFacts, Note, usePreview } from "./Preview";
import { CrmHints } from "./crm-hints";
import { TailField } from "./tail-payments";
import { DeleteServiceButton, DeleteStudentButton } from "./student-recycle";
import { useDeferredValue, useMemo, useState } from "react";
import { courseUnits, durationLabel, roundCourseUnits, serviceLabel, servicePhaseLabel, teachingBalance, tokyoDay, type Lesson, type Service, type Student } from "../../lib/profile/model";
import { orderChannel, studentNameKey, type CrmOrder } from "../../lib/profile/crm-orders";
import { CrmImportFields, CrmImportSource, useCrmOrderImport } from "./crm-import";
import { ServiceEditor } from "./editors";
import { DetailFields, DetailValue } from "./detail-fields";
import { Empty, Facts, Field, FormShell, Section, Select, studentPath, Text, useSite, useValues } from "./ui";
import { PageHead, SearchBox, WorkbenchToolbar } from "./workbench";
import { BookOpen, GraduationCap, Plus } from "lucide-react";

function versionSource(s: Service) {
  return [{ path: "services/" + s.id, row: s, key: "expectedVersion" }];
}
function roundingHint(input: string | number, fallback?: string) {
  const units = Number(input);
  if (Number.isFinite(units) && units >= 0 && units !== roundCourseUnits(units))
    return "按 " + roundCourseUnits(units) + " 课时计入。";
  return fallback;
}
export function TeachingEditor({ old, studentId, order }: { old?: Service; studentId?: string; order?: CrmOrder }) {
  const { w, go } = useSite();
  const crm = useCrmOrderImport(studentId);
  const sourceOrder = crm.active ? crm.order : order;
  const matches = order ? w.students.filter(s => studentNameKey(s.name) === studentNameKey(order.student_name)) : [];
  const archive = studentId || (matches.length === 1 ? matches[0].id : "");
  const b = useValues({ archive: archive ? "existing" : "new", studentId: archive, name: order?.student_name || "",
    total: old?.teaching ? courseUnits(old.teaching.totalMinutes) : "",
    opening: courseUnits(old?.teaching?.openingMinutes ?? 0) }, sourceOrder?.order_no ?? (crm.active ? "crm" : ""));
  if (crm.denied) return null;
  return <FormShell sources={old ? versionSource(old) : []} submit={old ? "保存课时" : "建立授课服务"}
    unchanged={crm.active && !crm.ready}
    successMessage={crm.active ? "授课服务已建立并关联 CRM 订单" : "已保存"}
    after={r => { if (!old) go(studentPath(r.studentId, r.id)); }}
    save={(vs, key, write) => {
      const amounts = { totalUnits: sourceOrder?.teaching_units ?? Number(b.v.total), openingUnits: Number(b.v.opening) };
      if (old) return write("services/" + old.id + "/teaching", "PATCH", { ...amounts, expectedVersion: vs.expectedVersion ?? old.version }, key);
      const service = { serviceType: "teaching", channel: sourceOrder ? orderChannel(sourceOrder, w.catalogs) : "", ...amounts };
      if (crm.active) {
        if (!crm.order || !crm.ready) throw new Error("请选择授课订单并核对学生档案");
        return write("crm-orders/" + encodeURIComponent(crm.order.order_no) + "/teaching-service", "POST",
          { studentId: crm.archiveId, student: { name: crm.order.student_name }, service }, key);
      }
      return write("services", "POST", { studentId: b.v.archive === "existing" ? b.v.studentId : "",
        student: { name: b.v.name }, crmOrderNo: order?.order_no, service }, key);
    }}>
    {busy => <>
      {!old && !order && <CrmImportSource draft={crm} busy={busy} />}
      <div className="form-grid">
        {crm.active ? <CrmImportFields type="teaching" draft={crm} busy={busy} /> : !old && <>
          {!studentId && <Select b={b} k="archive" title="学生档案" items={[[ "new","新学生" ],[ "existing","已有档案" ]]} />}
          {b.v.archive === "existing" ? <Select b={b} k="studentId" title="学生姓名" required disabled={!!studentId}
            items={(order ? matches : w.students).map(s => [s.id, s.name] as const)} /> :
            <Text b={b} k="name" title="学生姓名" required />}
        </>}
        {sourceOrder?.teaching_units != null ? <Field label="总课时" hint="来自 CRM 签约数量">
          <input name="total" type="number" value={sourceOrder.teaching_units} readOnly />
        </Field> : <Text b={b} k="total" title="总课时" type="number" hint={roundingHint(b.v.total)} required />}
        <Text b={b} k="opening" title="建档前已授课时" type="number" hint={roundingHint(b.v.opening, "之后登记的每次课时会自动累计。")} />
      </div>
    </>}
  </FormShell>;
}

function LessonEditor({ s, lesson, voiding }: { s: Service; lesson?: Lesson; voiding?: boolean }) {
  const { user } = useSite();
  const b = useValues({ date: lesson?.date || tokyoDay(), units: lesson ? courseUnits(lesson.minutes) : "", body: lesson?.body || "" });
  return <FormShell sources={versionSource(s)} submit={voiding ? "确认作废" : "保存授课总结"}
    save={(vs, key, write) => write("services/" + s.id + "/lessons" + (lesson ? "/" + lesson.id : "") + (voiding ? "/void" : ""),
      lesson && !voiding ? "PATCH" : "POST", { date: b.v.date, units: Number(b.v.units), body: b.v.body, expectedVersion: vs.expectedVersion ?? s.version }, key)}>
    {voiding ? <p>作废 {lesson?.date} 的课次后，已授课时将扣除 {durationLabel(lesson!.minutes)}。</p> :
      <div className="form-grid"><Text b={b} k="date" title="授课日期" type="date" required />
        <Text b={b} k="units" title="本次课时" type="number" placeholder="例如 1.5" hint={roundingHint(b.v.units, "每节课按 0.5 课时四舍五入。")} required />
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
    <p>{finish ? "将这份服务移入「结束授课」，保存全部授课记录和剩余课时。" : "将这份服务移回「正在授课」，可以继续登记课次。"}</p>
  </FormShell>;
}
function lessonsOf(s: Service) {
  return [...s.teaching!.lessons].reverse().filter(l => !l.voided).sort((a,b) => b.date.localeCompare(a.date));
}

function LatestLessonSummary({ body = "" }: { body?: string }) {
  const text = body.trim();
  if (!text) return "—";

  const topic = text.match(/【\s*授课内容\s*】\s*([^【]*)/u)?.[1].trim();
  const excerpt = (topic || text.split(/\r\n?|\n/u, 1)[0]).replace(/\s+/gu, " ").trim();
  const characters = Array.from(excerpt);
  const preview = characters.length > 32 ? characters.slice(0, 32).join("").trimEnd() + "…" : excerpt;
  if (preview === text) return text;

  return <details className="lesson-summary">
    <summary>
      <span className="lesson-preview">{preview}</span>
      <span className="lesson-expand">展开全文</span>
      <span className="lesson-collapse">收起全文</span>
    </summary>
    <p>{body}</p>
  </details>;
}

export function NewStudentService({ studentId }: { studentId: string }) {
  const { open } = useSite();
  return (
    <button type="button" className="btn primary" aria-haspopup="dialog"
      onClick={event => open("新建服务", (
        <div className="dialog-body student-service-choices">
          <button type="button" className="btn teaching-choice" onClick={() => open("新建授课服务", <TeachingEditor studentId={studentId} />)}>
            <BookOpen size={18} aria-hidden />授课
          </button>
          <button type="button" className="btn application-choice" onClick={() => open("新建申请服务", <ServiceEditor studentId={studentId} />, true)}>
            <GraduationCap size={19} aria-hidden />申请
          </button>
        </div>
      ), false, event.currentTarget)}>
      <Plus size={15} aria-hidden />新建服务
    </button>
  );
}

export function TeachingDetail({ st, s, switcher }: { st: Student; s: Service; switcher: React.ReactNode }) {
  const { w, open } = useSite();
  const siblings = w.services.filter(other => other.studentId === st.id);
  const balance = teachingBalance(s.teaching!), lessons = lessonsOf(s);
  return <DetailFields scope={st.id + "/" + s.id}><PageHead title={<DetailValue student={st} field="name" label="学生姓名" />} switcher={switcher} count={siblings.length + " 份服务"} scope="授课服务" actions={<>
    <DeleteStudentButton student={st} />
    <NewStudentService studentId={st.id} />
  </>} />
  <div className="stack"><CrmHints key={s.id} id={s.id} /><Section title="授课服务">
    <Facts values={[[ "授课状态", servicePhaseLabel(s) ],[ "总课时", balance.total + " 课时" ],
      [ "已授课时", balance.used + " 课时" ],[ "剩余课时", balance.remaining + " 课时" ],[ "尾款", <TailField key={s.id} service={s} /> ]]} />
    <div className="section-pad actions"><button className="btn" onClick={() => open("调整课时",<TeachingEditor old={s} />)}>调整课时</button>
      <button className="btn" onClick={() => open(s.phase === "progress" ? "结束授课" : "恢复授课",<TeachingState s={s} />)}>{s.phase === "progress" ? "结束授课" : "恢复授课"}</button>
      <DeleteServiceButton student={st} service={s} /></div>
  </Section>
  <Section title="授课总结" action={s.phase === "progress" && <button className="btn primary" onClick={() => open("登记课次",<LessonEditor s={s} />)}>登记课次</button>}>
    {lessons.length ? <div className="timeline">{lessons.map(l => <article key={l.id}>
      <div className="timeline-meta"><strong>{l.date}</strong><span>{l.teacher} · {durationLabel(l.minutes)}</span></div><p>{l.body}</p>
      <div className="actions end"><button className="row-action edit" onClick={() => open("更正课次",<LessonEditor s={s} lesson={l} />)}>编辑</button>
      <button className="row-action deactivate" onClick={() => open("作废课次",<LessonEditor s={s} lesson={l} voiding />)}>作废</button></div>
    </article>)}</div> : <Empty title="暂无授课总结" />}
  </Section></div></DetailFields>;
}
export function TeachingWorkbench() {
  const { w, go, open } = useSite();
  const [phase,setPhase] = useState("progress"), [q,setQ] = useState("");
  const [teacher, setTeacher] = useState("");
  const names = useMemo(() => new Map(w.students.map(st => [st.id, st.name])), [w.students]);
  const teaching = useMemo(() => w.services.filter(s => s.serviceType === "teaching"), [w.services]);
  const all = useMemo(() => teaching.filter(s => s.phase === phase)
    .map(s => {
      const t = s.teaching!;
      const lessons = lessonsOf(s);
      const teachers = [...new Set(lessons.map(l => l.teacher?.trim()).filter(Boolean))];
      return { s, name: names.get(s.studentId) || "", balance: teachingBalance(t), latest: lessons[0], teachers };
    }).sort((a,b) => b.s.updatedAt.localeCompare(a.s.updatedAt)), [teaching, names, phase]);
  const term = useDeferredValue(q).trim();
  const options = useMemo(() => [...new Set(all.flatMap(row => row.teachers))].sort((a,b)=>a.localeCompare(b,"zh-CN")), [all]);
  const rows = useMemo(() => all.filter(r => (!term || r.name.includes(term)) &&
    (!teacher || (teacher === "missing" ? !r.teachers.length : r.teachers.includes(teacher.slice(2))))), [all, term, teacher]);
  const preview = usePreview({
    rows, id: row => row.s.id, heading: "授课详情",
    describe: ({s, name, balance, latest, teachers}) => {
      const lessons = (s.teaching?.lessons || []).filter(l => !l.voided).sort((a,b) => b.date.localeCompare(a.date));
      return {
        title: name, subtitle: serviceLabel(s, w.catalogs), badge: servicePhaseLabel(s),
        tabs: [
          { label: "课时概况", body: <><PreviewFacts values={[
            ["授课老师", teachers.join("、") || "未登记"],
            ["总课时", balance.total], ["已授课时", balance.used], ["剩余课时", balance.remaining], ["最近授课", latest?.date],
          ]} /><Note label="最近授课总结">{latest?.body || "暂无总结"}</Note></> },
          { label: "授课记录", body: lessons.length ? <div className="peek-log">{lessons.map(l =>
            <section key={l.id}><small>{l.date} · {l.teacher} · {durationLabel(l.minutes)}</small><p>{l.body}</p></section>)}</div> : "暂无授课记录" },
        ],
        action: <button type="button" onClick={() => go(studentPath(s.studentId,s.id))}>查看完整档案</button>,
      };
    },
  });
  return <>
    <div className="workbench-categories" role="group" aria-label="授课服务分类">
      {[["progress","正在授课"],["completed","结束授课"]].map(([v,label]) =>
        <button key={v} className="btn" aria-pressed={phase === v} onClick={() => { setPhase(v); setTeacher(""); }}>
          {label} <strong>{teaching.filter(s => s.phase === v).length}</strong>
        </button>)}
    </div>
    <section className="panel list-panel" aria-labelledby="service-list-heading">
      <WorkbenchToolbar title="授课服务" count={rows.length + " 份"}>
        <SearchBox placeholder="筛选本分类学生姓名" value={q} change={setQ} />
        <select data-filter-menu="授课老师" className="compact teaching-teacher" aria-label="筛选授课老师" value={teacher} onChange={e=>setTeacher(e.target.value)}>
          <option value="">全部授课老师</option>
          <option value="missing">未登记授课老师</option>
          {options.map(name=><option key={name} value={"t:"+name}>{name}</option>)}
          {teacher.startsWith("t:") && !options.includes(teacher.slice(2)) && <option value={teacher}>{teacher.slice(2)}</option>}
        </select>
        {preview.toggle}
        <button className="btn primary create-service" aria-haspopup="dialog" onClick={() => open("新建授课服务",<TeachingEditor />)}>
          <Plus size={17} />新建授课服务
        </button>
      </WorkbenchToolbar>
    {rows.length ? <div {...preview.frame}><div className="table-scroll"><table className="data-table teaching-list"><thead><tr>
      {["学生姓名","总课时","已授课时","剩余课时","授课老师","最近授课总结"].map(h=><th key={h}>{h}</th>)}</tr></thead>
    <tbody>{rows.map(({s,name,balance,latest,teachers}) => { return <tr key={s.id} data-peek-key={s.id} tabIndex={0} className={preview.selected(s.id)}>
      <td><button className="link" onClick={()=>go(studentPath(s.studentId,s.id))}>{name}</button></td>
      <td>{balance.total} 课时</td><td>{balance.used} 课时</td><td>{balance.remaining} 课时</td>
      <td>{teachers.join("、") || "未登记"}</td>
      <td><LatestLessonSummary key={latest?.id} body={latest?.body} /></td></tr>; })}</tbody></table></div>{preview.panel}</div> : <Empty title={q || teacher ? "没有匹配的学生" : "暂无" + (phase==="progress"?"正在授课":"结束授课") + "的服务"} />}</section></>;
}
