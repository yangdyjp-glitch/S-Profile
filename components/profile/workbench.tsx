"use client";
import { schoolTableLabel } from "../../lib/profile/universities.mjs";
import { memo, startTransition, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Facts, Note, PeekButton, usePreview } from "./Preview";
import exportWorkerUrl from "../../lib/profile/export.worker.ts?worker&url";
import { StudentRecycleButton } from "./student-recycle";
import {
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronsUpDown,
  CirclePause,
  CirclePlay,
  Download,
  GraduationCap,
  ListFilter,
  Pencil,
  Plus,
  Search,
  Send,
  X,
} from "lucide-react";
import {
  choices,
  schoolCounts,
  emptySchoolCounts,
  closureKinds,
  compareNewestEntry,
  currentClosure,
  timeLabel,
  tokyoDay,
  type Application,
  type Catalog,
  type Entry,
  type Service,
  type Student,
} from "../../lib/profile/model";
import {
  activeWorkbenchFilters,
  admissionsByService,
  defaultFilters,
  filterColumns,
  isResultGroup,
  latestEntries,
  serviceSortLabels,
  showsWorkbenchProgress,
  workbenchEntry,
  workbenchUpdatedAt,
  serviceGroups,
  workbenchGroups,
  workbenchList,
  type ColumnFilter,
  type Filters,
  type ServiceSortField,
  type WorkbenchGroup,
} from "../../lib/profile/list";
import { firstArchiveService, institutionFilterLabel, orderPeriodLabel, studentArchiveData, studentColumns, studentList, studentNameOrder, type StudentSort } from "../../lib/profile/student-list";
import { Empty, ErrorBox, Field, request, studentPath, useSite } from "./ui";
import { TailBadge } from "./tail-payments";
import { PerformanceBadge } from "./performance";
import { InstitutionCell, institutionChoices } from "./institution-cell";
import { ActionEditor, EntryEditor, SchoolEditor, ServiceEditor, StudentEditor, type EntryDraft, type ServiceListField } from "./editors";
import { projectLevel, ProjectNames } from "./project-names";
import { WorkbenchChoices, workbenchChoiceFields } from "./workbench-choices";
import { ColumnFilterPicker, CountedOptions, InstitutionPicker, OrderPeriodPicker, columnFilterOptions } from "./workbench-filters";
type ListActions = Pick<ReturnType<typeof useSite>, "open" | "go" | "write" | "refresh" | "notice" | "user">;
type ListField = ServiceListField | "name" | "entry";
const fieldNames: Record<ListField, string> = {
  name: "姓名", major: "专业", projects: "合同项目", statusTargets: "学生状况与目标时间",
  targets: "目标时间", entry: "最新跟进",
};
const phaseIcons = {
  progress: CirclePlay,
  paused: CirclePause,
  applying: Send,
  admitted: GraduationCap,
  completed: CheckCheck,
};
const updateMonthDay = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Tokyo",
  month: "2-digit",
  day: "2-digit",
});
function UpdatedCell({ updatedAt }: { updatedAt: string }) {
  const time = Date.parse(updatedAt);
  return <td className="updated-col tabular">
    {Number.isFinite(time) ? <time dateTime={updatedAt} title={timeLabel(updatedAt)}>{updateMonthDay.format(time)}</time> : "待核"}
  </td>;
}
export function PageHead({
  title,
  count,
  scope,
  subtitle,
  actions,
  switcher,
}: {
  title: React.ReactNode;
  count?: string;
  scope?: string;
  subtitle?: string;
  actions?: React.ReactNode;
  switcher?: React.ReactNode;
}) {
  return (
    <header className="page-head">
      <div className="profile-head-copy">
        <div className="profile-head-title">
          <h1>{title}</h1>
          {count && <strong role="status">{count}</strong>}
          {scope && <span>{scope}</span>}
          {switcher}
        </div>
        {subtitle && <p>{subtitle}</p>}
      </div>
      <div className="actions">{actions}</div>
    </header>
  );
}
export function PageNav({
  page,
  total,
  size,
  change,
}: {
  page: number;
  total: number;
  size: number;
  change: (n: number) => void;
}) {
  return (
    <div className="page-nav">
      <span>
        {total
          ? (page - 1) * size +
            1 +
            "–" +
            Math.min(page * size, total) +
            " / " +
            total +
            " 条"
          : "共 0 条"}
      </span>
      <div>
        <button
          className="icon"
          aria-label="上一页"
          disabled={page <= 1}
          onClick={() => change(page - 1)}
        >
          <ChevronLeft size={17} />
        </button>
        <span>
          {page} / {Math.max(1, Math.ceil(total / size))}
        </span>
        <button
          className="icon"
          aria-label="下一页"
          disabled={page * size >= total}
          onClick={() => change(page + 1)}
        >
          <ChevronRight size={17} />
        </button>
      </div>
    </div>
  );
}
export function ExportDialog({ filters }: { filters: Filters }) {
  const { close, notice } = useSite(),
    [scope, setScope] = useState("filtered"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const run = async () => {
    setBusy(true);
    setError("");
    let worker: Worker | undefined;
    try {
      const data = await request("exports", "POST", { scope, filters });
      worker = new Worker(new URL(exportWorkerUrl, document.baseURI), { type: "module" });
      const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
        worker!.onmessage = (e) =>
          e.data.ok
            ? resolve(e.data.buffer)
            : reject(new Error(e.data.message));
        worker!.onerror = () => reject(new Error("Excel 导出线程未能启动"));
        worker!.postMessage(data);
      });
      const url = URL.createObjectURL(
          new Blob([buffer], {
            type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          }),
        ),
        a = document.createElement("a");
      a.href = url;
      a.download =
        "S-Profile_" +
        (scope === "full" ? "完整资料" : workbenchGroups[filters.phase]) +
        "_" +
        tokyoDay() +
        ".xlsx";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      close();
      notice("Excel 文件已生成");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      worker?.terminate();
      setBusy(false);
    }
  };
  return (
    <>
      <div className="dialog-body form-stack">
        {[
          [
            "filtered",
            "当前筛选列表",
            "保留当前工作台分类、筛选条件及服务列表信息。",
          ],
          [
            "full",
            "完整资料",
            "含四阶段服务、学生档案、学校、两类记录、历史及来源明细。",
          ],
        ].map(([id, title, desc]) => (
          <label className="radio-card" key={id}>
            <input
              type="radio"
              name="scope"
              checked={scope === id}
              onChange={() => setScope(id)}
            />
            <div>
              <strong>{title}</strong>
              <small>{desc}</small>
            </div>
          </label>
        ))}
        <ErrorBox message={error} />
      </div>
      <footer className="dialog-foot">
        <button className="btn" onClick={close}>
          取消
        </button>
        <button className="btn primary" disabled={busy} onClick={run}>
          <Download size={16} />
          {busy ? "正在生成…" : "下载 Excel"}
        </button>
      </footer>
    </>
  );
}
export function SearchBox({
  value,
  change,
  placeholder,
  label = placeholder,
}: {
  value: string;
  change: (v: string) => void;
  placeholder: string;
  label?: string;
}) {
  return (
    <div className="input-icon search">
      <Search size={17} />
      <input
        aria-label={label}
        placeholder={placeholder}
        value={value}
        onChange={(e) => change(e.target.value)}
      />
      {value && (
        <button
          className="eye"
          aria-label="清除搜索"
          onClick={() => change("")}
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}

export function WorkbenchToolbar({ title, count, children }: {
  title: string;
  count: string;
  children: React.ReactNode;
}) {
  return <header className="workbench-toolbar">
    <div className="workbench-title">
      <h1 id="service-list-heading">{title}</h1>
      <strong role="status">{count}</strong>
    </div>
    {children}
  </header>;
}
function AdmittedSchools({ service, admissions, nameOf, open }: {
  service: Service;
  admissions?: Application[];
  nameOf: (id: string, blank: string) => string;
  open: ListActions["open"];
}) {
  if (!admissions?.length) return (
    <button className="cell-edit" aria-haspopup="dialog" aria-label="补录合格学校"
      onClick={() => open("登记学校申请", <SchoolEditor s={service} />, true)}>
      <span className="tag">合格学校待补</span>
    </button>
  );
  return (
    <ul className="admitted-schools" aria-label="合格学校">
      {admissions.map((a) => (
        <li key={a.id}>
          <button className="cell-edit" aria-haspopup="dialog"
            aria-label={"修改学校申请 · " + nameOf(a.school, "学校名称待补")}
            onClick={() => open("编辑学校申请", <SchoolEditor s={service} old={a} />, true)}>
            <span className="tag positive">
              {nameOf(a.school, "学校名称待补")}
            </span>
            <small>
              <ProjectNames names={nameOf(a.project, "项目待补")} />
              {a.program && " · " + a.program}
            </small>
          </button>
        </li>
      ))}
    </ul>
  );
}
function SortButton({ label, title = label, direction, initial = "ascending", onSort }: {
  label: string;
  title?: string;
  direction?: StudentSort["direction"];
  initial?: StudentSort["direction"];
  onSort: (direction: StudentSort["direction"]) => void;
}) {
  const next = direction === "ascending" ? "descending" : direction === "descending" ? "ascending" : initial;
  const Icon = direction === "ascending" ? ChevronUp : direction === "descending" ? ChevronDown : ChevronsUpDown;
  return (
    <button type="button" className="table-sort" aria-pressed={!!direction}
      title={`按${title}${next === "ascending" ? "升序" : "降序"}排列`} onClick={() => onSort(next)}>
      {label}<Icon aria-hidden="true" />
    </button>
  );
}
const ServiceRow = memo(function ServiceRow({ group, service: s, student: st, log, showSchoolCounts, schools, admissions, staff, nameOf, actions, highlight }: {
  group: WorkbenchGroup;
  service: Service;
  student: Student;
  log?: Entry;
  showSchoolCounts: boolean;
  schools?: typeof emptySchoolCounts;
  admissions?: Application[];
  staff: Catalog[];
  nameOf: (id: string, blank?: string) => string;
  actions: ListActions;
  highlight: string;
}) {
  const { open, go } = actions;
  const row = useRef<HTMLTableRowElement>(null);
  const [progressChange, setProgressChange] = useState<{ service: Service; value: string } | null>(null);
  const closure = group === "completed" ? currentClosure(s) : undefined;
  const result = isResultGroup(group);
  const entryKind = s.phase === "applying" ? "application" : "progress";
  const projects = s.projects.map((p) => nameOf(p));
  const status = result ? workbenchGroups[group] : s.status || "状况待补";
  const targets = s.targets.join(" / ") || "目标待补";

  function openEntry(anchor: HTMLButtonElement, entry?: Entry, draft?: EntryDraft) {
    const restoreEdit = !entry && log && draft ? () => openEntry(anchor, log, draft) : undefined;
    open(
      (entry ? "修改最新跟进" : "新建跟进") + " · " + st.name,
      <EntryEditor key={entry?.id ?? "new"} studentId={st.id} serviceId={s.id} kind={entryKind} old={entry}
        draft={entry ? draft : undefined}
        onNew={entry ? (pending) => openEntry(anchor, undefined, pending) : undefined}
        onCancel={restoreEdit} />,
      false, anchor, restoreEdit,
    );
  }
  function edit(field: ListField, anchor: HTMLButtonElement) {
    if (field === "entry") return openEntry(anchor, log);
    let editor;
    if (field === "name") {
      editor = <StudentEditor old={st} field={field} />;
    } else {
      editor = <ServiceEditor old={s} field={field} />;
    }
    open("修改" + fieldNames[field] + " · " + st.name, editor, false, anchor);
  }
  const fieldButton = (
    field: ListField,
    value: string,
    format?: string,
    content: React.ReactNode = value,
  ) => {
    return (
      <button type="button" className="cell-edit" aria-haspopup="dialog"
        aria-label={fieldNames[field] + " · " + st.name + " · " + value}
        title={value} onClick={(e) => edit(field, e.currentTarget)}>
        <span className={format}>{content}</span>
      </button>
    );
  };
  function dismissProgress() {
    setProgressChange((current) => current === progressChange ? null : current);
    row.current?.querySelector<HTMLElement>('select[name="progress"]')?.focus({ preventScroll: true });
  }
  return (
    <>
      <tr ref={row} data-peek-key={s.id} className={highlight}>
        <td>
          <div className="name-actions">
            <PeekButton label={st.name + " · " + targets} />
            <button className="row-name" title={st.name} onClick={() => go(studentPath(st.id, s.id))}>
              {st.name}
            </button>
            <button className="name-edit" title="修改姓名" aria-label={"修改姓名 · " + st.name}
              aria-haspopup="dialog" onClick={(e) => edit("name", e.currentTarget)}>
              <Pencil size={13} aria-hidden="true" />
            </button>
          </div>
        </td>
        <td className="status-target-cell">
          {fieldButton(result ? "targets" : "statusTargets", status + " · " + targets, undefined, <>
            <span data-student-status={choices.status.includes(status) ? status : undefined}>{status}</span>
            <small>{targets}</small>
          </>)}
        </td>
        <td>{fieldButton("major", s.major || "专业待补", "major-text")}</td>
        <td>
          {fieldButton("projects", projects.join("、") || "待补", "project-list", <ProjectNames names={projects} />)}
        </td>
        <td className="channel-cell" title={nameOf(s.channel, "渠道待补")}>{nameOf(s.channel, "渠道待补")}</td>
        <WorkbenchChoices group={group} service={s} student={st} staff={staff} actions={actions} draftProgress={progressChange?.value}
          setDraftProgress={(value) => setProgressChange(value ? { service: s, value } : null)} />
        {showSchoolCounts && (
          <td className="school-count-col">
            {schools ? (
              <button className="link school-count-link" type="button"
                aria-label={st.name + "的出愿学校，拟出愿 " + schools.planned + "，出愿中 " + schools.processing + "，已出愿 " + schools.submitted}
                title={"拟出愿 " + schools.planned + " / 出愿中 " + schools.processing + " / 已出愿 " + schools.submitted + " · 查看学校"}
                onClick={() => go(studentPath(st.id, s.id) + "/school/list")}>
                <span data-stage="planned">{schools.planned}</span>
                <span aria-hidden="true">/</span>
                <span data-stage="processing">{schools.processing}</span>
                <span aria-hidden="true">/</span>
                <span data-stage="submitted">{schools.submitted}</span>
              </button>
            ) : <span className="subtle" title="无查看权限">—</span>}
          </td>
        )}
        {result && (
          <td>
            {group === "admitted" || closure?.kind === "admission" ? (
              <AdmittedSchools service={s} admissions={admissions} nameOf={nameOf} open={open} />
            ) : closure ? (
              <button className="cell-edit" aria-haspopup="dialog" title="更正结案情况"
                onClick={(e) => open("撤回误结案 · " + st.name, <ActionEditor s={s} action="reopen" />, false, e.currentTarget)}>
                <span className="tag" data-closure={closure.kind}>{closureKinds[closure.kind]}</span>
              </button>
            ) : (
              <span className="tag">待补</span>
            )}
          </td>
        )}
        {result && (
          <td className="performance-col">
            <div className="result-performance">
              <PerformanceBadge s={s} />
              {group === "admitted" && s.phase !== "completed" && <button type="button" className="link"
                onClick={() => open("完成服务 · " + st.name, <ActionEditor s={s} action="close" defaultKind="admission" />)}>完成服务</button>}
            </div>
          </td>
        )}
        {result && <td className="tail-col"><TailBadge service={s} /></td>}
        <td>{fieldButton("entry", log?.body || "暂无记录", "two-lines")}</td>
        <UpdatedCell updatedAt={workbenchUpdatedAt(s, log)} />
      </tr>
      {progressChange && showsWorkbenchProgress(group) && (
        <tr className="progress-status-row">
          <td colSpan={showSchoolCounts ? 12 : 11}>
            <section className="progress-status-editor" aria-label={st.name + "的申请进度与学生状况"}>
              <strong>申请进度改为「{progressChange.value}」，请确认学生状况</strong>
              <ServiceEditor key={progressChange.value} old={progressChange.service}
                progressChange={{ value: progressChange.value, dismiss: dismissProgress }} />
            </section>
          </td>
        </tr>
      )}
    </>
  );
});

const serviceRowChunk = 16;
function ServiceTableBody({ rows, restoringScroll, renderRow }: {
  rows: Service[];
  restoringScroll: boolean;
  renderRow: (service: Service) => React.ReactNode;
}) {
  // Render the first screen first. On return from a detail page the full scroll range
  // must exist before the parent's layout effect restores the previous position.
  const [limit, setLimit] = useState(() => restoringScroll ? rows.length : serviceRowChunk);
  const pending = limit < rows.length;
  useEffect(() => {
    if (!pending) return;
    const frame = requestAnimationFrame(() => {
      startTransition(() => setLimit((count) => count + serviceRowChunk));
    });
    return () => cancelAnimationFrame(frame);
  }, [limit, pending]);
  return <tbody aria-busy={pending}>{rows.slice(0, limit).map(renderRow)}</tbody>;
}

export function Workbench({
  filters: f,
  setFilters: changeFilters,
  scrollPositionRef,
  restoringScroll,
}: {
  filters: Filters;
  setFilters: (v: Filters) => void;
  scrollPositionRef: RefObject<{ top: number; left: number }>;
  restoringScroll: boolean;
}) {
  const { w, user, open, go, write, refresh, notice } = useSite(),
    [more, setMore] = useState(false);
  const actions = useMemo(() => ({ user, open, go, write, refresh, notice }), [user, open, go, write, refresh, notice]);
  const viewport = useRef<HTMLDivElement>(null);
  const set = (k: keyof Filters, v: string) => changeFilters({ ...f, [k]: v });
  const completed = f.phase === "completed";
  const resultColumn = completed ? "结单情况" : f.phase === "admitted" ? "合格学校" : "";
  const activeFilters = useMemo(() => activeWorkbenchFilters(f), [f]);
  const directionFor = (field: ServiceSortField) => activeFilters.sort === field ? activeFilters.sortDirection : undefined;
  const sortBy = (sort: ServiceSortField, sortDirection: StudentSort["direction"]) => changeFilters({ ...f, sort, sortDirection });
  const sortButton = (field: ServiceSortField, label: string = serviceSortLabels[field]) => (
    <SortButton label={label} title={serviceSortLabels[field]} direction={directionFor(field)}
      initial={field === "updated" ? "descending" : "ascending"} onSort={(direction) => sortBy(field, direction)} />
  );
  const query = useDeferredValue(f.q);
  const listFilters = useMemo(() => ({ ...activeFilters, q: query }), [activeFilters, query]);
  const admissions = useMemo(() => admissionsByService(w.applications), [w.applications]);
  const latest = useMemo(() => latestEntries(w.entries), [w.entries]);
  const { rows, counts: filterCounts } = useMemo(() => workbenchList(w, listFilters, admissions, latest), [w, listFilters, admissions, latest]);
  const columnOptions = useMemo(() => columnFilterOptions(w.catalogs, listFilters, filterCounts), [w.catalogs, listFilters, filterCounts]);
  const columnHeading = (field: Extract<ColumnFilter, ServiceSortField | "intake">, label?: string) => (
    <span className="column-controls">
      {sortButton(field === "intake" ? "target" : field, label)}
      <ColumnFilterPicker field={field} value={f[field]} options={columnOptions[field]} change={value => set(field, value)} />
    </span>
  );
  const hasRows = rows.length > 0;
  useLayoutEffect(() => {
    viewport.current?.scrollTo(scrollPositionRef.current);
  }, [f, hasRows, scrollPositionRef]);
  const students = useMemo(() => new Map(w.students.map((s) => [s.id, s])), [w.students]);
  const names = useMemo(() => new Map(w.catalogs.map((c) => [c.id, c.kind === "school" ? schoolTableLabel(c.name) : c.name])), [w.catalogs]);
  const staff = useMemo(() => w.catalogs.filter((c) => c.kind === "teacher" || c.kind === "manager"), [w.catalogs]);
  const schools = useMemo(() => w.plans && schoolCounts(w.plans, w.applications), [w.plans, w.applications]);
  const managed = useMemo(() => new Set(w.planAccess?.services), [w.planAccess]);
  const showSchoolCounts = !!w.planAccess && (f.phase === "progress" || f.phase === "applying");
  const counts = useMemo(() => {
    const result = { progress: 0, paused: 0, applying: 0, admitted: 0, completed: 0 };
    for (const service of w.services) {
      if (service.serviceType === "teaching") continue;
      for (const group of serviceGroups(service, admissions, managed)) result[group]++;
    }
    return result;
  }, [w.services, managed, admissions]);
  const cat = useCallback((v: string, blank = "待补") => names.get(v) || blank, [names]),
    nFilters = Object.entries(activeFilters).filter(
      ([k, v]) => !["phase", "q", "sort", "sortDirection"].includes(k) && v,
    ).length;
  const filters: ColumnFilter[] = ["teacher", "manager", "channel", "project"];
  if (!resultColumn) filters.push("status");
  if (showsWorkbenchProgress(f.phase)) filters.push("risk", "progress");
  filters.push("location", "intake");
  if (completed) filters.push("closure");
  const preview = usePreview({
    rows, id: s => s.id, heading: "学生详情",
    describe: s => {
      const st = students.get(s.studentId)!;
      const project = s.projects.map(id => cat(id)).join("、");
      const log = workbenchEntry(s, latest);
      const history = w.entries.filter(entry => !entry.voided && entry.serviceId === s.id &&
        (entry.kind === "progress" || entry.kind === "application")).sort(compareNewestEntry);
      return {
        title: st.name, subtitle: [project, workbenchGroups[f.phase]].filter(Boolean).join(" · "),
        badge: s.progress || workbenchGroups[f.phase],
        tabs: [
          { label: "服务概况", body: <>
            <Facts values={[
              ["状态 / 目标期", [s.status, ...s.targets].filter(Boolean).join(" · ")], ["专业", s.major],
              ["合同项目", project], ["渠道", cat(s.channel)], ["教务", cat(s.teacher)], ["学管", cat(st.manager)], ["潜在风险", s.risk || "暂无风险"],
            ]} />
            <Note label="最新跟进">{log?.body || "暂无记录"}</Note>
          </> },
          { label: "跟进记录", body: history.length ? <div className="peek-log">{history.map(entry =>
            <section key={entry.id}><small>{entry.date || entry.rawDate || "日期待补"} · {entry.kind === "application" ? "出愿" : "申请"}</small>
              <p>{entry.body}</p></section>)}</div> : "本服务暂无跟进记录" },
        ],
        action: <button type="button" onClick={() => go(studentPath(st.id, s.id))}>查看完整档案</button>,
      };
    },
  });
  return (
    <>
      <div className="phase-grid" role="group" aria-label="工作台服务分类">
        {(Object.keys(workbenchGroups) as WorkbenchGroup[]).map((k) => {
          const Icon = phaseIcons[k];
          return (
            <button
              className={"phase-card " + k + (f.phase === k ? " selected" : "")}
              key={k}
              aria-pressed={f.phase === k}
              onClick={() =>
                changeFilters({
                  ...f,
                  phase: k,
                  closure: k === "completed" ? f.closure : "",
                })
              }
            >
              <span className="phase-label">{workbenchGroups[k]}</span>
              <strong>{counts[k]}</strong>
              <span className="phase-icon"><Icon size={16} /></span>
            </button>
          );
        })}
      </div>
      <section className="panel list-panel" aria-labelledby="service-list-heading">
        <WorkbenchToolbar title={workbenchGroups[f.phase] + "服务"} count={rows.length + " 份"}>
          <SearchBox
            value={f.q}
            change={(v) => set("q", v)}
            placeholder="筛选本分类姓名或记录正文"
          />
          <button
            className={"btn filter-toggle" + (more || nFilters ? " highlight" : "")}
            aria-expanded={more}
            aria-controls={more ? "service-filters" : undefined}
            onClick={() => setMore(!more)}
          >
            <ListFilter size={16} />
            筛选{nFilters || ""}
          </button>
          {preview.toggle}
          <button
            className="btn primary create-service"
            aria-haspopup="dialog"
            onClick={() => open("新建服务", <ServiceEditor />, true)}
          >
            <Plus size={17} />
            新建服务
          </button>
        </WorkbenchToolbar>
        {more && (
          <div className="filter-box" id="service-filters">
            {filters.map(k => (
              <Field label={filterColumns[k].label} key={k}>
                <select
                  data-filter-menu={filterColumns[k].label}
                  name={k}
                  value={f[k]}
                  onChange={(e) => set(k, e.target.value)}
                  data-progress={k === "progress" && f[k] ? f[k] : undefined}
                  data-project-level={k === "project" ? projectLevel(names.get(f[k])) : undefined}
                >
                  <CountedOptions field={k} options={columnOptions[k]} selected={f[k]} />
                </select>
              </Field>
            ))}
            <button
              className="link"
              onClick={() => changeFilters({ ...defaultFilters, phase: f.phase })}
            >
              清空条件
            </button>
          </div>
        )}
        {(hasRows || !!f.q || nFilters > 0) && (
          <div {...preview.frame}>
          <div
            ref={viewport}
            className="table-scroll"
            role="region"
            aria-label={workbenchGroups[f.phase] + "服务表格"}
            tabIndex={0}
            onFocus={(e) => {
              if (e.currentTarget.scrollWidth > e.currentTarget.clientWidth && e.target.matches(":focus-visible")) {
                e.target.closest(":is(th, td):not(:first-child)")?.scrollIntoView({ block: "nearest", inline: "nearest" });
              }
            }}
            onScroll={(e) => {
              const { scrollTop, scrollLeft } = e.currentTarget;
              scrollPositionRef.current = { top: scrollTop, left: scrollLeft };
            }}
          >
            <table className={"data-table sticky services-table" + (resultColumn ? " with-closures" : "")}
              data-phase={f.phase} data-school-counts={showSchoolCounts || undefined}>
              <thead>
                <tr>
                  <th scope="col" className="name-col" aria-sort={directionFor("name")}>{sortButton("name")}</th>
                  <th scope="col" className="status-target-col" aria-sort={directionFor("status") ?? directionFor("target")}>
                    <div className="status-target-sort">
                      {resultColumn ? <span title="服务状态">状态</span> : columnHeading("status", "状态")}
                      <span aria-hidden="true">/</span>{columnHeading("intake", "目标期")}
                    </div>
                  </th>
                  <th scope="col" className="major-col">专业</th>
                  <th scope="col" className="contract-col" aria-sort={directionFor("project")}>{columnHeading("project")}</th>
                  <th scope="col" className="channel-col"><span className="column-controls">渠道
                    <ColumnFilterPicker field="channel" value={f.channel} options={columnOptions.channel} change={value => set("channel", value)} />
                  </span></th>
                  {workbenchChoiceFields(f.phase).map(({ key, label }) => key === "risk" ? (
                    <th key={key} scope="col" className="choice-col risk-col">{label}</th>
                  ) : (
                    <th key={key} scope="col" className={"choice-col" + (key === "progress" ? " progress-sort-col" : "")}
                      aria-sort={directionFor(key)}>{columnHeading(key)}</th>
                  ))}
                  {showSchoolCounts && <th scope="col" className="school-count-col" title="拟出愿 / 出愿中 / 已出愿">出愿状态</th>}
                  {resultColumn && <th scope="col" className="closure-col">{resultColumn}</th>}
                  {resultColumn && <th scope="col" className="performance-col">工资计入情况</th>}
                  {resultColumn && <th scope="col" className="tail-col">尾款</th>}
                  <th scope="col">最新跟进</th>
                  <th scope="col" className="updated-col" aria-label={serviceSortLabels.updated} aria-sort={directionFor("updated")}>{sortButton("updated", "更新")}</th>
                </tr>
              </thead>
              <ServiceTableBody key={f.phase} rows={rows} restoringScroll={restoringScroll}
                renderRow={(s) => (
                  <ServiceRow key={s.id} highlight={preview.selected(s.id)} group={f.phase} service={s} student={students.get(s.studentId)!}
                    showSchoolCounts={showSchoolCounts}
                    schools={showSchoolCounts && managed.has(s.id)
                      ? schools?.get(s.id) ?? emptySchoolCounts : undefined}
                    log={workbenchEntry(s, latest)}
                    admissions={admissions.get(s.id)} staff={staff} nameOf={cat} actions={actions} />
                )} />
            </table>
          </div>
          {preview.panel}</div>
        )}
        {!hasRows && (
          <Empty
            title={
              f.q || nFilters
                ? "没有符合条件的服务"
                : "暂无" + workbenchGroups[f.phase] + "服务"
            }
            action={
              f.q || nFilters ? (
                <button
                  className="btn"
                  onClick={() =>
                    changeFilters({ ...defaultFilters, phase: f.phase })
                  }
                >
                  清除筛选
                </button>
              ) : f.phase === "progress" ? (
                <button
                  className="btn"
                  onClick={() => open("新建服务", <ServiceEditor />, true)}
                >
                  <Plus size={15} />
                  新建首份服务
                </button>
              ) : undefined
            }
          >
            {f.q || nFilters
              ? "调整搜索词或筛选条件后再试。"
              : f.phase === "progress"
                ? "新建服务时可选择已有学生，也可以同时建立学生档案。"
                : f.phase === "applying" && w.planAccess
                  ? "在学生详情的「当前服务」中点击「转为出愿中」，这份服务就会显示在这里。"
                : f.phase === "admitted"
                  ? "在学校申请中登记收到合格通知书后，这份服务会显示在这里。"
                  : "进入此阶段的服务会显示在这里。"}
          </Empty>
        )}
      </section>
    </>
  );
}
export function Students({ q, search, page, setPage, sort, setSort, orderPeriod, setOrderPeriod, institution, setInstitution }: {
  q: string;
  search: (query: string) => void;
  page: number;
  setPage: (page: number) => void;
  sort: StudentSort | null;
  setSort: (next: StudentSort) => void;
  orderPeriod: string;
  setOrderPeriod: (period: string) => void;
  institution: string;
  setInstitution: (id: string) => void;
}) {
  const { w, go, open } = useSite();
  const term = useDeferredValue(q).trim().toLowerCase();
  const entryMatches = useMemo(() => {
    const matches = new Set<string>();
    if (term) {
      for (const entry of w.entries) {
        if (!entry.voided && entry.body.toLowerCase().includes(term)) matches.add(entry.studentId);
      }
    }
    return matches;
  }, [w.entries, term]);
  const { students, institutionNames } = useMemo(() => studentArchiveData(w.students, w.services, w.catalogs, institution),
    [w.students, w.services, w.catalogs, institution]);
  const channels = useMemo(() => institutionChoices(w.catalogs), [w.catalogs]);
  const { rows, years, counts, institutionCounts } = useMemo(() => studentList(students, term, entryMatches, sort, orderPeriod, institution),
    [students, term, entryMatches, sort, orderPeriod, institution]);
  function changeOrderPeriod(period: string) {
    setOrderPeriod(period);
    setPage(1);
  }
  function changeInstitution(id: string) {
    setInstitution(id);
    setPage(1);
  }
  const current = Math.min(page, Math.max(1, Math.ceil(rows.length / 24)));
  const activeSort = sort ?? (term ? null : studentNameOrder);
  const pageRows = rows.slice((current - 1) * 24, current * 24);
  const preview = usePreview({
    rows: pageRows, id: st => st.id, heading: "学生档案",
    describe: st => ({
      title: st.name, subtitle: st.institutionName, badge: st.serviceCount + " 份服务",
      tabs: [
        { label: "学生概况", body: <Facts values={[
          ["签单时间", st.orderMonth], ["签约机构", st.institutionName], ["所在地", st.location],
          ["语言成绩", st.language], ["学管", st.managerName], ["服务数", st.serviceCount],
        ]} /> },
        { label: "服务清单", body: st.services.length ? <div className="peek-log">{st.services.map(s =>
          <section key={s.id}><small>{s.serviceType === "teaching" ? "授课服务" : "申请服务"}</small>
            <p><button className="link" type="button" onClick={() => go(studentPath(st.id, s.id))}>
              {[s.major, ...s.targets, s.projects.map(key => w.catalogs.find(c => c.id === key)?.name).filter(Boolean).join("、")].filter(Boolean).join(" · ") || "查看服务"}
            </button></p></section>)}</div> : "暂无服务" },
      ],
      action: <button type="button" onClick={() => go(studentPath(st.id, firstArchiveService(st.services)?.id))}>查看完整档案</button>,
    }),
  });
  return (
    <>
      <PageHead
        title="学生档案"
        count={rows.length + " 人"}
        scope={q || orderPeriod || institution ? "筛选结果" : "全部档案"}
        actions={<><StudentRecycleButton />
          {preview.toggle}
          <button
            className="btn primary"
            onClick={() => open("新建学生档案", <StudentEditor />)}
          >
            <Plus size={16} />
            新建档案
          </button></>}
      />
      <section className="panel ty-archive">
        <div className="toolbar">
          <SearchBox
            value={q}
            change={(v) => {
              search(v);
              setPage(1);
            }}
            placeholder="搜索姓名或记录正文"
          />
          {(orderPeriod || institution) && <small role="status">{[orderPeriod && orderPeriodLabel(orderPeriod),
            institution && institutionFilterLabel(institution, institutionNames)].filter(Boolean).join(" · ")}</small>}
          {orderPeriod && <button type="button" className="link" onClick={() => changeOrderPeriod("")}>清除签单筛选</button>}
          {institution && <button type="button" className="link" onClick={() => changeInstitution("")}>清除机构筛选</button>}
          <p className="ty-archive-hint">点击签约机构可修改。多份服务分别登记，同一学生在每家机构只计一次。</p>
        </div>
        {(rows.length > 0 || !!q || !!orderPeriod || !!institution) && (
          <div {...preview.frame}>
          <div className="table-scroll">
            <table className="data-table sticky students-table">
              <thead>
                <tr>
                  {studentColumns.map(([field, label]) => {
                    const direction = activeSort?.field === field ? activeSort.direction : undefined;
                    const isUpdated = field === "updatedAt";
                    const sortButton = <SortButton label={label} title={isUpdated ? "更新时间" : label} direction={direction}
                      initial={isUpdated ? "descending" : "ascending"} onSort={(next) => {
                        setSort({ field, direction: next });
                        setPage(1);
                      }} />;
                    return (
                      <th key={field} scope="col" aria-sort={direction} className={isUpdated ? "updated-col" : undefined}
                        aria-label={isUpdated ? "更新时间" : undefined}
                        title={field === "institutionName" ? "同一学生在每家机构只计一次。尚无服务的学生按档案中登记的机构统计。" : undefined}>
                        {field === "orderMonth" || field === "institutionName" ? (
                          <div className={field === "orderMonth" ? "column-controls order-month-content" : "column-controls"}>
                            {sortButton}
                            {field === "orderMonth"
                              ? <OrderPeriodPicker value={orderPeriod} years={years} counts={counts} change={changeOrderPeriod} />
                              : <InstitutionPicker value={institution} names={institutionNames} counts={institutionCounts} change={changeInstitution} />}
                          </div>
                        ) : sortButton}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {pageRows.map((s) => (
                  <tr key={s.id} tabIndex={0} data-peek-key={s.id} className={preview.selected(s.id)}>
                    <td>
                      <button
                        className="row-name one-line"
                        title={s.name}
                        onClick={() => go(studentPath(s.id, firstArchiveService(s.services)?.id))}
                      >
                        {s.name}
                      </button>
                    </td>
                    <td><span className="order-month-content">{s.orderMonth || "待补"}</span></td>
                    <td><InstitutionCell row={s} channels={channels} /></td>
                    <td>{s.location || "待补"}</td>
                    <td>{s.language || "暂无语言成绩"}</td>
                    <td>{s.managerName || "学管待分配"}</td>
                    <td>{s.serviceCount}</td>
                    <UpdatedCell updatedAt={s.updatedAt} />
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.panel}</div>
        )}
        {!rows.length && <Empty title={q || orderPeriod || institution ? "没有匹配的学生" : "还没有学生档案"} />}
        <PageNav
          page={current}
          total={rows.length}
          size={24}
          change={setPage}
        />
      </section>
    </>
  );
}
