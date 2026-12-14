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
  const [search, setSearch] = useState(""), [period, setPeriod] = useState("all"), [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const all = useMemo(() => payrollRows(w), [w]);
  const available = useMemo(() => payrollList(all, "", "", "all"), [all]);
  const { rows, yearCounts, monthCounts, statusCounts, summary } = useMemo(
    () => !search && !status && period === "all" ? available : payrollList(all, search, status, period),
    [all, available, search, status, period],
  );
  const current = Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize)));
  // Derive both controls from one period so switching years always clears the old month.
  const year = period.slice(0, 4);
  const hasYear = year.length === 4;
  const years = [...available.yearCounts.keys()].sort().reverse();
  const months = [...available.monthCounts.keys()].filter(key => key.startsWith(year + "-")).sort().reverse();
  const [resetNote, setResetNote] = useState("");
  const selectPeriod = (value: string) => {
    const annual = value.length === 4;
    let cleared = "";
    if (value && value !== "all" && !(annual ? yearCounts : monthCounts).has(value)) {
      const matchesSearch = payrollList(all, search, "", value).rows.length > 0;
      if (status) { setStatus(""); cleared = "绩效状态"; }
      if (search && !matchesSearch) { setSearch(""); cleared = cleared ? "绩效状态和搜索条件" : "搜索条件"; }
    }
    setResetNote(cleared ? (annual ? "该年" : "该月") + "没有符合原筛选的记录，已清除" + cleared + "。" : "");
    setPeriod(value);
    setPage(1);
  };
  const periodOption = (value: string) => {
    const annual = value.length === 4;
    const label = annual ? value + "年" : Number(value.slice(5)) + "月";
    const count = (annual ? yearCounts : monthCounts).get(value);
    const total = (annual ? available.yearCounts : available.monthCounts).get(value);
    // Keep booked periods accessible even when another filter would hide all of their records.
    if (!count && total) return <option key={value} value={value}
      data-filter-label={label + " · 清除冲突筛选"} data-filter-count={total + "份"}>
      {label}（全部记录 {total} 份，清除冲突筛选）
    </option>;
    return <CountedFilterOption key={value} value={value} selected={annual ? year : period}
      label={label} count={count ?? 0} unit="份" />;
  };
  return <>
    <PageHead title="奖励结算" count={rows.length + " 份服务"} subtitle="申请服务结束后，由教务主管或管理员统一确认教务和学管的绩效。工资月默认按实际办理月份计算。" />
    <section className="panel" aria-label="奖励结算明细">
      <div className="toolbar rewards-toolbar">
        <SearchBox placeholder="搜索学生姓名或奖励归属人" value={search} change={v => { setResetNote(""); setSearch(v); setPage(1); }} />
        <select data-filter-menu="绩效状态" aria-label="按绩效状态筛选" value={status} onChange={e => { setResetNote(""); setStatus(e.target.value); setPage(1); }}>
          <CountedFilterOption value="" selected={status} label="全部绩效状态" count={statusCounts.get("") ?? 0} unit="份" />
          {Object.entries(performanceLabels).filter(([k]) => k !== "ongoing").map(([k, label]) =>
            <CountedFilterOption key={k} value={k} selected={status} label={label} count={statusCounts.get(k) ?? 0} unit="份" />)}
        </select>
        <div className="payroll-period" role="group" aria-label="工资年月">
          <span>工资年月</span>
          <select data-filter-menu="工资年份" data-filter-layout="period" aria-label="按工资年份筛选" value={year} onChange={e => selectPeriod(e.target.value)}>
            <CountedFilterOption value="all" selected={year} reset="all" label="全部年份" count={monthCounts.get("all") ?? 0} unit="份" />
            <CountedFilterOption value="" selected={year} reset="all" label="工资月未登记" count={monthCounts.get("") ?? 0} unit="份" />
            {hasYear && !available.yearCounts.has(year) && periodOption(year)}
            {years.map(periodOption)}
          </select>
          <select data-filter-menu="工资月份" data-filter-layout="period" aria-label="按工资月份筛选" disabled={!hasYear}
            value={period} onChange={e => selectPeriod(e.target.value)}>
            {!hasYear ? <option value={year}>{year === "all" ? "请先选择年份" : "未登记月份"}</option> : <>
              <CountedFilterOption value={year} selected={period} reset={year} label="全部月份" count={yearCounts.get(year) ?? 0} unit="份" />
              {period !== year && !available.monthCounts.has(period) && periodOption(period)}
              {months.map(periodOption)}
            </>}
          </select>
        </div>
      </div>
      {resetNote && <p className="section-pad subtle" role="status">{resetNote}</p>}
      {summary.some(group => group.people.length > 0) && <section className="payroll-summary" aria-label={period === year ? "全年绩效汇总" : "当月绩效汇总"}>
        <strong>{period === year ? year + "年" : period} 工资汇总</strong>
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
        {search || status || period !== "all" ? <button className="link" onClick={() => { setResetNote(""); setSearch(""); setStatus(""); setPeriod("all"); setPage(1); }}>清除筛选</button>
          : "办理结案后，会在这里列出待确认的服务。"}</Empty>}
      <PageNav page={current} total={rows.length} size={pageSize} change={setPage} />
    </section>
  </>;
}
