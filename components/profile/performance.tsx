"use client";
import { useEffect, useMemo, useState } from "react";
import { catalogOptionLabel, closureKinds, currentClosure, labelOf, roles, tokyoDay, type Service } from "../../lib/profile/model";
import { booked, handlingMonth, performanceStatus, performanceSummary, rewardRoles, settledWithoutMonth, unknownHistoricalRecipient, type RewardRole } from "../../lib/profile/performance";
import { Dialog, Field, FormShell, useSite } from "./ui";

export function PerformancePrompt({ s, dismiss }: { s: Service; dismiss: () => void }) {
  const [initial] = useState(s);
  const view = useMemo(() => ({ title: "绩效确认", node: <PerformanceEditor s={initial} dismiss={dismiss} /> }), [initial, dismiss]);
  return <Dialog view={view} close={dismiss} />;
}

export function PerformanceBadge({ s }: { s: Service }) {
  const { status, label, month } = performanceSummary(s);
  const color = status === "included" || status === "partial" || status === "settled" ? "positive" : status === "pending" || status === "legacy" ? "amber" : "";
  return <span className={"tag " + color}>
    {month ? <span>{label} <time dateTime={month}>{month} 工资</time></span> : label}
  </span>;
}

export function PerformanceActions({ s }: { s: Service }) {
  const { open, user } = useSite(), status = performanceStatus(s);
  if (user?.canConfirmPerformance !== true) return null;
  const openEditor = (adjust: boolean) => open(adjust ? "更正绩效" : "绩效确认", <PerformanceEditor s={s} adjust={adjust} />);
  return <div className="actions performance-actions">
    {s.phase === "completed" && status !== "included" && status !== "settled" && <button type="button" className="row-action edit"
      onClick={() => openEditor(false)}>{status === "excluded" || status === "partial" ? "重新核对" : "办理绩效"}</button>}
    {rewardRoles.some(role => booked(s.rewards[role]) || settledWithoutMonth(s, role)) && <button type="button" className="row-action edit"
      onClick={() => openEditor(true)}>更正绩效</button>}
  </div>;
}

