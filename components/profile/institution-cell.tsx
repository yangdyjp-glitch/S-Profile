"use client";
import { useMemo, useRef, useState } from "react";
import { ChevronDown, LoaderCircle } from "lucide-react";
import { admissionsByService, workbenchGroup, workbenchGroups } from "../../lib/profile/list";
import { catalogOptionLabel, labelOf, serviceLabel, type Catalog, type Service, type Student } from "../../lib/profile/model";
import { compareStudentNames, type StudentListRow } from "../../lib/profile/student-list";
import { ApiError, ErrorBox, useSite } from "./ui";

export function institutionChoices(catalogs: Catalog[]) {
  return catalogs.filter(c => c.kind === "channel").sort((a, b) => compareStudentNames(a.name, b.name));
}

function InstitutionSelect({ student, service, channels, description }: {
  student: Student; service?: Service; channels: Catalog[]; description?: string;
}) {
  const { write, refresh, notice } = useSite();
  const [saving, setSaving] = useState<string | null>(null), [error, setError] = useState("");
  const beganAt = useRef<number | null>(null);
  const owner = service ?? student;
  const current = service ? service.channel : student.pendingInstitution || "";
  const canClear = !service || service.serviceType === "teaching" || !!service.missing?.includes("channel");
  const value = saving ?? current;
  const selected = channels.find(c => c.id === value);
  const shown = selected ? catalogOptionLabel(selected) : value ? "原机构待核对" : "机构待补";
  const name = ["修改签约机构", student.name, description].filter(Boolean).join(" · ");
  async function change(next: string) {
    if (saving !== null || next === current) return;
    const expectedVersion = beganAt.current ?? owner.version;
    beganAt.current = null;
    setSaving(next); setError("");
    try {
      await write((service ? "services/" : "students/") + owner.id + "/institution", "PATCH", { channel: next, expectedVersion });
      notice(student.name + "的签约机构已保存" + (service ? " · 手动指定" : ""));
    } catch (e) {
      const message = e instanceof ApiError ? e.message : "保存结果暂未确认，请刷新后核对";
      setError(message); notice(message);
      await refresh().catch(() => {});
    } finally { setSaving(null); }
  }
  return <>
    <div className="institution-choice" title={service ? "点击修改这份服务的签约机构" : "点击登记签约机构，建立首份服务时自动带入"}>
      <span aria-hidden="true">{shown}</span>{saving !== null
        ? <LoaderCircle className="spin" size={14} role="img" aria-label="正在保存" /> : <ChevronDown size={14} aria-hidden="true" />}
      <select className="cell-select" aria-label={name} aria-busy={saving !== null} disabled={saving !== null}
        value={value} onFocus={() => { beganAt.current = owner.version; }} onPointerDown={() => { beganAt.current = owner.version; }}
        onBlur={() => { beganAt.current = null; }} onChange={e => void change(e.currentTarget.value)}>
        <option value="" disabled={!canClear}>机构待补</option>
        {current && !channels.some(c => c.id === current) && <option value={current} disabled>原机构待核对</option>}
        {channels.filter(c => (c.active && !c.deleted) || c.id === current).map(c =>
          <option key={c.id} value={c.id} disabled={c.deleted || !c.active}>
            {catalogOptionLabel(c)}{!c.active && !c.deleted ? "（已停用）" : ""}
          </option>)}
      </select>
    </div>
    <ErrorBox message={error} />
  </>;
}

function ServiceInstitutions({ studentId }: { studentId: string }) {
  const { w, close } = useSite();
  const channels = useMemo(() => institutionChoices(w.catalogs), [w.catalogs]);
  const admissions = useMemo(() => admissionsByService(w.applications), [w.applications]);
  const student = w.students.find(s => s.id === studentId);
  const services = w.services.filter(s => s.studentId === studentId).sort((a, b) => a.id.localeCompare(b.id));
  return <><div className="dialog-body institution-services">
    <p className="form-intro">在对应服务下选择机构，选择后自动保存。其他服务保持原样。</p>
    {student && services.map((s, i) => {
      const description = ["第 " + (i + 1) + " 份", s.serviceType === "teaching" ? serviceLabel(s, w.catalogs) :
        [s.projects.map(p => labelOf(w.catalogs, p)).join("、") || "申请服务", workbenchGroups[workbenchGroup(s, admissions)],
          s.targets.join(" / "), s.major].filter(Boolean).join(" · ")].join(" · ");
      return <div className="institution-service" key={s.id}><strong>{description}</strong>
        <InstitutionSelect student={student} service={s} channels={channels} description={description} /></div>;
    })}
  </div><footer className="dialog-foot"><button type="button" className="btn primary" onClick={close}>完成</button></footer></>;
}

export function InstitutionCell({ row, channels }: { row: StudentListRow; channels: Catalog[] }) {
  const { open } = useSite();
  if (row.services.length <= 1)
    return <InstitutionSelect key={row.services[0]?.id ?? row.id} student={row.student} service={row.services[0]} channels={channels} />;
  return <button type="button" className="institution-choice" aria-label={"按服务修改签约机构 · " + row.name}
    aria-haspopup="dialog" title={"点击修改签约机构 · " + row.services.length + " 份服务"}
    onClick={() => open("修改签约机构 · " + row.name, <ServiceInstitutions studentId={row.id} />)}>
    {row.institutionName || "机构待补"}<ChevronDown size={14} aria-hidden="true" />
  </button>;
}
