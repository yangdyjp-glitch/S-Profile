"use client";
import { useEffect, useMemo, useRef } from "react";
import { ArrowLeft, ChevronRight, ListFilter, UserRound } from "lucide-react";
import { labelOf, phases, roles, type Catalog } from "../../lib/profile/model";
import { statisticsScopes, studentStatistics, targetCombination, type Metric, type StaffRole, type StatisticsScope } from "../../lib/profile/statistics";
import { compareStudentNames } from "../../lib/profile/student-list";
import { ProjectNames } from "./project-names";
import { Empty, Section, studentPath, useSite } from "./ui";
import { PageHead, PageNav } from "./workbench";
import "./statistics.css";

const staffRoles = ["teacher", "manager"] as const;
function overviewPath(scope: StatisticsScope, role: StaffRole) {
  return scope === "active" && role === "teacher" ? "statistics" : `statistics/${scope}/${role}`;
}

function StaffSwitch({ label, role, change }: { label: string; role: StaffRole; change: (next: StaffRole) => void }) {
  return (
    <div className="segmented stats-switch" role="group" aria-label={label}>
      {staffRoles.map((value) => <button type="button" key={value} aria-pressed={role === value}
        className={role === value ? "selected" : ""} onClick={() => change(value)}>按{roles[value]}</button>)}
    </div>
  );
}

type StatisticsReport = ReturnType<typeof studentStatistics>;
type StaffRow = StatisticsReport["staff"][number];
function RosterFilters({ report, person, metric, scope, role }: {
  report: StatisticsReport; person: StaffRow; metric: Metric; scope: StatisticsScope; role: StaffRole;
}) {
  const { go } = useSite();
  const phase = report.phaseColumns.find(p => person.phases.get(p) === metric);
  const project = report.projects.find(p => person.projects.get(p.id) === metric);
  const choose = (key: string) => go(`statistics/${scope}/${role}/${key}`);
  const corresponding = (row: StaffRow) =>
    project ? row.projects.get(project.id)! : phase ? row.phases.get(phase)! : row.total;
  return (
    <div className="roster-filters" role="group" aria-label="名单筛选">
      <label>
        <span><UserRound size={16} aria-hidden="true" />{roles[role]}</span>
        <select data-filter-menu={roles[role] + "老师"} aria-label={"切换" + roles[role] + "老师"} title={person.name} value={metric.key}
          onChange={e => choose(e.target.value)}>
          {report.staff.map(row => <option key={row.id} value={corresponding(row).key}>{row.name}</option>)}
        </select>
      </label>
      <label>
        <span><ListFilter size={16} aria-hidden="true" />{project ? "项目" : "状态"}</span>
        <select data-filter-menu={project ? "项目或服务状态" : "服务状态"} aria-label="切换服务状态" title={project?.name ?? (phase ? phases[phase] : "全部状态")}
          value={metric.key} onChange={e => choose(e.target.value)}>
          {project && <option value={metric.key}>{project.name}</option>}
          <option value={person.total.key}>全部状态</option>
          {report.phaseColumns.map(p => <option key={p} value={person.phases.get(p)!.key}>{phases[p]}</option>)}
        </select>
      </label>
    </div>
  );
}

