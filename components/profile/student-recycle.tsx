"use client";
import { useEffect, useState } from "react";
import { ArchiveRestore, Trash2 } from "lucide-react";
import { durationLabel, taughtMinutes, timeLabel, type DeletedStudent, type DeletedTeachingService, type Service, type Student } from "../../lib/profile/model";
import { ErrorBox, FormShell, request, studentPath, useSite } from "./ui";

export function DeleteStudentButton({ student, label = "删除学生" }: { student: Student; label?: string }) {
  const { user, open } = useSite();
  if (!user?.canDeleteStudents) return null;
  return <button className="btn delete-student" onClick={() => open("删除学生档案", <DeleteStudent student={student} />)}>
    <Trash2 size={15} />{label}</button>;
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
      <p>教务主管或管理员可在「学生档案」的回收站恢复全部记录。原工资月份保持不变。</p>
      <label className="field"><span>输入学生全名以确认</span>
        <input name="name" autoComplete="off" value={name} onChange={e => setName(e.target.value)} required /></label>
    </div>
  </FormShell>;
}

export function DeleteTeachingServiceButton({ student, service }: { student: Student; service: Service }) {
  const { user, open } = useSite();
  if (!user?.canDeleteStudents) return null;
  return <button className="btn delete-student" onClick={() => open("删除此授课服务", <DeleteTeachingService student={student} service={service} />)}>
    <Trash2 size={15} />删除此授课服务</button>;
}

function DeleteTeachingService({ student, service }: { student: Student; service: Service }) {
  const { user, go } = useSite();
  const [source, setSource] = useState(service);
  if (!user.canDeleteStudents || !source.teaching) return null;
  const path = "services/" + source.id, teaching = source.teaching;
  const lessonCount = teaching.lessons.filter(lesson => !lesson.voided).length;
  return <FormShell key={source.version} submit="确认移入回收站"
    sources={[{ path, row: source, key: "expectedVersion" }]} onReload={([latest]) => setSource(latest as Service)}
    save={(_, key, write) => write(path + "/teaching", "DELETE", {
      studentId: student.id, totalMinutes: teaching.totalMinutes, expectedVersion: source.version,
    }, key)}
    after={() => go(studentPath(student.id))} successMessage="这份授课服务已移入回收站">
    <div className="form-stack">
      <p>将「{student.name}」的这份授课服务移入回收站？</p>
      <p>总时长 {durationLabel(teaching.totalMinutes)}，已授 {durationLabel(taughtMinutes(teaching))}，共 {lessonCount} 条授课总结。</p>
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

type BinRow = (DeletedStudent & { kind: "student" }) | (DeletedTeachingService & { kind: "teaching" });

function StudentRecycleBin() {
  const { user, close } = useSite();
  const [rows, setRows] = useState<BinRow[] | null>(null), [error, setError] = useState("");
  const [selection, select] = useState<BinRow | null>(null), [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setRows(null); setError(""); select(null);
    if (user.canDeleteStudents) Promise.all([
      request<DeletedStudent[]>("deleted-students"), request<DeletedTeachingService[]>("deleted-teaching-services"),
    ]).then(([students, services]) => {
      if (active) setRows([
        ...students.map(row => ({ ...row, kind: "student" as const })),
        ...services.map(row => ({ ...row, kind: "teaching" as const })),
      ].sort((a, b) => b.deletedAt.localeCompare(a.deletedAt)));
    })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [user.id, user.canDeleteStudents, reload]);
  if (!user.canDeleteStudents) return <div className="dialog-body">当前账号没有查看回收站的权限。</div>;
  if (selection) return <FormShell key={selection.id} submit="确认恢复" cancelLabel="返回回收站"
    onCancel={() => setReload(i => i + 1)} successMessage={selection.kind === "teaching" ? "已恢复这份授课服务" : "已恢复学生及关联记录"}
    save={(_, key, write) => write((selection.kind === "teaching" ? "deleted-teaching-services/" : "deleted-students/") + selection.id + "/restore",
      "POST", { expectedVersion: selection.version }, key)}>
    <p>{selection.kind === "teaching" ? <>恢复「{selection.name}」的 {durationLabel(selection.totalMinutes)} 授课服务及其 {selection.lessonCount} 条授课总结？</>
      : <>恢复「{selection.name}」后，服务、申请和跟进会重新显示，原有奖励也会回到相应工资月份。</>}</p>
  </FormShell>;
  return <><div className="dialog-body">
    <ErrorBox message={error} />
    {rows === null ? !error && <p role="status">正在读取回收站…</p> : !rows.length ? <p>回收站为空。</p> :
      <div className="table-scroll"><table className="data-table"><thead><tr>
        <th>学生姓名</th><th>回收内容</th><th>删除时间</th><th>操作人</th><th>操作</th>
      </tr></thead><tbody>{rows.map(row => <tr key={row.id}>
        <td>{row.name}</td><td>{row.kind === "teaching"
          ? <>授课服务 · {durationLabel(row.totalMinutes)} · {row.lessonCount} 条授课总结</> : "整份学生档案"}</td>
        <td>{timeLabel(row.deletedAt)}</td><td>{row.deletedBy}</td>
        <td><button className="row-action" aria-label={row.kind === "teaching" ? "恢复" + row.name + "的" + durationLabel(row.totalMinutes) + "授课服务" : "恢复" + row.name}
          onClick={() => select(row)}>恢复</button></td>
      </tr>)}</tbody></table></div>}
  </div><footer className="dialog-foot">
    <button className="btn" onClick={() => setReload(i => i + 1)}>刷新列表</button>
    <button className="btn" onClick={close}>关闭</button>
  </footer></>;
}
