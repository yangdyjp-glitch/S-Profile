"use client";
import { schoolTableLabel, schoolMatches } from "../../lib/profile/universities.mjs";
import { Fragment, useEffect, useState } from "react";
import {
  emptyApplication,
  labelOf,
  planStage,
  preparation,
  schoolStages,
  serviceIdentity,
  similarSchool, schoolChoices,
  tokyoDay,
  validFormal,
  type Application,
  type ApplicationPlan,
  type Catalog,
  type ProfessorSnapshot,
  type Service,
} from "../../lib/profile/model";
import {
  CatalogField,
  changed,
  FormShell,
  request,
  Select,
  Text,
  Toggle,
  useSite,
  useValues,
  type Binder,
} from "./ui";
import "./school-plans.css";

type Mode =
  | "outcome"
  | "add"
  | "edit"
  | "confirm"
  | "direct"
  | "result"
  | "withdraw"
  | "void"
  | "cancel"
  | "restore";
const titles = {
  add: "新增学校",
  outcome: "登记结果",
  edit: "编辑出愿信息",
  confirm: "确认已出愿",
  direct: "补录已出愿",
  result: "编辑已出愿",
  withdraw: "登记撤回",
  void: "作废误录",
  cancel: "取消计划",
  restore: "恢复计划",
};
function prefill(c: ProfessorSnapshot, catalogs: Catalog[]) {
  const schools = schoolChoices(catalogs.filter(
    (v) =>
      v.kind === "school" &&
      v.active &&
      !v.deleted &&
      c.school &&
      schoolMatches(v, c.school),
  ));
  return {
    professorId: c.id,
    school: schools.length === 1 ? schools[0].id : "",
    faculty: c.faculty,
    majorField: c.major,
    verifiedOffer: c.verifiedOffer || "",
  };
}
function ProfessorPicker({ s, b, snapshot }: { s: Service; b: Binder; snapshot?: ProfessorSnapshot }) {
  const { w } = useSite();
  const [contacts, setContacts] = useState<ProfessorSnapshot[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    request<ProfessorSnapshot[]>("services/" + s.id + "/plan-contacts")
      .then((rows) => {
        if (active) setContacts(rows);
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [s.id]);
  const items = snapshot ? [snapshot, ...contacts.filter((v) => v.id !== snapshot.id)] : contacts;
  const selected = items.find((v) => v.id === b.v.professorId);
  return (
    <div className="wide-field">
      <Select
        k="professorId"
        placeholder="直考或暂不关联"
        items={items.map((c) => [c.id, [c.name, schoolTableLabel(c.school), c.faculty].filter(Boolean).join(" · ")] as const)}
        b={{
          v: b.v,
          set: (key, id) => {
            const c = items.find((v) => v.id === id);
            if (!c) {
              b.set(key, "");
              b.set("verifiedOffer", "");
              return;
            }
            for (const [k, v] of Object.entries(prefill(c, w.catalogs))) b.set(k, v);
          },
        }}
      />
      {selected && <small>请核对教授、学校与研究科。学校未唯一匹配时，请手动选择。</small>}
      {error && <small role="alert">暂时无法读取教授联系记录，已保留原关联。</small>}
    </div>
  );
}
function ProjectField({ b, required = false }: { b: Binder; required?: boolean }) {
  return <CatalogField b={b} k="project" title="申请项目" kind="project" required={required} editable />;
}
export function SchoolStagePicker({ b, canSubmit }: { b: Binder; canSubmit: boolean }) {
  const selected = b.v.schoolStage === "submitted" && !canSubmit ? "planned" : b.v.schoolStage || "planned";
  return (
    <div className="school-stage-picker" role="group" aria-label="出愿状态">
      {Object.entries(schoolStages).map(([value, label]) => (
        <button key={value} type="button" data-stage={value} aria-pressed={value === selected}
          disabled={value === "submitted" && !canSubmit}
          onClick={() => b.set("schoolStage", value)}>{label}</button>
      ))}
    </div>
  );
}
function SubmissionDate({ b, old }: { b: Binder; old?: Application }) {
  return (
    <Text
      b={b}
      k="submittedOn"
      type="date"
      required={!old || !!old.submittedOn}
      hint={old && !old.submittedOn ? "历史日期不详可留空" : undefined}
    />
  );
}
function AdmissionFields({ b, old }: { b: Binder; old?: Application }) {
  if (!b.v.admitted) return null;
  return (
    <>
      <Text b={b} k="received" type="date" required={!old?.missing?.includes("received")} />
      <Toggle b={b} k="final" title="列为最终选择" />
      {b.v.final && (
        <>
          <Toggle b={b} k="needsOffer" title="此项目需要教授内诺" />
          {b.v.needsOffer && <Text b={b} k="offer" type="month" required={!old?.missing?.includes("offer")} />}
        </>
      )}
    </>
  );
}
export function PreparationFields({
  b,
  formal = false,
  old,
  results = false,
  service,
  snapshot,
}: {
  b: Binder;
  formal?: boolean;
  old?: Application;
  results?: boolean;
  service?: Service;
  snapshot?: ProfessorSnapshot;
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="form-grid school-fields">
      <CatalogField b={b} k="school" kind="school" required editable />
      <ProjectField b={b} required={formal && !old?.missing?.includes("project")} />
      <Text b={b} k="deadline" type="date" title="出愿截止日" />
      <Text b={b} k="guide" type="url" title="募集要项链接" placeholder="https://" />
      {formal && <SubmissionDate b={b} old={old} />}
      {results && (
        <>
          <Toggle b={b} k="admitted" title="已收到合格通知" />
          <AdmissionFields b={b} old={old} />
        </>
      )}
      <details className="wide-field school-extra" onToggle={(e) => setExpanded(e.currentTarget.open)}>
        <summary>更多信息{snapshot?.name && " · " + snapshot.name}</summary>
        {expanded && (
          <div className="form-grid">
            {service && <ProfessorPicker s={service} b={b} snapshot={snapshot} />}
            <Text b={b} k="faculty" />
            <Text b={b} k="majorField" />
            <Text b={b} k="program" />
            <Text b={b} k="intake" type="month" hint="4 月或 10 月" />
            <Text b={b} k="workMonth" type="month" />
            <Text b={b} k="verifiedOffer" type="month" />
            <Text b={b} k="remarks" type="area" title="备注" wide />
          </div>
        )}
      </details>
    </div>
  );
}
type EditorProps = {
  s: Service;
  mode: Mode;
  plan?: ApplicationPlan;
  app?: Application;
  contact?: ProfessorSnapshot;
  outcome?: string;
  onDismiss?: () => void;
};
const outcomeOf = (a: Application) => (a.admitted ? "合格" : a.rejected ? "不合格" : "等待结果");
const canSubmit = (s: Service) => s.status !== "未开始" && s.phase !== "paused" && s.phase !== "completed";
export function PlanEditor({ s, mode, plan, app, contact, outcome, onDismiss }: EditorProps) {
  const { w } = useSite();
  const old = plan || app;
  const quick = mode === "confirm" || mode === "outcome";
  const editing = ["add", "direct", "edit", "result"].includes(mode);
  const singleProject = s.projects.length === 1 ? s.projects[0] : "";
  const b = useValues({
    ...preparation,
    ...emptyApplication,
    ...old,
    project: old ? old.project || (mode === "confirm" ? singleProject : "") : singleProject,
    submittedOn: app ? app.submittedOn || "" : tokyoDay(),
    ...(contact ? prefill(contact, w.catalogs) : {}),
    ...(outcome && {
      admitted: outcome === "合格",
      rejected: outcome === "不合格",
      received: outcome === "合格" ? tokyoDay() : "",
      final: false,
    }),
  });
  const formal = !!app || mode === "confirm" || mode === "direct" || (mode === "add" && b.v.schoolStage === "submitted");
  const cat = (id: string) => labelOf(w.catalogs, id, "待定");
  const patch = mode === "result" || mode === "edit" || mode === "outcome";
  const path = old
    ? (plan ? "plans/" : "applications/") + old.id + (patch ? "" : "/" + mode)
    : "services/" + s.id + (formal ? "/applications" : "/plans");
  const duplicate =
    editing &&
    b.v.school &&
    (!old ||
      ["school", "project", "program", "intake", "faculty", "majorField"].some(
        (k) => b.v[k] !== (old[k as keyof typeof old] || ""),
      )) &&
    [...(w.plans || []).filter((p) => p.state === "active"), ...w.applications.filter(validFormal)].find(
      (v) => v.serviceId === s.id && v.id !== old?.id && similarSchool(v, b.v, w.catalogs),
    );
  const keys =
    mode === "confirm"
      ? ["project", "submittedOn"]
      : mode === "outcome"
        ? ["admitted", "rejected", "received", "final", "needsOffer", "offer"]
        : [
            ...Object.keys(preparation),
            ...(formal ? ["submittedOn"] : []),
            ...(app ? Object.keys(emptyApplication) : []),
          ];
  if (!w.planAccess?.services.includes(s.id))
    return <p className="context-note">当前账号已无权编辑这份服务的学校记录。</p>;
  const values = editing || quick ? changed(old, b.v, keys) : { reason: b.v.reason, withdrawnOn: b.v.withdrawnOn };
  return (
    <FormShell
      submit={mode === "add" ? (formal ? "保存已出愿" : b.v.schoolStage === "processing" ? "保存出愿中" : "保存拟出愿") : patch ? "保存" : titles[mode]}
      unchanged={!!duplicate || (patch && !Object.keys(values).length)}
      onDismiss={onDismiss}
      save={(_, key, write) =>
        write(
          path,
          patch ? "PATCH" : "POST",
          {
            expectedVersion: old?.version ?? s.version,
            serviceVersion: s.version,
            studentId: s.studentId,
            ...(mode === "add" && !formal && { stage: b.v.schoolStage || "planned" }),
            ...values,
          },
          key,
        )
      }
    >
      {!onDismiss && (
        <p className="context-note">
          <strong>{w.students.find((st) => st.id === s.studentId)?.name}</strong> ·{" "}
          {serviceIdentity(s, w.catalogs, w.services)}
        </p>
      )}
      {editing ? (
        <>
          {mode === "add" && <SchoolStagePicker b={b} canSubmit={canSubmit(s)} />}
          <PreparationFields
            b={b}
            formal={formal}
            old={app}
            service={s}
            snapshot={old?.professor || contact}
            results={!!app?.admitted}
          />
          {duplicate && (
            <p role="alert" className="context-note">
              {cat(duplicate.school)}已有{"state" in duplicate ? schoolStages[planStage(duplicate)] : "已出愿"}
              记录。请在原记录上修改，或在更多信息中区分项目和批次。
            </p>
          )}
        </>
      ) : quick ? (
        <div className="school-quick">
          <strong>
            {cat(old!.school)} · {outcome || "已出愿"}
          </strong>
          {mode === "confirm" && (
            <>
              {!plan?.project && <ProjectField b={b} required />}
              <SubmissionDate b={b} />
            </>
          )}
          {outcome === "合格" && <Text b={b} k="received" type="date" required />}
          {app?.admitted && <span>保存后将移除这所学校的合格记录和最终选择。</span>}
        </div>
      ) : (
        <>
          <p className="context-note">
            {cat(old!.school)} · {cat(old!.project)} {old!.faculty} {old!.program} {old!.intake}
          </p>
          {mode === "void" && <p>仅用于误录。作废后不计正式条数，有原计划时自动恢复。</p>}
          {mode === "withdraw" && (
            <>
              <p>实际递交后撤回仍计入历史递交。</p>
              <Text b={b} k="withdrawnOn" type="date" required />
            </>
          )}
          {(mode === "void" || mode === "withdraw") && (
            <Text b={b} k="reason" title={mode === "void" ? "作废原因" : "撤回原因"} type="area" required />
          )}
          {mode === "cancel" && <p>取消后可在学校列表下方恢复。</p>}
        </>
      )}
    </FormShell>
  );
}
export function AddContactPlan({ contact, service }: { contact: ProfessorSnapshot; service: string }) {
  const { w, open } = useSite();
  const s = w.services.find((v) => v.id === service);
  return s && s.phase !== "completed" && w.planAccess?.services.includes(service) ? (
    <button
      className="btn plan-add-contact"
      onClick={() => open(titles.add, <PlanEditor s={s} mode="add" contact={contact} />, true)}
    >
      加入拟出愿
    </button>
  ) : null;
}
export function SchoolPlans({ s }: { s: Service }) {
  const { w, open, write, notice, refresh } = useSite();
  const focus = location.hash.split("/")[5];
  const [draft, setEditing] = useState<EditorProps>();
  const [pending, setPending] = useState<{ id: string; stage: "planned" | "processing" }>();
  useEffect(() => {
    if (!focus) return;
    const frame = requestAnimationFrame(() => {
      const target = document.getElementById("school-" + focus);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [focus]);
  if (!w.planAccess?.services.includes(s.id))
    return <p className="context-note">学校申请仅本服务负责教务、教务主管和管理员可见。</p>;
  const plans = (w.plans || []).filter((p) => p.serviceId === s.id);
  const active = plans.filter((p) => p.state === "active");
  const processing = active.filter((p) => planStage(p) === "processing").length;
  const cancelled = plans.filter((p) => p.state === "cancelled");
  const apps = w.applications.filter((a) => a.serviceId === s.id && !a.voided);
  const current = apps.filter((a) => !a.withdrawnOn);
  const withdrawn = apps.filter((a) => a.withdrawnOn);
  const rows = [...active, ...current].sort(
    (a, b) => (a.deadline || "9999").localeCompare(b.deadline || "9999") || a.id.localeCompare(b.id),
  );
  const done = s.phase === "completed";
  const cat = (v: string) => labelOf(w.catalogs, v, "待定");
  const show = (mode: Mode, plan?: ApplicationPlan, app?: Application, outcome?: string) => {
    const props = { s, mode, plan, app, outcome };
    if (["edit", "result", "confirm", "outcome"].includes(mode)) setEditing(props);
    else open(titles[mode], <PlanEditor {...props} />, mode === "add");
  };
  const editId = draft?.plan?.id || draft?.app?.id;
  const editing = editId && rows.some((row) => row.id === editId) ? draft : undefined;
  const busy = !!editing || !!pending;
  async function changeStage(plan: ApplicationPlan, stage: string) {
    if (busy || stage === planStage(plan)) return;
    if (stage === "submitted") return show("confirm", plan);
    if (stage !== "planned" && stage !== "processing") return;
    setPending({ id: plan.id, stage });
    try {
      await write("plans/" + plan.id, "PATCH", {
        expectedVersion: plan.version, serviceVersion: s.version, studentId: s.studentId, stage,
      });
      notice(cat(plan.school) + "已转为" + schoolStages[stage]);
    } catch (error) {
      const message = error instanceof Error ? error.message : "保存失败，请刷新后核对出愿状态";
      notice(message);
      await refresh().catch(() => notice(message));
    } finally {
      setPending(undefined);
    }
  }
  return (
    <div id="school-list" tabIndex={-1} className="school-list">
      <header>
        <div>
          <span className="school-stage" data-stage="planned">拟出愿 {active.length - processing}</span>
          <span className="school-stage" data-stage="processing">出愿中 {processing}</span>
          <span className="school-stage" data-stage="submitted">已出愿 {current.filter(validFormal).length}</span>
        </div>
        {!done && (
          <button className="btn primary" disabled={busy} onClick={() => show("add")}>
            新增学校
          </button>
        )}
      </header>
      {active.length > 0 && !canSubmit(s) && !done && (
        <p className="context-note">
          {s.phase === "paused" ? "恢复服务后可登记递交。" : "登记递交前，请先将学生状况改为当期申请或延期。"}
        </p>
      )}
      {!rows.length ? (
        <p className="school-empty">暂无出愿学校</p>
      ) : (
        <table className="school-table" aria-label="出愿学校">
          <thead>
            <tr>
              {["学校", "申请项目", "出愿截止日", "募集要项", "出愿状态", "出愿完成时间", "结果", "操作"].map((t) => (
                <th key={t} scope="col">
                  {t}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const plan = "state" in row ? row : undefined;
              const app = "voided" in row ? row : undefined;
              const name = cat(row.school);
              const selected = editId === row.id;
              const stage = !plan || (selected && editing?.mode === "confirm") ? "submitted"
                : pending?.id === row.id ? pending.stage : planStage(plan);
              const edit = () => show(plan ? "edit" : "result", plan, app);
              const editable = !plan || !done;
              const guide =
                row.guide && /^https?:\/\//i.test(row.guide) && URL.canParse(row.guide) ? row.guide : "";
              return (
                <Fragment key={row.id}>
                  <tr tabIndex={-1} id={"school-" + row.id} className={selected ? "editing" : undefined}>
                    <td data-label="学校">
                      <strong>{name}</strong>
                      {row.faculty && <small>{row.faculty}</small>}
                    </td>
                    <td data-label="申请项目">
                      {cat(row.project)}
                      <small>
                        {[row.program, row.majorField, row.intake, row.professor?.name]
                          .filter(Boolean)
                          .join(" · ")}
                      </small>
                    </td>
                    <td data-label="出愿截止日">{row.deadline || "—"}</td>
                    <td data-label="募集要项">
                      {guide ? (
                        <a
                          className="link"
                          href={guide}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={guide}
                          aria-label={"打开" + name + "募集要项"}
                        >
                          查看 ↗
                        </a>
                      ) : editable ? (
                        <button
                          className="link"
                          disabled={busy}
                          onClick={edit}
                          aria-label={"补充" + name + "募集要项链接"}
                        >
                          添加链接
                        </button>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td data-label="出愿状态">
                      {plan && !done && s.phase !== "paused" ? (
                        <select
                          aria-label={name + "出愿状态"}
                          aria-busy={pending?.id === row.id}
                          disabled={busy}
                          className="school-stage"
                          data-stage={stage}
                          value={stage}
                          onChange={(e) => void changeStage(plan, e.currentTarget.value)}
                        >
                          {Object.entries(schoolStages).map(([value, label]) =>
                            <option key={value} value={value} disabled={value === "submitted" && !canSubmit(s)}>{label}</option>
                          )}
                        </select>
                      ) : (
                        <span className="school-stage" data-stage={stage}>{schoolStages[stage]}</span>
                      )}
                    </td>
                    <td data-label="出愿完成时间">{app?.submittedOn || "—"}</td>
                    <td data-label="结果">
                      {app ? (
                        <>
                          <select
                            aria-label={name + "结果"}
                            value={(selected && editing?.outcome) || outcomeOf(app)}
                            data-result={outcomeOf(app)}
                            disabled={busy}
                            onChange={(e) => show("outcome", undefined, app, e.currentTarget.value)}
                          >
                            <option>等待结果</option>
                            <option>合格</option>
                            <option>不合格</option>
                          </select>
                          {app.admitted && (
                            <small>{[app.received, app.final && "最终选择"].filter(Boolean).join(" · ")}</small>
                          )}
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td data-label="操作">
                      {editable && (
                        <div className="school-actions">
                          <button className="link" disabled={busy} onClick={edit} aria-label={"编辑" + name}>
                            编辑
                          </button>
                          {plan ? (
                            <button className="link" disabled={busy} onClick={() => show("cancel", plan)}>
                              取消计划
                            </button>
                          ) : (
                            <details>
                              <summary>更多</summary>
                              <button
                                className="link"
                                disabled={busy}
                                onClick={() => show("withdraw", undefined, app)}
                              >
                                登记撤回
                              </button>
                              <button
                                className="link"
                                disabled={busy}
                                onClick={() => show("void", undefined, app)}
                              >
                                作废误录
                              </button>
                            </details>
                          )}
                        </div>
                      )}
                    </td>
                  </tr>
                  {selected && editing && (
                    <tr className="school-inline">
                      <td colSpan={8}>
                        <PlanEditor {...editing} onDismiss={() => setEditing(undefined)} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      )}
      {!!(cancelled.length + withdrawn.length) && (
        <details className="school-history">
          <summary>已取消和已撤回（{cancelled.length + withdrawn.length}）</summary>
          {cancelled.map((p) => (
            <div key={p.id}>
              {cat(p.school)} · {cat(p.project)} {p.program} {p.intake} · {schoolStages[planStage(p)]}（已取消）
              {!done && (
                <button className="link" disabled={busy} onClick={() => show("restore", p)}>
                  恢复计划
                </button>
              )}
            </div>
          ))}
          {withdrawn.map((a) => (
            <div key={a.id}>
              {cat(a.school)} · {cat(a.project)} {a.program} {a.intake} · {a.submittedOn} 递交 · {a.withdrawnOn}{" "}
              撤回 {a.withdrawalReason}
            </div>
          ))}
        </details>
      )}
    </div>
  );
}