type EditorProps = { s: Service; adjust?: boolean; dismiss?: () => void };
const noAward = "__no_award__";
export function PerformanceEditor({ s: initial, adjust = false, dismiss }: EditorProps) {
  const { close, user } = useSite(), [s, reload] = useState(initial);
  if (user?.canConfirmPerformance !== true) return <>
    <div className="dialog-body">只有教务主管或管理员可以办理绩效。</div>
    <footer className="dialog-foot"><button className="btn" onClick={dismiss ?? close}>关闭</button></footer>
  </>;
  if (!adjust && (s.phase !== "completed" || ["included", "settled"].includes(performanceStatus(s)))) return <>
    <div className="dialog-body"><PerformanceBadge s={s} /><p>当前服务无需再次办理绩效。</p></div>
    <footer className="dialog-foot"><button className="btn" onClick={dismiss ?? close}>关闭</button></footer>
  </>;
  return <PerformanceForm key={s.version} s={s} adjust={adjust} dismiss={dismiss} reload={reload} />;
}
function PerformanceForm({ s, adjust = false, dismiss, reload }: EditorProps & { reload: (s: Service) => void }) {
  const { w } = useSite(), st = w.students.find(v => v.id === s.studentId);
  const closure = currentClosure(s), status = performanceStatus(s);
  const [decision, setDecision] = useState(adjust ? "adjust" : closure?.kind === "refund" || closure?.kind === "abandoned" ? "" : "include");
  const [today, setToday] = useState(handlingMonth);
  const [override, setOverride] = useState<string | null>(null), [reason, setReason] = useState("");
  useEffect(() => {
    const update = () => setToday(handlingMonth());
    const timer = window.setInterval(update, 60_000);
    window.addEventListener("focus", update);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", update); };
  }, []);
  const assignee = (role: RewardRole) => role === "teacher" ? s.teacher : st?.manager || "";
  const [edits, setEdits] = useState(() => Object.fromEntries(rewardRoles.map(role => {
    const saved = s.rewards[role], assigned = assignee(role);
    return [role, { recipient: saved?.recipient || (settledWithoutMonth(s, role) ? "" : w.catalogs.some(c => c.id === assigned && c.kind === role && c.active && !c.deleted) ? assigned : ""),
      month: saved?.month || "" }];
  })) as Record<RewardRole, { recipient: string; month: string }>);
  const set = (role: RewardRole, key: "recipient" | "month", value: string) =>
    setEdits(old => ({ ...old, [role]: { ...old[role], [key]: value } }));
  const chooseInclude = () => {
    for (const role of rewardRoles) if (edits[role].recipient === unknownHistoricalRecipient) set(role, "recipient", "");
    setDecision("include");
  };
  const recorded = rewardRoles.filter(role => booked(s.rewards[role]));
  const changed = rewardRoles.filter(role => (booked(s.rewards[role]) || settledWithoutMonth(s, role))
    && (edits[role].recipient !== s.rewards[role]!.recipient || edits[role].month !== s.rewards[role]!.month));
  const needReason = adjust || (decision === "include" &&
    ((override !== null && override !== today) || status === "excluded" || status === "partial"));
  const ended = s.performance?.endedAt || closure?.at;
  const endedDay = ended && Number.isFinite(Date.parse(ended)) ? tokyoDay(new Date(ended)) : "";
  return <FormShell onDismiss={dismiss} cancelLabel={adjust ? "取消" : "稍后处理"}
    sources={[{ path: "services/" + s.id, row: s, key: "expectedVersion" }]} onReload={([latest]) => reload(latest as Service)}
    submit={adjust ? "保存更正" : decision === "exclude" ? "确认不计绩效" : decision === "settleUndated" ? "确认绩效已结" : "确认计入"}
    unchanged={!decision || (adjust && !changed.length)}
    successMessage={adjust ? "绩效更正已保存" : decision === "exclude" ? "已登记不计绩效" : decision === "settleUndated" ? "已登记绩效已结" : "绩效已计入工资"}
    save={(_, key, write) => write("services/" + s.id + "/performance", "PUT", {
      expectedVersion: s.version, decision, reason,
      ...((decision === "include" || decision === "settleUndated") && { recipients: Object.fromEntries(rewardRoles.map(role => [role, edits[role].recipient === noAward ? null : edits[role].recipient])),
        ...(decision === "include" && override !== null && { month: override }) }),
      ...(adjust && { changes: Object.fromEntries(changed.map(role => [role, edits[role]])) }),
    }, key)}>
    <div className="form-stack performance-form">
      <div className="context-note"><strong>{st?.name} · {s.projects.map(id => labelOf(w.catalogs, id)).join("、") || "合同项目待补"}</strong>
        <div>{[closure && closureKinds[closure.kind], endedDay && ("结束于 " + endedDay)].filter(Boolean).join(" · ")}</div></div>
      {status === "legacy" && <p className="form-intro">这是历史记录。工资月空白的部分请先核实，已有工资月会保留。</p>}
      {!adjust && <div className="actions" role="group" aria-label="绩效办理方式">
        <label><input type="radio" name="decision" value="include" checked={decision === "include"}
          onChange={chooseInclude} /> 计入绩效</label>
        <label><input type="radio" name="decision" value="exclude" checked={decision === "exclude"}
          onChange={() => setDecision("exclude")} /> {recorded.length ? "未登记部分不计绩效" : "不计绩效"}</label>
        {status === "legacy" && <label><input type="radio" name="decision" value="settleUndated" checked={decision === "settleUndated"}
          onChange={() => setDecision("settleUndated")} /> 绩效已结（不登记工资月）</label>}
      </div>}
      {decision === "settleUndated" && <p className="form-intro">本次补登的奖励保留归属，工资月留空，不进入月度工资汇总。已有工资月的记录保持原样。</p>}
      {(adjust || decision === "include" || decision === "settleUndated") && <>
        {decision === "include" && <Field label="计入工资月" required hint="默认按实际办理当月计入，教务和学管同时登记。">
          <input type="month" name="month" value={override ?? today} required onChange={e => setOverride(e.target.value)} /></Field>}
        <div className="form-grid">{rewardRoles.map(role => {
          const saved = s.rewards[role], locked = booked(saved);
          const undated = settledWithoutMonth(s, role);
          if (adjust && !locked && !undated) return null;
          if (!adjust && locked) return <div key={role} className="context-note"><strong>{roles[role]}已登记</strong>
            <div>{labelOf(w.catalogs, saved.recipient)} · {saved.month} 工资（保留）</div></div>;
          const people = w.catalogs.filter(c => c.kind === role && ((c.active && !c.deleted) || c.id === saved?.recipient));
          return <div className="form-stack" key={role}>
            <Field label={roles[role] + "奖励归属人"} required={!undated || !!saved?.recipient || !!edits[role].month}><select required={!undated || !!saved?.recipient || !!edits[role].month} name={role} value={edits[role].recipient}
              onChange={e => set(role, "recipient", e.target.value)}><option value="">{undated && !saved?.recipient ? "姓名未登记" : "请选择"}</option>
              {!adjust && <option value={noAward}>本角色不计绩效</option>}
              {decision === "settleUndated" && !saved?.recipient && <option value={unknownHistoricalRecipient}>姓名留空（绩效已结）</option>}
              {people.map(c => <option key={c.id} value={c.id}>{catalogOptionLabel(c)}</option>)}</select></Field>
            {adjust && <Field label={roles[role] + "工资月"} required={!undated} hint={undated ? "留空保留历史已结状态。" : undefined}><input type="month" name={role + "Month"} required={!undated}
              value={edits[role].month} onChange={e => set(role, "month", e.target.value)} /></Field>}
          </div>;
        })}</div>
      </>}
      {decision === "exclude" && <p className="form-intro">{recorded.length ? "保留已经登记的工资记录，其余部分不计绩效。" : "这份服务不会计入教务或学管的工资。"}</p>}
      {decision && <Field label={needReason ? "调整原因" : "备注（选填）"} required={needReason}>
        <textarea name="reason" rows={2} required={needReason} value={reason} onChange={e => setReason(e.target.value)} /></Field>}
    </div>
  </FormShell>;
}
