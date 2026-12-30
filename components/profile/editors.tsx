"use client";
import { schoolLabel } from "../../lib/profile/universities.mjs";
import { managesAcademics } from "../../lib/profile/account-access.mjs";
import { PlanEditor, PreparationFields, SchoolStagePicker } from "./school-plans";
import { Fragment, useId } from "react";
import { Plus } from "lucide-react";
import { orderChannel, studentNameKey, type CrmOrder } from "../../lib/profile/crm-orders";
import { CrmImportFields, CrmImportSource, useCrmOrderImport } from "./crm-import";
import {
  choices,
  closureKinds,
  emptyApplication, preparation,
  emptyService,
  emptyStudent,
  englishExams,
  labels,
  languageScoreKeys,
  languageStatus,
  passwordLength,
  phases,
  tokyoDay,
  type Account,
  type Application,
  type Catalog,
  type Entry,
  type EntryKind,
  type Kind,
  type Service,
  type Student,
} from "../../lib/profile/model";
import {
  CatalogField,
  changed,
  FormShell,
  IntakeChoices,
  request,
  Select,
  studentPath,
  Text,
  Toggle,
  useSite,
  useValues,
  type Binder,
  type Values,
} from "./ui";
export function LanguageFields({ b }: { b: Binder }) {
  return (
    <fieldset className="language-fields wide-field">
      <legend>语言情况</legend>
      <output>{languageStatus(b.v)}</output>
      <div className="form-grid">
        <Select b={b} k="jlpt" items={choices.jlpt} placeholder="未填写" />
        {englishExams.map((exam) => <Text key={exam} b={b} k={exam} type="number" />)}
      </div>
    </fieldset>
  );
}
function studentFormKeys(user: Account) {
  return Object.keys(emptyStudent).filter(k => k !== "manager" || managesAcademics(user));
}
function StudentFields({ b, old, showName = true }: { b: Binder; old?: Student; showName?: boolean }) {
  const { user } = useSite();
  const req = (k: string) => !old?.missing?.includes(k);
  return (
    <div className="form-grid">
      {showName && <Text b={b} k="name" required />}
      <Text b={b} k="orderMonth" type="month" required={req("orderMonth")} />
      <Select
        b={b}
        k="location"
        items={choices.location}
        required={req("location")}
      />
      {managesAcademics(user) && <CatalogField b={b} k="manager" kind="manager" />}
      <LanguageFields b={b} />
    </div>
  );
}
export function StudentEditor({ old, field, onDismiss }: {
  old?: Student; field?: "name" | "orderMonth" | "language"; onDismiss?: () => void;
}) {
  const b = useValues(old || emptyStudent),
    { go, user } = useSite();
  const keys = field === "language" ? [...languageScoreKeys] : field ? [field] : studentFormKeys(user);
  const updates = changed(old, b.v, keys);
  return (
    <FormShell
      unchanged={!!field && !Object.keys(updates).length}
      onDismiss={onDismiss}
      sources={
        old
          ? [{ path: "students/" + old.id, row: old, key: "expectedVersion" }]
          : []
      }
      save={(vs, key, write) =>
        write(
          old ? "students/" + old.id : "students",
          old ? "PATCH" : "POST",
          {
            ...updates,
            expectedVersion: old?.version,
            ...vs,
          },
          key,
        )
      }
      after={(r) => {
        if (!old) go(studentPath(r.id));
      }}
    >
      {field === "name" && <Text b={b} k="name" required />}
      {field === "orderMonth" && <Text b={b} k="orderMonth" type="month" required={!old?.missing?.includes("orderMonth")} />}
      {field === "language" && <LanguageFields b={b} />}
      {!field && !old && !managesAcademics(user) && <p className="context-note">建档后由教务主管或管理员分配学管。</p>}
      {!field && <StudentFields b={b} old={old} />}
    </FormShell>
  );
}
export type ServiceListField = "major" | "projects" | "statusTargets" | "targets";
export type ServiceEditField = ServiceListField | "original" | "special" | "notes";
type ServiceFormKey = keyof typeof emptyService;
const serviceEditHeadings: Partial<Record<ServiceFormKey, string>> = {
  channel: "合同与目标",
  status: "工作进度",
  special: "特记与备注",
};
function serviceFormKeys(v: Values, field?: ServiceEditField | "progress"): ServiceFormKey[] {
  const statusFields: ServiceFormKey[] = !field || v.status === "延期" ? ["status", "targets"] : ["status"];
  if (!field) return [
    "channel", "teacher", "projects", "major", "original", ...statusFields,
    "collection", "production", "progress", "risk", "publication", "special", "notes",
  ];
  if (field === "statusTargets") return ["status", "targets"];
  if (field === "progress") {
    return ["progress", ...statusFields];
  }
  return [field];
}
function ServiceField({ b, k, old, quick }: { b: Binder; k: ServiceFormKey; old?: Service; quick: boolean }) {
  const required = !old?.missing?.includes(k);
  switch (k) {
    case "channel":
      return <CatalogField b={b} k={k} kind="channel" required={required} editable />;
    case "teacher":
      return <CatalogField b={b} k={k} kind="teacher" />;
    case "projects":
      return <CatalogField b={b} k={k} kind="project" required={required} multiple editable />;
    case "major":
      return <Text b={b} k={k} type={quick ? "area" : "text"} wide required={required} />;
    case "original":
      return <IntakeChoices b={b} k={k} existing={old?.original} required={required} />;
    case "targets":
      return <IntakeChoices b={b} k={k} existing={old?.targets} required={required && b.v.status === "延期"} />;
    case "status":
      return <Select b={b} k={k} required={required}
        disabled={old?.phase === "paused" || old?.phase === "completed"}
        items={old?.status === "暂停中" ? [...choices.status, "暂停中"] : choices.status} />;
    case "special":
    case "notes":
      return <Text b={b} k={k} type="area" wide />;
    default:
      return <Select b={b} k={k} items={choices[k]} required={required} />;
  }
}
function SchoolFields({ b, old }: { b: Binder; old?: Application }) {
  return (
    <div className="form-grid">
      <CatalogField b={b} k="school" kind="school" editable required />
      <CatalogField
        b={b}
        k="project"
        kind="project"
        required={!old?.missing?.includes("project")}
        editable
      />
      <Text b={b} k="program" wide />
      <Text b={b} k="intake" type="month" hint="4 月或 10 月，可待定" />
      <Text b={b} k="deadline" type="date" />
      <Text b={b} k="workMonth" type="month" />
      <div className="wide-field">
        <Toggle b={b} k="admitted" title="已收到合格通知书" />
      </div>
      {b.v.admitted && (
        <>
          <Text
            b={b}
            k="received"
            type="date"
            required={!old?.missing?.includes("received")}
          />
          <Toggle b={b} k="final" title="列为最终选择" />
          {b.v.final && (
            <>
              <Toggle b={b} k="needsOffer" title="此项目需要教授内诺" />
              {b.v.needsOffer && (
                <Text
                  b={b}
                  k="offer"
                  type="month"
                  required={!old?.missing?.includes("offer")}
                />
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
function ClosureFields({ b, allowAdmission = true }: { b: Binder; allowAdmission?: boolean }) {
  return (
    <div className="form-grid">
      <Select
        b={b}
        k="kind"
        title="完成情况"
        required
        items={Object.entries(closureKinds).filter(([kind]) => allowAdmission || kind !== "admission")}
      />
      {b.v.kind === "refund" && (
        <Toggle b={b} k="confirmed" title="已确认约定应退款全部退清" />
      )}
      {b.v.kind === "abandoned" && (
        <Toggle b={b} k="confirmed" title="已明确终止服务且不退款" />
      )}
      <Text
        b={b}
        k="note"
        title={b.v.kind === "refund" ? "退款说明" : "结案说明"}
        type="area"
        wide
        required={b.v.kind === "refund"}
      />
    </div>
  );
}
export function ServiceEditor({
  old,
  studentId,
  order,
  field,
  progressChange,
  initialStatus,
  onDismiss,
}: {
  old?: Service;
  studentId?: string;
  order?: CrmOrder;
  field?: ServiceEditField;
  progressChange?: { value: string; dismiss: () => void };
  initialStatus?: string;
  onDismiss?: () => void;
}) {
  const { w, user, go, open } = useSite();
  const crm = useCrmOrderImport(studentId);
  const sourceOrder = crm.active ? crm.order : order,
    draftKey = crm.active ? "crm/" + (crm.order?.order_no ?? "") : "manual",
    matches = order ? w.students.filter(s => studentNameKey(s.name) === studentNameKey(order.student_name)) : w.students,
    archive = studentId || (order && matches.length === 1 ? matches[0].id : ""),
    preset = sourceOrder ? w.catalogs.find(c => c.kind === "project" && c.active && !c.deleted && c.name === sourceOrder.product) : undefined,
    form = useValues(old ? { ...old, progress: progressChange?.value ?? old.progress,
      status: progressChange ? "" : initialStatus ?? old.status } : sourceOrder ? { ...emptyService,
        channel: orderChannel(sourceOrder,w.catalogs), projects: preset ? [preset.id] : [] } : emptyService, draftKey),
    st = useValues(sourceOrder ? { ...emptyStudent, name: sourceOrder.student_name,
      orderMonth: sourceOrder.signed_day.slice(0,7) } : emptyStudent, draftKey),
    mode = useValues({
      mode: archive ? "existing" : "new",
      studentId: archive,
      phase: "progress",
      reason: "",
    }, draftKey),
    cl = useValues({ kind: "", note: "", confirmed: false }, draftKey),
    school = useValues(w.planAccess ? { ...preparation, ...emptyApplication, submittedOn: tokyoDay(), project: undefined } : emptyApplication, draftKey);
  if (crm.denied) return null;
  const selectedStudentId = crm.active ? crm.archiveId : mode.v.mode === "existing" ? mode.v.studentId : "";
  const pendingInstitution = !old && !form.v.channel && selectedStudentId
    ? w.students.find(s => s.id === selectedStudentId)?.pendingInstitution : undefined;
  const b = pendingInstitution && w.catalogs.some(c => c.id === pendingInstitution && c.kind === "channel" && c.active && !c.deleted)
    ? { ...form, v: { ...form.v, channel: pendingInstitution } as Values } : form;
  const canAssign = managesAcademics(user);
  const canAddSchool = !w.planAccess || w.planAccess.manager;
  const needApp = !old && canAddSchool && mode.v.phase === "completed" && cl.v.kind === "admission";
  const app = w.planAccess ? { ...school, v: { ...school.v,
    project: school.v.project ?? (b.v.projects.length === 1 ? b.v.projects[0] : ""),
  } } : school;
  const addingSchool = w.planAccess?.manager && !old && mode.v.phase !== "completed" && mode.v.addSchool;
  const canSubmit = mode.v.phase !== "paused" && b.v.status !== "未开始";
  const newFormal = addingSchool && canSubmit && mode.v.schoolStage === "submitted";
  const newPlan = addingSchool && !newFormal;
  const editedField = progressChange ? "progress" : field;
  const keys = serviceFormKeys(b.v, editedField).filter(k => k !== "teacher" || canAssign);
  const quick = !!editedField;
  const values = { ...b.v, targets: b.v.targets.filter(Boolean) };
  const updates = changed(old, values, keys);
  const hasChanges = Object.keys(updates).length > 0;
  const statusAction = field === "statusTargets" && old &&
    (old.phase === "paused" ? { action: "resume", label: "恢复服务" } :
      old.phase === "completed" ? { action: "reopen", label: "撤回误结案" } : undefined);
  const serviceFields = (
    <div className={quick ? "form-stack" : "form-grid"}>
      {keys.map((k) => {
        if (progressChange && k === "progress") return null;
        if (progressChange && k === "status") return (
          <Select key={k} b={b} k={k} items={choices.status.filter((status) => status !== "未开始")} required autoFocus />
        );
        const heading = old && !quick ? serviceEditHeadings[k] : undefined;
        return (
          <Fragment key={k}>
            {heading && <h3 className="form-head wide-field">{heading}</h3>}
            <ServiceField k={k} b={b} old={old} quick={quick} />
            {k === "status" && statusAction && old && (
              <button type="button" className="link" disabled={hasChanges}
                title={hasChanges ? "请先保存目标时间" : undefined}
                onClick={() => open(statusAction.label, <ActionEditor s={old} action={statusAction.action} />)}>
                {statusAction.label}
              </button>
            )}
          </Fragment>
        );
      })}
    </div>
  );
  return (
    <FormShell
      unchanged={crm.active ? !crm.ready : !!old && !hasChanges}
      successMessage={crm.active ? "申请服务已建立并关联 CRM 订单" : "已保存"}
      onDismiss={onDismiss ?? progressChange?.dismiss}
      sources={old ? [{ path: "services/" + old.id, row: old, key: "expectedVersion" }] : []}
      submit={old ? "保存修改" : "建立服务"}
      after={(r) => {
        if (!old) go(studentPath(r.studentId, r.id));
      }}
      save={(vs, key, write) => {
        if (!old) {
          const student = changed(undefined, st.v, studentFormKeys(user));
          const payload = { phase: mode.v.phase, reason: mode.v.reason, closure: cl.v,
            applications: needApp ? [app.v] : newFormal ? [changed(undefined, app.v, [...Object.keys(preparation), "submittedOn"])] : [],
            ...(newPlan && { plans: [{ ...changed(undefined, app.v, Object.keys(preparation)),
              stage: mode.v.schoolStage === "processing" ? "processing" : "planned" }] }) };
          if (crm.active) {
            if (!crm.order || !crm.ready) throw new Error("请选择申请订单并核对学生档案");
            return write("crm-orders/" + encodeURIComponent(crm.order.order_no) + "/application-service", "POST", {
              ...payload, studentId: crm.archiveId, student: { ...student, name: crm.order.student_name },
              service: { ...updates, serviceType: "application" },
            }, key);
          }
          return write("services", "POST", {
            ...payload, crmOrderNo: order?.order_no, studentId: mode.v.mode === "existing" ? mode.v.studentId : "",
            student, service: updates,
          }, key);
        }
        return write("services/" + old.id, "PATCH", {
          ...updates, expectedVersion: vs.expectedVersion ?? old.version,
        }, key);
      }}
    >
      {busy => (
        <>
          {!old && !order && <CrmImportSource draft={crm} busy={busy} />}
          {crm.active ? (
            <>
              <div className="form-grid"><CrmImportFields type="application" draft={crm} busy={busy} /></div>
              {crm.order && !crm.archiveId && !crm.matches.length && (
                <>
                  <h3 className="form-head">学生档案</h3>
                  <StudentFields b={st} showName={false} />
                </>
              )}
            </>
          ) : !old && (
            <>
              <h3 className="form-head">学生档案</h3>
              <div className="segmented">
                <button type="button" disabled={!!studentId} className={mode.v.mode === "new" ? "selected" : ""}
                  onClick={() => mode.set("mode", "new")}>新学生</button>
                <button type="button" className={mode.v.mode === "existing" ? "selected" : ""}
                  onClick={() => mode.set("mode", "existing")}>已有档案</button>
              </div>
              {mode.v.mode === "new" ? (
                <StudentFields b={st} />
              ) : (
                <Select b={mode} k="studentId" title="选择学生" required disabled={!!studentId}
                  items={matches.map(s => [s.id, s.name] as const)} />
              )}
            </>
          )}
          {(!crm.active || crm.order) && (
            <>
              {!old && <h3 className="form-head">本次服务</h3>}
              {!old && !canAssign && <p className="context-note">
                {selectedStudentId ? "保留原学管，新服务的教务由教务主管或管理员分配。" : "建档后由教务主管或管理员分配教务和学管。"}
              </p>}
              {serviceFields}
              {!old && (
                <>
                  <h3 className="form-head">建档阶段</h3>
                  <Select b={mode} k="phase" items={Object.entries(phases)} required />
                  {mode.v.phase === "paused" && <Text b={mode} k="reason" title="暂停原因" type="area" />}
                  {mode.v.phase === "completed" && <ClosureFields b={cl} allowAdmission={canAddSchool} />}
                  {w.planAccess?.manager && mode.v.phase!=="completed" && <>
                    <Toggle b={mode} k="addSchool" title="同时新增学校" />
                    {addingSchool && <>
                      <SchoolStagePicker b={mode} canSubmit={canSubmit} />
                      <PreparationFields b={app} formal={newFormal} />
                    </>}
                  </>}
                  {needApp && (
                    <>
                      <h3 className="form-head">已递交的合格申请</h3>
                      {w.planAccess?<PreparationFields b={app} formal results/>:<SchoolFields b={app} />}
                    </>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
    </FormShell>
  );
}
export function ActionEditor({ s, action, resumeStatus = "", defaultKind = "", onDismiss }: {
  s: Service; action: string; resumeStatus?: string; defaultKind?: string; onDismiss?: () => void;
}) {
  const { w } = useSite(),
    b = useValues({
      phase: s.pauses.at(-1)?.from || "progress",
      status: resumeStatus,
      targets: s.targets,
      kind: defaultKind,
      note: "",
      reason: "",
      confirmed: false,
    });
  const descriptions: Record<string, string> = {
    pause: "暂停后保留已有材料、学校申请及学生记录。",
    apply: "将此服务移至出愿中，原有工作可继续维护。",
    return: "将此服务退回进行中，保留已递交的学校申请。",
    reopen: "恢复结案前阶段和学生状况，保留结案后的资料修改。",
    close: "保存后服务结束，需核对尾款。待确认的绩效由教务主管或管理员办理，可以稍后补办。",
  };
  const submit: Record<string, string> = {
    pause: "暂停服务",
    apply: "进入出愿中",
    return: "退回进行中",
    reopen: "撤回结案",
    close: "确认结案",
    resume: "恢复服务",
  };
  const { targets, ...actionValues } = b.v;
  const targetChanges = action === "resume" && b.v.status === "延期"
    ? changed(s, { targets: targets.filter(Boolean) }, ["targets"])
    : {};
  return (
    <FormShell
      submit={submit[action]}
      onDismiss={onDismiss}
      sources={[{ path: "services/" + s.id, row: s, key: "expectedVersion" }]}
      save={(vs, key, write) =>
        write(
          "services/" + s.id + "/actions/" + action,
          "POST",
          { ...actionValues, ...targetChanges, expectedVersion: s.version, ...vs },
          key,
        )
      }
    >
      {descriptions[action] && (
        <p className="form-intro">{descriptions[action]}</p>
      )}
      {action === "pause" && (
        <Text b={b} k="reason" title="暂停原因（选填）" type="area" />
      )}
      {action === "resume" && (
        <div className="form-grid">
          <Select
            b={b}
            k="phase"
            title="恢复到"
            items={[
              ["progress", "进行中"],
              ["applying", "出愿中"],
            ]}
            required
          />
          <Select b={b} k="status" items={choices.status} required />
          {b.v.status === "延期" && <IntakeChoices b={b} k="targets" existing={s.targets} required />}
        </div>
      )}
      {action === "close" && (
        <>
          <p className="context-note">
            已登记正式合格{" "}
            {
              w.applications.filter(
                (a) => a.serviceId === s.id && !a.voided && a.admitted,
              ).length
            }{" "}
            条 · 结案目标 {s.targets.join("、") || "待补"}
          </p>
          <ClosureFields b={b} />
        </>
      )}
    </FormShell>
  );
}
export function SchoolEditor({
  s,
  old,
  voiding = false,
}: {
  s: Service;
  old?: Application;
  voiding?: boolean;
}) {
  const b = useValues(old || emptyApplication);
  const {w}=useSite();
  if (w.planAccess) {
    if (!w.planAccess.services.includes(s.id)) return <p className="context-note">请由本服务负责教务办理。</p>;
    return <PlanEditor s={s} app={old} mode={voiding?"void":old?"result":"direct"}/>;
  }
  return (
    <FormShell
      submit={voiding ? "确认作废" : "保存申请"}
      sources={[
        {
          path: "services/" + s.id,
          row: s,
          key: old ? "serviceVersion" : "expectedVersion",
        },
        ...(old
          ? [
              {
                path: "applications/" + old.id,
                row: old,
                key: "expectedVersion",
              },
            ]
          : []),
      ]}
      save={(vs, key, write) =>
        write(
          old
            ? "applications/" + old.id + (voiding ? "/void" : "")
            : "services/" + s.id + "/applications",
          old && !voiding ? "PATCH" : "POST",
          {
            ...changed(old, b.v, Object.keys(emptyApplication)),
            expectedVersion: old?.version ?? s.version,
            serviceVersion: s.version,
            ...vs,
          },
          key,
        )
      }
    >
      {voiding ? (
        <p>作废后将移出当前学校列表，原申请保留在历史中。</p>
      ) : (
        <>
          <p className="form-intro">
            仅登记已经实际递交的学校申请。筹备中的学校可写入出愿跟进。
          </p>
          <SchoolFields b={b} old={old} />
        </>
      )}
    </FormShell>
  );
}
export type EntryDraft = Pick<Entry, "date" | "body">;
export function EntryEditor({
  studentId,
  serviceId,
  kind,
  old,
  voiding = false,
  draft,
  handoff,
  onNew,
  onCancel,
}: {
  studentId: string;
  serviceId?: string;
  kind: EntryKind;
  old?: Entry;
  voiding?: boolean;
  draft?: EntryDraft;
  handoff?: { simulation:boolean; after:()=>void };
  onNew?: (draft: EntryDraft) => void;
  onCancel?: () => void;
}) {
  const b = useValues(draft ?? old ?? { date: tokyoDay(), body: "" });
  const dateId = useId();
  const dateRequired = !old || old.precision === "date";
  return (
    <FormShell
      submit={voiding ? "确认作废" : "保存记录"}
      onCancel={onCancel}
      after={handoff?.after}
      sources={
        old
          ? [{ path: "entries/" + old.id, row: old, key: "expectedVersion" }]
          : []
      }
      save={(vs, key, write) =>
        write(
          old
            ? "entries/" + old.id + (voiding ? "/void" : "")
            : "students/" + studentId + "/entries",
          old && !voiding ? "PATCH" : "POST",
          {
            kind,
            serviceId,
            ...changed(old, b.v, ["date", "body"]),
            ...(handoff?.simulation && !b.v.body.startsWith("【模拟成绩，非实际成绩】")
              ? {body:"【模拟成绩，非实际成绩】" + b.v.body} : {}),
            expectedVersion: old?.version,
            ...vs,
          },
          key,
        )
      }
    >
      {voiding ? (
        <p>作废这条{kind === "progress" ? "学生跟进" : "出愿跟进"}，原文和操作记录将保留在变更历史中。</p>
      ) : (busy) => (
        <div className="form-stack">
          <div className="field">
            <div className="field-label">
              <label htmlFor={dateId}>{labels.date}{dateRequired && <b aria-hidden="true"> *</b>}</label>
              {onNew && (
                <button type="button" className="btn mini" aria-haspopup="dialog" disabled={busy}
                  onClick={() => onNew({ date: b.v.date, body: b.v.body })}>
                  <Plus size={15} aria-hidden="true" />新建跟进
                </button>
              )}
            </div>
            <input id={dateId} name="date" required={dateRequired} value={b.v.date}
              type={old?.precision === "month" && old.date === b.v.date ? "text" : "date"}
              onChange={(e) => b.set("date", e.currentTarget.value)} />
          </div>
          <Text b={b} k="body" type="area" title="跟进内容" required />
        </div>
      )}
    </FormShell>
  );
}
export function CatalogEditor({ kind, old }: { kind: Kind; old?: Catalog }) {
  const b = useValues({
    name: old?.name || "",
    active: old?.active ?? true,
    aliases: old?.aliases.join("\n") || "",
  });
  return (
    <FormShell
      save={(_, key, write) =>
        write(
          "catalogs/" + kind + (old ? "/" + old.id : ""),
          old ? "PATCH" : "POST",
          {
            ...b.v,
            aliases: b.v.aliases.split(/[\n、，,]/).filter(Boolean),
            expectedVersion: old?.version,
          },
          key,
        )
      }
    >
      <div className="form-stack">
        <Text b={b} k="name" title="名称" required />
        {kind === "school" && (
          <><small>{schoolLabel(b.v.name)}</small><Text b={b} k="aliases" title="学校别名（每行一个）" type="area" /></>
        )}
        <Toggle b={b} k="active" title="在新增资料时可选" />
      </div>
    </FormShell>
  );
}
export function PasswordEditor() {
  const b = useValues({ currentPassword: "", newPassword: "" });
  return (
    <FormShell save={() => request("auth/change-password", "POST", b.v)}>
      <div className="form-stack">
        <Text
          b={b}
          k="currentPassword"
          title="当前密码"
          type="password"
          required
        />
        <Text
          b={b}
          k="newPassword"
          title={`新密码（${passwordLength.min}–${passwordLength.max} 位）`}
          type="password"
          minLength={passwordLength.min}
          required
        />
      </div>
    </FormShell>
  );
}
