"use client";
import { useMemo, useState } from "react";
import { roles } from "../../lib/profile/model";
import { payrollList, payrollRows } from "../../lib/profile/payroll-list";
import { performanceLabels } from "../../lib/profile/performance";
import { CountedFilterOption } from "./counted-filter-option";
import { PerformanceActions, PerformanceBadge } from "./performance";
import { Empty, studentPath, useSite } from "./ui";
import { PageHead, PageNav, SearchBox } from "./workbench";

const pageSize = 24;
export default function RewardsPage() {
  const { w, go } = useSite();
  const [search, setSearch] = useState(""), [month, setMonth] = useState("all"), [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const all = useMemo(() => payrollRows(w), [w]);
  const { rows, monthCounts, statusCounts, summary } = useMemo(() => payrollList(all, search, status, month), [all, search, status, month]);
  const current = Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize)));
  const months = [...monthCounts.keys()].filter(k => k && k !== "all").sort().reverse();
  const monthOption = (value: string) => <CountedFilterOption key={value} value={value} selected={month} reset="all"
    label={value === "all" ? "全部工资年月" : value || "工资月未登记"} count={monthCounts.get(value) ?? 0} unit="份" />;
  return <>
    <PageHead title="奖励结算" subtitle="申请服务结束后，由教务主管或管理员统一确认教务和学管的绩效。工资月默认按实际办理月份计算。" />
    <section className="panel" aria-label="奖励结算明细">
      <div className="toolbar rewards-toolbar">
        <SearchBox placeholder="搜索学生姓名或奖励归属人" value={search} change={v => { setSearch(v); setPage(1); }} />
        <select aria-label="按绩效状态筛选" value={status} onChange={e => { setStatus(e.target.value); setPage(1); }}>
          <CountedFilterOption value="" selected={status} label="全部绩效状态" count={statusCounts.get("") ?? 0} unit="份" />
          {Object.entries(performanceLabels).filter(([k]) => k !== "ongoing").map(([k, label]) =>
            <CountedFilterOption key={k} value={k} selected={status} label={label} count={statusCounts.get(k) ?? 0} unit="份" />)}
        </select>
        <select aria-label="按计入工资年月筛选" value={month} onChange={e => { setMonth(e.target.value); setPage(1); }}>
          {monthOption("all")}{monthOption("")}{month && month !== "all" && !monthCounts.has(month) && monthOption(month)}{months.map(monthOption)}
        </select>
        <small role="status">共 {rows.length} 份服务</small>
      </div>
      {summary.some(group => group.people.length > 0) && <section className="payroll-summary" aria-label="当月绩效汇总">
        <strong>{month} 工资汇总</strong>
        {summary.filter(group => group.people.length > 0).map(({ role, people }) => <div key={role}>
          <b>{roles[role]}</b>　{people.map(([, p]) => p.name + " " + p.count + " 份").join("、")}</div>)}
      </section>}
      {rows.length ? <div className="table-scroll"><table className="data-table rewards-table" aria-label="各服务的绩效和工资年月">
        <thead><tr><th scope="col">学生与服务</th><th scope="col">教务奖励</th><th scope="col">学管奖励</th><th scope="col">绩效办理</th></tr></thead>
        <tbody>{rows.slice((current - 1) * pageSize, current * pageSize).map(row => <tr key={row.service.id}>
          <td><button className="row-name" onClick={() => go(studentPath(row.service.studentId, row.service.id))}>{row.studentName}</button>
            <small>{row.projects || "合同项目待补"} · {row.service.phase === "completed" ? "服务已结束" : "服务未结束"}</small></td>
          {row.rewards.map(r => <td key={r.role}>
            <span className="reward-role-label" aria-hidden="true">{roles[r.role]}奖励</span>
            {!r.matches ? <span className="subtle" aria-label="不符合当前筛选">—</span> : r.month === null ? "不计绩效" : <>
              <strong>{r.name || (r.undated ? "—" : "待分配")}</strong>
              <small>{r.undated ? "绩效已结" : r.registered ? r.month + " 工资" : row.status === "legacy" ? "工资月待核对" : "待确认归属"}</small>
              {r.otherAssignee && <small>当前{roles[r.role]} · {r.otherAssignee}</small>}
            </>}
          </td>)}
          <td><PerformanceBadge s={row.service} /><PerformanceActions s={row.service} /></td>
        </tr>)}</tbody>
      </table></div> : <Empty title={all.length ? "没有符合条件的绩效记录" : "暂无需要办理的绩效"}>
        {search || status || month !== "all" ? <button className="link" onClick={() => { setSearch(""); setStatus(""); setMonth("all"); setPage(1); }}>清除筛选</button>
          : "办理结案后，会在这里列出待确认的服务。"}</Empty>}
      <PageNav page={current} total={rows.length} size={pageSize} change={setPage} />
    </section>
  </>;
}
