"use client";
import { SchoolPlans } from "./school-plans";
import { CrmHints } from "./crm-hints";
import { TailField } from "./tail-payments";
import { StudentMailCard, useStudentMail } from "./mail";
import { profilePath } from "../../lib/profile/portal";
import { RecommendButton } from "./professor-recommend";
import { DeleteServiceButton, DeleteStudentButton } from "./student-recycle";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { archiveServiceOrder } from "../../lib/profile/student-list";
import {
  ArrowRight,
  ChevronDown,
  CircleCheck,
  FileClock,
  FolderOpen,
  GraduationCap,
  Pause,
  Play,
  Plus,
  Undo2,
} from "lucide-react";
import {
  closureKinds,
  currentClosure,
  labelOf,
  labels,
  newestEntries,
  orderedApps,
  phases,
  preparing,
  serviceLabel,
  timeLabel,
  type EntryKind,
  type Revision,
  type Service,
  type Student,
} from "../../lib/profile/model";
import {
  ActionEditor,
  EntryEditor,
  SchoolEditor,
} from "./editors";
import {
  displayField,
  Empty,
  ErrorBox,
  Facts,
  request,
  Section,
  studentPath,
  useSite,
} from "./ui";
import { PageHead } from "./workbench";
import { NewStudentService, TeachingDetail } from "./teaching";
import { ProjectNames } from "./project-names";
import { DetailFields, DetailValue, detailControlId, editableFact } from "./detail-fields";
import { CountedFilterOption } from "./counted-filter-option";
import { PerformanceActions, PerformanceBadge } from "./performance";
function intakeMonths(months: string[], fallback = "待补") {
  return months.length ? months.map((month, i) => (
    <span className="intake-month" key={i}>{month}{i + 1 < months.length && "、"}</span>
  )) : fallback;
}
const timelinePageSize = 12;
function Timeline({
  st,
  serviceId,
  kind,
  nested = false,
}: {
  st: Student;
  serviceId?: string;
  kind: EntryKind;
  nested?: boolean;
}) {
  const { w, open } = useSite(),
    [filter, setFilter] = useState(""),
    [limit, setLimit] = useState(timelinePageSize);
  const moreButton = useRef<HTMLButtonElement>(null);
  const title = kind === "progress" ? "学生跟进" : "出愿跟进";
  const addLabel = kind === "progress" ? "新增跟进" : "新增出愿跟进";
  const entries = useMemo(() => newestEntries(
    w.entries.filter((e) => e.studentId === st.id && (!e.serviceId || e.serviceId === serviceId) && e.kind === kind && !e.voided),
  ), [w.entries, st.id, serviceId, kind]);
  const monthCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of entries) {
      const month = entry.date.slice(0, 7) || "unknown";
      counts.set(month, (counts.get(month) ?? 0) + 1);
    }
    return counts;
  }, [entries]);
  const monthOption = (month: string) => <CountedFilterOption key={month} value={month} selected={filter} unit="条"
    label={month === "unknown" ? "日期待确认" : month || "全部年月"} count={month ? monthCounts.get(month) ?? 0 : entries.length} />;
  const shown = useMemo(() => filter
    ? entries.filter((e) => (e.date.slice(0, 7) || "unknown") === filter)
    : entries, [entries, filter]);
  useEffect(() => {
    const button = moreButton.current;
    if (!button || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) setLimit((n) => n + timelinePageSize);
    }, { root: button.parentElement, rootMargin: "80px" });
    observer.observe(button);
    return () => observer.disconnect();
  }, [limit, shown]);
  return (
    <Section
      title={title}
      nested={nested}
      action={
        <select
          data-filter-menu={title + "年月"}
          className="compact"
          aria-label={"按" + title + "年月筛选"}
          value={filter}
          onChange={(e) => { setFilter(e.target.value); setLimit(timelinePageSize); }}
        >
          {monthOption("")}
          {filter && !monthCounts.has(filter) && monthOption(filter)}
          {[...monthCounts.keys()].sort().reverse().map(monthOption)}
        </select>
      }
    >
      <div className="section-pad">
        <button
          className="btn"
          onClick={() =>
            open(
              addLabel,
              <EntryEditor kind={kind} studentId={st.id} serviceId={serviceId} />,
            )
          }
        >
          <Plus size={15} />
          {addLabel}
        </button>
      </div>
      {shown.length ? (
        <div className="timeline">
          {shown.slice(0, limit).map((e) => (
            <article key={e.id}>
              {(e.date || !e.serviceId) && (
                <div className="timeline-meta">
                  {e.date && <strong>{e.date}</strong>}
                  {!e.serviceId && <span>历史记录 · 待确认所属服务</span>}
                </div>
              )}
              {e.body && <p>{e.body}</p>}
              <div className="actions end">
                <button
                  className="row-action edit"
                  onClick={() =>
                    open(
                      !e.serviceId && serviceId ? "确认归入当前服务并编辑" : "修改跟进记录",
                      <EntryEditor kind={kind} studentId={st.id} serviceId={serviceId} old={e} />,
                    )
                  }
                >
                  {!e.serviceId && serviceId ? "归入本服务" : "编辑"}
                </button>
                <button
                  className="row-action deactivate"
                  onClick={() =>
                    open(
                      "作废跟进记录",
                      <EntryEditor
                        kind={kind}
                        studentId={st.id}
                        old={e}
                        voiding
                      />,
                    )
                  }
                >
                  作废
                </button>
              </div>
            </article>
          ))}
          {shown.length > limit && (
            <button className="btn" ref={moreButton} onClick={() => setLimit((n) => n + timelinePageSize)}>
              载入更早的{title}
            </button>
          )}
        </div>
      ) : (
        <Empty title="暂无此类记录" />
      )}
    </Section>
  );
}
function History({ type, id }: { type: "students" | "services"; id: string }) {
  const { w } = useSite(),
    [rows, setRows] = useState<Revision[]>([]),
    [has, setHas] = useState(true),
    [error, setError] = useState(""),
    [loaded, setLoaded] = useState<typeof w>(),
    [loadingMore, setLoadingMore] = useState(false);
  const requestId = useRef(0);
  const busy = loaded !== w || loadingMore;
  useEffect(() => {
    const current = ++requestId.current;
    request<Revision[]>("history/" + type + "/" + id)
      .then((r) => {
        if (current !== requestId.current) return;
        setRows(r);
        setHas(r.length === 50);
        setError("");
      })
      .catch((e) => {
        if (current === requestId.current) setError(e.message);
      })
      .finally(() => {
        if (current === requestId.current) {
          setLoaded(w);
          setLoadingMore(false);
        }
      });
    return () => { requestId.current = current + 1; };
  }, [type, id, w]);
  async function more() {
    const current = requestId.current;
    setLoadingMore(true);
    try {
      const r = await request<Revision[]>(
        "history/" + type + "/" + id + "?before=" + rows.at(-1)?.seq,
      );
      if (current !== requestId.current) return;
      setError("");
      setRows([...rows, ...r]);
      setHas(r.length === 50);
    } catch (e) {
      if (current === requestId.current) setError((e as Error).message);
    } finally {
      if (current === requestId.current) setLoadingMore(false);
    }
  }
  return (
    <div className="section-pad history-list" aria-busy={busy}>
      <ErrorBox message={error} />
      {rows.map((r) => {
        const before = r.before ? JSON.parse(r.before) : {},
          after = JSON.parse(r.after),
          keys = Object.keys(after).filter(
            (k) =>
              labels[k] &&
              JSON.stringify(before[k]) !== JSON.stringify(after[k]),
          );
        return (
          <details key={r.seq}>
            <summary>
              <span className="history-icon">
                <FileClock size={16} />
              </span>
              <div>
                <strong>{r.action}</strong>
                <small>
                  {r.actor} · {timeLabel(r.at)}
                </small>
              </div>
              <ChevronDown size={16} />
            </summary>
            <div className="history-content">
              {r.entity !== "students" && <small>{r.entity === "services"
                ? displayField("serviceId", r.entityId, w) : r.entityId}</small>}
              {keys.map((k) => (
                <div className="history-diff" key={k}>
                  <b>{labels[k]}</b>
                  {r.before && (
                    <span>原值 {displayField(k, before[k], w)}</span>
                  )}
                  <span>现值 {displayField(k, after[k], w)}</span>
                </div>
              ))}
              {!keys.length && <p>关联记录已更新。</p>}
            </div>
          </details>
        );
      })}
      {!rows.length && !busy && <p className="subtle">暂无变更记录</p>}
      {busy && <p className="desk-loading" role="status">正在加载…</p>}
      {has && !busy && rows.length > 0 && (
        <button className="btn" onClick={more}>
          载入更早记录
        </button>
      )}
    </div>
  );
}
function HistoryPanel({ studentId, serviceId }: { studentId: string; serviceId?: string }) {
  const [expanded, setExpanded] = useState(false);
  const [scope, setScope] = useState("student");
  const scopedService = scope === "service" ? serviceId : undefined;
  return (
    <section className="panel detail-history" aria-labelledby="history-heading">
      <h2 id="history-heading">
        <button type="button" aria-expanded={expanded} aria-controls="student-history-content"
          onClick={() => setExpanded(!expanded)}>
          变更历史 <ChevronDown size={18} aria-hidden="true" />
        </button>
      </h2>
      <div id="student-history-content" hidden={!expanded}>
        {expanded && <>
          {serviceId && (
            <label className="history-scope">
              历史范围
              <select data-filter-menu="历史范围" className="compact" value={scope} onChange={(e) => setScope(e.target.value)}>
                <option value="student">该生全部记录</option>
                <option value="service">仅当前服务</option>
              </select>
            </label>
          )}
          <History key={scopedService || studentId}
            type={scopedService ? "services" : "students"} id={scopedService || studentId} />
        </>}
      </div>
    </section>
  );
}
function Applications({ s }: { s: Service }) {
  const { w, open } = useSite(),
    cat = (v: string) => labelOf(w.catalogs, v),
    apps = orderedApps(
      w.applications.filter((a) => a.serviceId === s.id && !a.voided),
    );
  return (
    <Section
      title={"学校申请 · " + apps.length}
      nested
      action={
        <button
          className="btn"
          onClick={() => open("登记学校申请", <SchoolEditor s={s} />, true)}
        >
          <Plus size={16} />
          登记学校申请
        </button>
      }
    >
      {apps.length ? (
        <div className="record-list">
          {apps.map((a) => (
            <article className="application-card" key={a.id}>
              <header className="record-title">
                <div className="application-school">
                  <span className="record-icon">
                    <GraduationCap size={20} />
                  </span>
                  <div>
                    <h4>{cat(a.school)}</h4>
                    <small>
                      <ProjectNames names={cat(a.project)} />
                      {a.program ? " · " + a.program : ""}
                    </small>
                  </div>
                </div>
                <span className={"tag " + (a.admitted ? "positive" : "")}>
                  {a.admitted ? "正式合格" : "未登记合格"}
                </span>
                {a.final && <span className="tag amber">最终选择</span>}
                <div className="actions">
                  <button
                    className="row-action edit"
                    onClick={() =>
                      open("编辑学校申请", <SchoolEditor old={a} s={s} />, true)
                    }
                  >
                    编辑申请
                  </button>
                  <button
                    className="row-action deactivate"
                    onClick={() =>
                      open("作废学校申请", <SchoolEditor old={a} s={s} voiding />)
                    }
                  >
                    作废
                  </button>
                </div>
              </header>
              <Facts
                values={[
                  ["学校入学时间", a.intake || "待定"],
                  ["出愿截止日", a.deadline || "待定"],
                  ["工作开始月", a.workMonth || "待定"],
                  ...(a.admitted
                    ? ([["收到合格日期", a.received || "历史待补"]] as [
                        string,
                        string,
                      ][])
                    : []),
                  ...(a.final
                    ? ([
                        [
                          "内诺",
                          a.needsOffer ? a.offer || "历史待补" : "无需内诺",
                        ],
                      ] as [string, string][])
                    : []),
                ]}
              />
            </article>
          ))}
        </div>
      ) : (
        <Empty title="暂无已递交的学校申请">
          准备中的学校可以先写入出愿跟进。
        </Empty>
      )}
    </Section>
  );
}
const stageActions = {
  apply: { label: "进入出愿", icon: ArrowRight },
  pause: { label: "暂停服务", icon: Pause },
  resume: { label: "恢复服务", icon: Play },
  return: { label: "退回进行中", icon: Undo2 },
  close: { label: "办理结案", icon: CircleCheck },
  reopen: { label: "撤回误结案", icon: Undo2 },
};
function StageSwitch({ s }: { s: Service }) {
  const { write, notice, refresh } = useSite();
  const [busy, setBusy] = useState(false);
  const applying = s.phase === "progress";
  const target = applying ? "出愿中" : "进行中";
  async function changeStage() {
    if (busy) return;
    setBusy(true);
    try {
      await write("services/" + s.id + "/actions/" + (applying ? "apply" : "return"), "POST", {
        expectedVersion: s.version,
      });
      notice("已转为" + target + "，学校记录保持不变");
    } catch (error) {
      notice(error instanceof Error ? error.message : "切换失败，请刷新后重试");
      await refresh().catch(() => notice("请刷新后核对服务阶段"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <button type="button" className="btn primary" disabled={busy} aria-busy={busy} onClick={changeStage}>
      <ArrowRight size={15} aria-hidden="true" />转为{target}
    </button>
  );
}
function StageActions({ s }: { s: Service }) {
  const { open, w } = useSite();
  const managed = w.planAccess?.services.includes(s.id);
  const ops: (keyof typeof stageActions)[] = [];
  if (preparing(s)) {
    if (!w.planAccess) ops.push(s.phase === "progress" ? "apply" : "return");
    if (s.phase === "progress" || managed) ops.push("pause");
  }
  if (s.phase === "paused") ops.push("resume");
  ops.push(s.phase === "completed" ? "reopen" : "close");
  return (
    <div className="stage-actions" role="group" aria-label="服务阶段操作">
      {managed && preparing(s) && <StageSwitch key={s.id} s={s} />}
      {ops.map((action) => {
        const { label, icon: Icon } = stageActions[action];
        return (
          <button type="button" key={action} className={action === "apply" || action === "resume" ? "btn primary" : "btn"}
            onClick={() => open(label, <ActionEditor s={s} action={action} />)}>
            <Icon size={15} aria-hidden="true" />{label}
          </button>
        );
      })}
    </div>
  );
}
function ServiceHistoryPanels({ s }: { s: Service }) {
  const { w } = useSite();
  const cat = (id: string, fallback?: string) => labelOf(w.catalogs, id, fallback);
  const closure = currentClosure(s);
  if (!closure && !s.pauses.length) return null;
  return (
    <div className="detail-grid service-history-panels">
      {closure && (
        <Section title={"完成情况 · " + closureKinds[closure.kind]}>
          <Facts
            values={[
              ["结束时入学目标", intakeMonths(closure.targets)],
              ["结案说明", closure.note || "未填写"],
              ["结案时间", timeLabel(closure.at)],
            ]}
          />
          {closure.kind === "admission" && (
            <details className="section-pad">
              <summary>查看全部合格申请</summary>
              {w.applications
                .filter(
                  (a) => a.serviceId === s.id && a.admitted && !a.voided,
                )
                .map((a) => (
                  <p key={a.id}>
                    {cat(a.school)} · <ProjectNames names={cat(a.project)} /> {a.program}
                  </p>
                ))}
            </details>
          )}
        </Section>
      )}
      {s.pauses.length > 0 && (
        <Section title="暂停历史">
          <div className="section-pad">
            {s.pauses.map((p, i) => (
              <p key={i}>
                {timeLabel(p.start)} 至{" "}
                {p.end
                  ? timeLabel(p.end)
                  : s.phase === "completed"
                    ? "结案时"
                    : "未恢复"}{" "}
                · {p.reason || "未填原因"}
              </p>
            ))}
          </div>
        </Section>
      )}
    </div>
  );
}
export function StudentDetail({ id, serviceId, legacy }: { id: string; serviceId?: string; legacy: boolean }) {
  const { w, go } = useSite();
  const st = w.students.find((student) => student.id === id);
  const choices = useMemo(() => {
    const services = w.services.filter((service) => service.studentId === id);
    services.sort(archiveServiceOrder);
    return services.map((service) => {
      const projects = service.projects.map((p) => labelOf(w.catalogs, p));
      const label = service.serviceType === "teaching" ? serviceLabel(service, w.catalogs) : [
        "申请", projects.join("、") || "合同项目待补", service.targets.join("、") || "目标待补",
        phases[service.phase], service.major,
      ].filter(Boolean).join(" · ");
      return { service, projects, label };
    });
  }, [id, w.services, w.catalogs]);
  const selected = serviceId ? choices.find(({ service }) => service.id === serviceId) : choices[0];
  const s = selected?.service;
  const selectedId = s?.id;
  const mail = useStudentMail(s && s.serviceType !== "teaching" ? st?.id : undefined, selectedId);
  useEffect(() => {
    if (!selectedId || (!legacy && serviceId)) return;
    const original = legacy ? "service/" + selectedId : studentPath(id);
    if (location.hash === "#" + original) {
      location.replace("#" + studentPath(id, selectedId));
    }
  }, [id, serviceId, selectedId, legacy]);
  if (!st) return <Empty title="找不到学生档案" />;
  const switcher = (choices.length > 1 || (choices.length > 0 && !s)) && (
    <label className="btn service-switch">
      <span aria-hidden="true">切换服务</span><ChevronDown size={14} aria-hidden="true" />
      <select data-filter-menu="切换服务" aria-label="切换服务" value={selectedId || ""} onChange={e => go(studentPath(id, e.target.value))}>
        {!s && <option value="" disabled>请选择该生的服务</option>}
        {choices.map(({ service, label }) => <option key={service.id} value={service.id}>{label}</option>)}
      </select>
    </label>
  );
  if (s?.serviceType === "teaching") return <TeachingDetail st={st} s={s} switcher={switcher} />;
  return (
    <DetailFields scope={st.id + "/" + (selectedId ?? "")}>
      <PageHead
        title={<DetailValue student={st} field="name" label="学生姓名" />}
        switcher={switcher}
        count={choices.length + " 份服务"} scope={s ? "申请服务" : "学生档案"}
        actions={
          <>
            <DeleteStudentButton student={st} />
            {s && mail.pending?.result?.recommend && <RecommendButton key={s.id} service={s} />}
            <NewStudentService studentId={id} />
          </>
        }
      />
      {s && <CrmHints key={s.id} id={s.id} />}
      <div className="service-overview">
        <section className="panel service-summary-row" aria-labelledby="student-summary-heading">
          <h2 id="student-summary-heading">学生资料</h2>
          <Facts values={[
            editableFact("所在地", { student: st, field: "location" }),
            editableFact("当前学管", { student: st, field: "manager" }),
            editableFact("首次签单", { student: st, field: "orderMonth" }),
            ["专业方向", choices.length ? (
              <ul className="archive-majors">
                {choices.filter(c=>c.service.serviceType!=="teaching").map(({ service, projects }) => (
                  <li key={service.id}>
                    <DetailValue service={service} field="major" label="专业方向"
                      describedBy={choices.length > 1 ? "major-context-" + service.id : undefined} />
                    {choices.length > 1 && (
                      <small id={"major-context-" + service.id}>
                        {projects.join("、") || "合同项目待补"}
                        {!!service.targets.length && <> · {intakeMonths(service.targets)}</>}
                        {service.id === selectedId && " · 当前服务"}
                      </small>
                    )}
                  </li>
                ))}
              </ul>
            ) : "待补", s ? detailControlId(s, "major") : undefined],
            ["历次服务", choices.length + " 份"],
            editableFact("语言情况", { student: st, field: "language" }),
          ]} />
        </section>
        <section className="panel service-summary-row detail-summary" aria-label="当前服务">
          <div className="current-service-heading">
            <h2>当前服务</h2>
            {s && <span className={"stage-pill " + s.phase}>{phases[s.phase]}</span>}
            {s && mail.summary?.allowed && (
              mail.summary.hasDrive ? (
                <a className="service-drive" target="_blank" rel="noopener noreferrer"
                  href={profilePath("/api/mail/student-drive?student=" + encodeURIComponent(st.id))}
                  aria-label="在新标签页打开学生的 Google Drive" title="打开学生的 Google Drive 文件夹">
                  <FolderOpen size={15} aria-hidden="true" />Drive
                </a>
              ) : (
                <span className="service-drive" aria-disabled="true" title="该学生尚未关联 Google Drive">
                  <FolderOpen size={15} aria-hidden="true" />未关联
                </span>
              )
            )}
          </div>
          {s && (
            <>
              <Facts values={[
                editableFact("合同项目", { service: s, field: "projects" }),
                editableFact("甲方渠道", { service: s, field: "channel" }),
                editableFact("教务老师", { service: s, field: "teacher" }),
                editableFact("原合同入学目标", { service: s, field: "original" }),
                editableFact("当前入学目标", { service: s, field: "targets" }),
                ["绩效", <PerformanceBadge key="performance" s={s} />],
              ]} />
              <StageActions s={s} />
              <div className="service-footer">
                <Facts values={[["尾款", <TailField key="tail" service={s} />]]} />
                <div className="service-operations">
                  <PerformanceActions s={s} />
                  <DeleteServiceButton student={st} service={s} />
                </div>
              </div>
            </>
          )}
          {!choices.length && <span className="subtle">暂无服务</span>}
          {serviceId && !s && <small role="status">这份服务不在该生档案中。</small>}
        </section>
        {s && (
          <section className="panel service-summary-row progress-summary" aria-labelledby="work-heading">
            <h2 id="work-heading">工作进度</h2>
            <Facts values={[
              editableFact(s.phase === "completed" ? "结束前状况" : "学生状况", { service: s, field: "status" }),
              editableFact("材料准备", { service: s, field: "collection" }),
              editableFact("材料制作", { service: s, field: "production" }),
              editableFact("申请进度", { service: s, field: "progress" }),
              editableFact("申请风险", { service: s, field: "risk" }),
              editableFact("学校出愿信息", { service: s, field: "publication" }),
            ]} />
          </section>
        )}
        {s && <StudentMailCard key={s.id} student={st.id} name={st.name} service={s.id} mail={mail} />}
      </div>
      <StudentRecords st={st} s={s} />
    </DetailFields>
  );
}

// Mail and queue refreshes should not rebuild the timelines or application tables.
const StudentRecords = memo(function StudentRecords({st,s}:{st:Student;s?:Service}) {
  const {w}=useSite();
  const selectedId=s?.id;
  return (
      <div className="overview-records stack">
        {s && <ServiceHistoryPanels s={s} />}
        <Timeline key={selectedId || st.id} st={st} serviceId={selectedId} kind="progress" />
        <Section title="申请与出愿">
          <div className={s ? w.planAccess ? "plan-section" : "detail-grid application-grid" : undefined}>
            {s && (w.planAccess?<SchoolPlans key={s.id} s={s}/>:<Applications s={s} />)}
            <Timeline key={selectedId || st.id} st={st} serviceId={selectedId} kind="application" nested />
          </div>
        </Section>
        {s && (
          <Section title="特记事项与备注">
            <Facts values={[
              editableFact("特记事项", { service: s, field: "special" }),
              editableFact("备注", { service: s, field: "notes" }),
            ]} />
          </Section>
        )}
        <HistoryPanel studentId={st.id} serviceId={selectedId} />
      </div>
  );
});
