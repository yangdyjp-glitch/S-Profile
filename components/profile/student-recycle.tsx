"use client";
import { useEffect, useState } from "react";
import { ArchiveRestore, Trash2 } from "lucide-react";
import { durationLabel, labelOf, phases, teachingBalance, timeLabel, type Catalog, type RecycledItem, type Service, type Student } from "../../lib/profile/model";
import { ErrorBox, FormShell, request, studentPath, useSite } from "./ui";

export function DeleteStudentButton({ student }: { student: Student }) {
  const { user, open } = useSite();
  if (!user?.canDeleteStudents) return null;
  return <button className="btn delete-student" onClick={() => open("删除整份学生档案", <DeleteStudent student={student} />)}>
    <Trash2 size={15} />删除整份学生档案</button>;
}

function DeleteStudent({ student }: { student: Student }) {
  const { w, user, go } = useSite();
  const [source, setSource] = useState(student), [name, setName] = useState("");
  if (!user.canDeleteStudents) return <div className="dialog-body">当前账号没有删除学生的权限。</div>;
  const path = "students/" + source.id, services = w.services.filter(s => s.studentId === source.id);
  return <FormShell key={source.version} submit="确认移入回收站" unchanged={name.trim() !== source.name.trim()}
    sources={[{ path, row: source, key: "expectedVersion" }]}
    onReload={([latest]) => { setSource(latest as Student); setName(""); }}
    save={(_, key, write) => write(path, "DELETE", { name: name.trim(), expectedVersion: source.version }, key)}
    after={() => go("students")} successMessage="学生已移入回收站">
    <div className="form-stack">
      <p>「{source.name}」及其 {services.length} 份服务将从工作台、学生档案、搜索和统计中移除。相关奖励也会从结算列表和工资月汇总中隐藏。</p>
      <p>教务主管或管理员可在「学生档案 → 回收站」恢复该档案和本次随档案移入的记录。</p>
      <label className="field"><span>输入学生全名以确认</span>
        <input name="name" autoComplete="off" value={name} onChange={e => setName(e.target.value)} required /></label>
    </div>
  </FormShell>;
}

function applicationDescription(service: Pick<Service, "projects" | "targets" | "phase" | "major">, catalogs: Catalog[]) {
  const projects = service.projects.map(id => labelOf(catalogs, id)).join("、") || "合同项目待补";
  return [projects, service.major, service.targets.join("、"), phases[service.phase]].filter(Boolean).join(" · ");
}

export function DeleteServiceButton({ student, service }: { student: Student; service: Service }) {
  const { user, open } = useSite();
  if (!user?.canDeleteStudents) return null;
  const label = service.serviceType === "teaching" ? "删除此授课服务" : "删除此申请服务";
  return <button className="btn delete-student" onClick={() => open(label, <DeleteService student={student} service={service} />)}>
    <Trash2 size={15} />{label}</button>;
}

function DeleteService({ student, service }: { student: Student; service: Service }) {
  const { user, w, go } = useSite();
  const [source, setSource] = useState(service);
  if (!user.canDeleteStudents) return null;
  const path = "services/" + source.id, teaching = source.serviceType === "teaching" ? source.teaching : undefined;
  const type = source.serviceType ?? "application", name = type === "teaching" ? "授课服务" : "申请服务";
  return <FormShell key={source.version} submit="确认移入回收站"
    sources={[{ path, row: source, key: "expectedVersion" }]} onReload={([latest]) => setSource(latest as Service)}
    save={(_, key, write) => write(path + "/" + type, "DELETE", {
      studentId: student.id, ...(teaching && { totalMinutes: teaching.totalMinutes }), expectedVersion: source.version,
    }, key)}
    after={() => go(studentPath(student.id))} successMessage={"这份" + name + "已移入回收站"}>
    <div className="form-stack">
      <p>将「{student.name}」的这份{name}移入回收站？</p>
      {teaching ? <p>总计 {durationLabel(teaching.totalMinutes)}，已授 {teachingBalance(teaching).used} 课时，{teaching.lessons.filter(l => !l.voided).length} 条授课总结。</p> : <>
        <p>{applicationDescription(source, w.catalogs)}</p>
        <p>这份服务有 {w.applications.filter(a => a.serviceId === source.id && !a.voided).length} 条学校申请、{w.entries.filter(e => e.serviceId === source.id && !e.voided).length} 条跟进。相关奖励会从结算列表和工资月汇总中隐藏。</p>
      </>}
      <p>可在「学生档案 → 回收站」单独恢复这份服务。</p>
    </div>
  </FormShell>;
}

