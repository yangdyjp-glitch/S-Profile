"use client";
import { useEffect, useState } from "react";
import { ArchiveRestore, Trash2 } from "lucide-react";
import { timeLabel, type DeletedStudent, type Student } from "../../lib/profile/model";
import { ErrorBox, FormShell, request, useSite } from "./ui";

export function DeleteStudentButton({ student }: { student: Student }) {
  const { user, open } = useSite();
  if (!user?.canDeleteStudents) return null;
  return <button className="btn delete-student" onClick={() => open("删除学生档案", <DeleteStudent student={student} />)}>
    <Trash2 size={15} />删除学生</button>;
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

export function StudentRecycleButton() {
  const { user, open } = useSite();
  if (!user?.canDeleteStudents) return null;
  return <button className="btn" onClick={() => open("学生回收站", <StudentRecycleBin />)}>
    <ArchiveRestore size={16} />回收站</button>;
}

function StudentRecycleBin() {
  const { user, close } = useSite();
  const [rows, setRows] = useState<DeletedStudent[] | null>(null), [error, setError] = useState("");
  const [selection, select] = useState<DeletedStudent | null>(null), [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    setRows(null); setError(""); select(null);
    if (user.canDeleteStudents) request<DeletedStudent[]>("deleted-students")
      .then(list => { if (active) setRows(list); })
      .catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [user.id, user.canDeleteStudents, reload]);
  if (!user.canDeleteStudents) return <div className="dialog-body">当前账号没有查看回收站的权限。</div>;
  if (selection) return <FormShell key={selection.id} submit="确认恢复" cancelLabel="返回回收站"
    onCancel={() => setReload(i => i + 1)} successMessage="已恢复学生及关联记录"
    save={(_, key, write) => write("deleted-students/" + selection.id + "/restore", "POST", { expectedVersion: selection.version }, key)}>
    <p>恢复「{selection.name}」后，服务、申请和跟进会重新显示，原有奖励也会回到相应工资月份。</p>
  </FormShell>;
  return <><div className="dialog-body">
    <ErrorBox message={error} />
    {rows === null ? !error && <p role="status">正在读取回收站…</p> : !rows.length ? <p>回收站为空。</p> :
      <div className="table-scroll"><table className="data-table"><thead><tr>
        <th>学生姓名</th><th>删除时间</th><th>操作人</th><th>操作</th>
      </tr></thead><tbody>{rows.map(row => <tr key={row.id}>
        <td>{row.name}</td><td>{timeLabel(row.deletedAt)}</td><td>{row.deletedBy}</td>
        <td><button className="row-action" aria-label={"恢复" + row.name} onClick={() => select(row)}>恢复</button></td>
      </tr>)}</tbody></table></div>}
  </div><footer className="dialog-foot">
    <button className="btn" onClick={() => setReload(i => i + 1)}>刷新列表</button>
    <button className="btn" onClick={close}>关闭</button>
  </footer></>;
}