function StudentRoster({ metric, scope, role, page, path, catalogs, report }: {
  metric: Metric; scope: StatisticsScope; role: StaffRole; page: number; path: string; catalogs: Catalog[]; report: StatisticsReport;
}) {
  const { go } = useSite();
  const heading = useRef<HTMLHeadingElement>(null);
  const person = report.staff.find(row => row.total === metric ||
    [...row.phases.values(), ...row.projects.values()].includes(metric));
  const members = useMemo(() => [...metric.members.values()].sort((a, b) =>
    compareStudentNames(a.student.name, b.student.name) || a.student.id.localeCompare(b.student.id)), [metric]);
  const projects = useMemo(() => new Map(catalogs.filter((c) => c.kind === "project").map((c) => [c.id, c.name])), [catalogs]);
  const pageSize = 24;
  const current = Math.max(1, Math.min(page, Math.ceil(members.length / pageSize)));
  useEffect(() => {
    // Keep keyboard focus on the active picker when switching staff or status.
    if (heading.current?.closest("header")?.contains(document.activeElement)) return;
    heading.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [path, current]);
  return (
    <div className="stats-page">
      <header className="roster-heading">
        <div className="roster-identity">
          <h1 tabIndex={-1} ref={heading}>{!person && metric.title + " · "}学生名单</h1>
          <strong aria-live="polite" aria-atomic="true">{members.length} <small>人</small></strong>
          <span>{statisticsScopes[scope]} · {roles[role]}视图</span>
        </div>
        {person && <RosterFilters report={report} person={person} metric={metric} scope={scope} role={role} />}
        <a className="roster-back" href={"#" + overviewPath(scope, role)}><ArrowLeft size={16} aria-hidden="true" />返回数据统计</a>
      </header>
      <section className="panel stats-roster" aria-label="学生名单">
        {members.length ? (
          <div className="table-scroll">
            <table className="data-table stats-roster-table" aria-label="学生及匹配的服务">
              <thead><tr><th scope="col">学生姓名</th><th scope="col">匹配的服务</th></tr></thead>
              <tbody>{members.slice((current - 1) * pageSize, current * pageSize).map(({ student, services }) => (
                <tr key={student.id}>
                  <th scope="row"><a className="row-name" href={"#" + studentPath(student.id, services[0].id)}>{student.name}</a></th>
                  <td><ul className="stats-service-list">{services.map((service) => metric.key.split("/").at(-1)==="submitted" ?
                    report.byService.get(service.id)?.map(a=><li key={a.id}><a href={"#"+studentPath(student.id,service.id)+"/school/"+a.id}>
                      <strong>{labelOf(catalogs,a.school)}</strong><span>{[a.faculty,labelOf(catalogs,a.project,""),a.program,a.intake].filter(Boolean).join(" · ")}</span>
                      <span>{a.submittedOn||"日期未知"}{a.withdrawnOn && " · 已撤回"}</span><ChevronRight size={14} aria-hidden="true" />
                    </a></li>) : (
                    <li key={service.id}>
                      <a href={"#" + studentPath(student.id, service.id)}>
                        <span className={"stage-pill " + service.phase}>{phases[service.phase]}</span>
                        <span><ProjectNames names={service.projects.map((id) => projects.get(id) || "项目待补")} fallback="项目待补" /></span>
                        <span className="subtle">{targetCombination(service.targets) || "目标待补"}</span>
                        {service.major && <span>{service.major}</span>}
                        <ChevronRight size={14} aria-hidden="true" />
                      </a>
                    </li>
                  ))}</ul></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        ) : <Empty title="这组暂无学生" />}
        {members.length > pageSize && <PageNav page={current} size={pageSize} total={members.length}
          change={(next) => go(path + (next > 1 ? "?page=" + next : ""))} />}
      </section>
    </div>
  );
}

export default function StatisticsPage({ route }: { route: string }) {
  const { w: { students, services, applications, catalogs, plans }, go } = useSite();
  const [path, query] = route.split("?");
  const [, scopePart, rolePart, ...metricParts] = path.split("/");
  const scope: StatisticsScope = scopePart === "completed" ? "completed" : scopePart === "all" ? "all" : "active";
  const role: StaffRole = rolePart === "manager" ? "manager" : "teacher";
  const report = useMemo(() => studentStatistics({ students, services, applications, catalogs, plans }, scope, role),
    [students, services, applications, catalogs, plans, scope, role]);
  const metricKey = metricParts.join("/");
  if (metricKey) {
    const selected = report.metrics.get(metricKey);
    if (!selected) return <Empty title="当前范围内没有这个分组" action={<a className="btn" href={"#" + overviewPath(scope, role)}>返回数据统计</a>} />;
    const page = Number(new URLSearchParams(query).get("page"));
    return <StudentRoster report={report} metric={selected} scope={scope} role={role} page={Number.isSafeInteger(page) ? page : 1} path={path} catalogs={catalogs} />;
  }
  const href = (m: Metric) => `#statistics/${scope}/${role}/${m.key}`;
  const count = (m: Metric) => (
    <a href={href(m)} className="stats-count" aria-label={m.title + "，" + m.members.size + " 人，查看学生名单"}>{m.members.size}</a>
  );
  const card = (m: Metric, tone?: string) => (
    <a key={m.key} className="stats-card" data-tone={tone} href={href(m)}
      aria-label={m.title + "，" + m.members.size + " 人，查看学生名单"}>
      <span>{m.title}</span><strong>{m.members.size}<small>人</small></strong>
    </a>
  );
  const changeRole = (next: StaffRole) => go(overviewPath(scope, next));
  return (
    <div className="stats-page">
      <PageHead title="数据统计" count={report.total.members.size + " 人"} scope={statisticsScopes[scope]} subtitle="仅统计申请服务，同一名学生在每个分组内计一次。点击人数可查看名单和对应服务。"
        actions={<div className="segmented stats-switch" role="group" aria-label="统计范围">
          {(Object.keys(statisticsScopes) as StatisticsScope[]).map((value) =>
            <button type="button" key={value} aria-pressed={scope === value} className={scope === value ? "selected" : ""}
              onClick={() => go(overviewPath(value, role))}>{statisticsScopes[value]}</button>)}
        </div>} />
      <Section title={scope === "completed" ? "结案前学生状况" : "学生状况"}>
        <div className="stats-cards">
          {card(report.total, "total")}
          {[...report.statuses].map(([label, m]) => card(m, label === "暂停中" ? "paused" : undefined))}
        </div>
        <p className="stats-note">{scope === "active" ? "收到合格通知后仍继续申请的学生，也计入当前在服。"
          : "已完成包含所有已结束的申请服务，按结案前的学生状况统计。"}同一学生有多份服务时，可以出现在多个分组。</p>
      </Section>
      <div className="stats-grid">
        <Section title="各目标时间的出愿情况">
          {report.targets.length ? (
            <div className="table-scroll"><table className="data-table stats-table stats-targets" aria-label="各目标时间的出愿情况">
              <thead><tr><th scope="col">目标时间</th><th scope="col">目标学生</th><th scope="col">出愿中阶段人数</th>
                {plans && <><th scope="col">拟出愿条数</th><th scope="col">出愿中条数</th></>}
                <th scope="col">递交人数</th><th scope="col">已出愿条数</th></tr></thead>
              <tbody>{report.targets.map((row) => <tr key={row.total.key}><th scope="row">{row.label}</th>
                <td>{count(row.total)}</td><td>{count(row.applying)}</td>{plans && <><td>{row.planned}</td><td>{row.processing}</td></>}<td>{count(row.submitted)}</td><td>{row.formal}</td></tr>)}</tbody>
              <tfoot><tr><th scope="row">跨组去重</th><td>{count(report.total)}</td><td>—</td>{plans && <><td>{report.planned}</td><td>{report.processing}</td></>}
                <td>{count(report.submitted)}</td><td>{report.formal}</td></tr></tfoot>
            </table></div>
          ) : <Empty title="当前范围暂无服务" />}
          {plans && report.months.size>0 && <details className="plan-months"><summary>按实际递交月查看</summary>
              {[...report.months].sort(([a],[b])=>a.localeCompare(b)).map(([month,n])=><span key={month}>{month} · {n} 条</span>)}</details>}
            <p className="stats-note">「出愿中阶段人数」按服务阶段统计。{plans && "「出愿中条数」按正在办理的学校记录统计。"}同一学生递交多校计一人，实际撤回仍保留递交历史。</p>
        </Section>
        <Section title="老师负责人数" action={<StaffSwitch label="负责人数的老师类型" role={role} change={changeRole} />}>
          <div className="table-scroll"><table className="data-table stats-table stats-staff" aria-label={roles[role] + "负责人数"}>
            <thead><tr><th scope="col">{roles[role]}老师</th><th scope="col">总人数</th>
              {report.phaseColumns.map((phase) => <th key={phase} scope="col">{phases[phase]}</th>)}</tr></thead>
            <tbody>{report.staff.map((person) => <tr key={person.id}><th scope="row">{person.name}</th><td>{count(person.total)}</td>
              {report.phaseColumns.map((phase) => <td key={phase}>{count(person.phases.get(phase)!)}</td>)}</tr>)}</tbody>
          </table></div>
        </Section>
      </div>
      <Section title="项目与老师分布" action={<StaffSwitch label="项目分布的老师类型" role={role} change={changeRole} />}>
        <div className="table-scroll" role="region" aria-label="项目与老师分布表格" tabIndex={0}>
          <table className="data-table sticky stats-table stats-matrix" aria-label={roles[role] + "与合同项目的学生人数"}>
            <thead><tr><th scope="col">{roles[role]}老师</th>{report.projects.map((p) => <th key={p.id} scope="col">{p.name}</th>)}<th scope="col">总人数</th></tr></thead>
            <tbody>{report.staff.map((person) => <tr key={person.id}><th scope="row">{person.name}</th>
              {report.projects.map((p) => <td key={p.id}>{count(person.projects.get(p.id)!)}</td>)}<td>{count(person.total)}</td></tr>)}</tbody>
            <tfoot><tr><th scope="row">项目总人数</th>{report.projects.map((p) => <td key={p.id}>{count(p.total)}</td>)}<td>{count(report.total)}</td></tr></tfoot>
          </table>
        </div>
        <p className="stats-note">一名学生可计入多个合同项目。行、列总人数分别去重。</p>
      </Section>
    </div>
  );
}