export function StudentRecycleButton() {
  const { user, open } = useSite();
  if (!user?.canDeleteStudents) return null;
  return <button className="btn" onClick={() => open("学生回收站", <StudentRecycleBin />)}>
    <ArchiveRestore size={16} />回收站</button>;
}

const restoreRoutes = { student: "deleted-students", application: "deleted-application-services", teaching: "deleted-teaching-services" };
function recycledDescription(row: RecycledItem, catalogs: Catalog[]) {
  if (row.kind === "student") return "整份学生档案";
  if (row.kind === "teaching") return "授课服务 · " + durationLabel(row.totalMinutes) + " · " + row.lessonCount + " 条授课总结";
  return "申请服务 · " + applicationDescription(row, catalogs);
}

function StudentRecycleBin() {
  const { user, close, w } = useSite();
  const [rows, setRows] = useState<RecycledItem[] | null>(null), [error, setError] = useState("");
  const [selection, select] = useState<RecycledItem | null>(null), [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setRows(null); setError(""); select(null);
    if (user.canDeleteStudents) request<RecycledItem[]>("recycle-bin").then(list => { if (active) setRows(list); })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [user.id, user.canDeleteStudents, reload]);
  if (!user.canDeleteStudents) return <div className="dialog-body">当前账号没有查看回收站的权限。</div>;
  if (selection) return <FormShell key={selection.id} submit="确认恢复" cancelLabel="返回回收站"
    onCancel={() => setReload(i => i + 1)} successMessage={selection.kind === "student" ? "已恢复学生及关联记录" : "已恢复这份服务"}
    save={(_, key, write) => write(restoreRoutes[selection.kind] + "/" + selection.id + "/restore",
      "POST", { expectedVersion: selection.version }, key)}>
    {selection.kind === "student" ? <p>恢复「{selection.name}」的整份档案及本次随档案移入的记录？原有奖励会回到相应工资月份。</p> : <>
      <p>恢复「{selection.name}」的这份服务？</p>
      <p>{recycledDescription(selection, w.catalogs)}</p>
      {selection.kind === "application" && <p>所属学校申请、跟进及原工资月份的奖励会一并恢复。</p>}
    </>}
  </FormShell>;
  return <><div className="dialog-body">
    <ErrorBox message={error} />
    {rows === null ? !error && <p role="status" className="desk-loading">正在读取回收站…</p> : !rows.length ? <p>回收站为空。</p> :
      <div className="table-scroll"><table className="data-table"><thead><tr>
        <th>学生姓名</th><th>回收内容</th><th>删除时间</th><th>操作人</th><th>操作</th>
      </tr></thead><tbody>{rows.map(row => <tr key={row.id}>
        <td>{row.name}</td><td>{recycledDescription(row, w.catalogs)}</td>
        <td>{timeLabel(row.deletedAt)}</td><td>{row.deletedBy}</td>
        <td><button className="row-action" aria-label={"恢复" + row.name + (row.kind === "student" ? "" : "的" +
          (row.kind === "teaching" ? durationLabel(row.totalMinutes) + "授课服务" : recycledDescription(row, w.catalogs)))}
          onClick={() => select(row)}>恢复</button></td>
      </tr>)}</tbody></table></div>}
  </div><footer className="dialog-foot">
    <button className="btn" onClick={() => setReload(i => i + 1)}>刷新列表</button>
    <button className="btn" onClick={close}>关闭</button>
  </footer></>;
}
