"use client";
import { useState, useEffect, useCallback } from "react";
import { ArrowLeft, RefreshCw, Inbox, Activity } from "lucide-react";
import { request, useSite, studentPath } from "./ui";
import { MailReadiness } from "./mail-readiness";
import { Report } from "./professor-report";
import "./sync-monitor.css";

const path = "mail/monitor";
const names: Record<string, string> = {
  task: "定时任务",
  mail: "邮箱收发",
  identify: "教授识别",
  drive: "Drive 建档与绑定",
  extract:"AI 提取", direct:"教授库写入", reconcile:"联系记录核对",
  directory:"申请校信息库", excel:"旧写表规则",
  binding: "自动绑定",
  archive: "新生建档",
  backfill: "历史补拉",
  block: "阻断",
  delay: "延迟",
  review: "待核对",
  wait: "等待中",
  ok: "正常",
  skip: "无须处理",
  off: "未启用",
  unknown: "状态未知",
  closed: "已恢复",
};
const stages = ["mail", "identify", "extract", "direct", "reconcile", "drive", "task"];
const statuses = ["block", "delay", "review", "closed", "wait", "ok", "off", "skip", "unknown"];
const clock = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Tokyo",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const time = (at?: number) => (at ? clock.format(at) : "暂无记录");
const elapsed = (ms: number) =>
  ms >= 3600000
    ? Math.floor(ms / 3600000) + " 小时 " + Math.floor((ms % 3600000) / 60000) + " 分"
    : ms >= 60000
      ? Math.floor(ms / 60000) + " 分"
      : "不足 1 分钟";
type Lane = { ok?: boolean; end?: number; success?: number; remaining?: number; uid?: number; progress?: number };
type Check = {
  key: string;
  stage: string;
  state: string;
  student?: string;
  service?: string;
  book?: string;
  box?: number;
  job?: string;
  message?: number;
  contact?: number;
  row?: number;
  version?: string;
  importedVersion?: string;
  rounds?: number;
  since?: number;
  success?: number;
  code?: string;
  result?: string;
  impact?: string[];
  retry?: string;
  retryAt?: number;
  incoming?: Lane;
  outgoing?: Lane;
  headers?: number;
  backfill?: boolean;
  parent?: string;
  slow?: boolean;
  start?: number;
  end?: number;
  progress?: number;
  failed?: number;
  started?: number;
  finished?: number;
  email?: boolean;
  reply?: boolean;
};
type Incident = {
  id: number;
  object: string;
  first: number;
  last: number;
  closed?: number;
  owner?: string;
  claimed?: number;
  mute?: number;
  prior?: number;
  level: string;
  detail: Check;
  retries: number;
  history: { at: number; action: string; note: string; actor: string }[];
  proof?: { at: number; method: string; result?: string; scope: string[] };
};
type Data = {
  at: number;
  since: number;
  state: string;
  notify: boolean;
  armed?: boolean;
  limits: { warn: number; block: number };
  released?: number;
  acceptance?: {
    since: number;
    due: number;
    passed: boolean;
    items: { key: string; label: string; ok: boolean; detail: string }[];
  };
  notes: string[];
  checks: Check[];
  events: Incident[];
  descriptions: Record<string, [string, string]>;
  notices: { id: number; at: number; kind: string; code: string; n: number }[];
  peak: Record<string, { count: number; longest: number }>;
  baseline: {
    services: number;
    mailboxes: number;
    workbooks: number;
    approvedRoots: number;
    otherFiles: { book: string; code: string }[];
  };
};
function LaneInfo({ name, lane }: { name: string; lane: Lane }) {
  return (
    <div>
      <b>{name}</b> · {lane.ok ? "检查完成" : lane.end ? "未完成" : "等待检查"} · 最近成功 {time(lane.success)} ·
      待补拉 {lane.remaining ?? "未知"} · 游标 {lane.uid ?? "未知"} · 推进 {time(lane.progress)}
    </div>
  );
}
export default function SyncMonitor() {
  const { w, go, user } = useSite();
  const [data, set] = useState<Data>(),
    [error, fail] = useState(""),
    [busy, lock] = useState(false);
  const [tab, view] = useState("events"),
    [stage, select] = useState(""),
    [status, filter] = useState(""),
    [search, find] = useState(""),
    [duration, limit] = useState(0),
    [owner, assign] = useState(""),
    [reason, byReason] = useState("");
  const [note, explain] = useState("核对授权"),
    [minutes, mute] = useState(30),
    [size, more] = useState(60),
    [sub, open] = useState("");
  const load = useCallback(async () => {
    try {
      set(await request<Data>(path));
      fail("");
    } catch {
      set(undefined);
      fail("无法获取监控记录，当前状态未知。");
    }
  }, []);
  useEffect(() => {
    const first = setTimeout(load, 0);
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, 60000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [load]);
  async function act(action: string, id: number, limits?: {warn:number;block:number}) {
    if (busy) return;
    lock(true);
    try {
      await request(path, "POST", { action, id, note, minutes, ...limits });
      await load();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      lock(false);
    }
  }
  const heading = (
    <div className="sm-heading">
      <button className="btn" onClick={() => (sub ? open("") : go(user.role === "admin" ? "admin/imports" : "services"))}>
        <ArrowLeft size={15} />
        {sub ? "同步监控" : user.role === "admin" ? "管理后台" : "服务工作台"}
      </button>
      <h2>异常监控 V2.0</h2>
      {user.role === "admin" && <>
        <button className="btn" onClick={() => open("readiness")}>邮件准备看板</button>
        <button className="btn" onClick={() => open("report")}>教授库扫描报告</button>
      </>}
      <button className="btn" onClick={load}>
        <RefreshCw size={14} />
        刷新
      </button>
    </div>
  );
  if (sub && user.role === "admin")
    return (
      <section className="sync-view">
        {heading}
        {sub === "readiness" ? <MailReadiness back={() => open("")} /> : <Report seq={0} reload={load} />}
      </section>
    );
  if (!data || data.state !== "on")
    return (
      <section className="sync-view">
        {heading}
        <p role="status">
          {error ||
            (!data
              ? "正在获取记录…"
              : data.state === "off"
                ? "监控已暂停，原有同步任务独立运行。"
                : "状态未知，上次采集 " + time(data.at))}
        </p>
      </section>
    );
  const b = data.baseline,
    at = data.at;
  const students = new Map(w.students.map((s) => [s.id, s.name]));
  const title = (c: Check) =>
    c.job
      ? names[c.job]
      : c.student
        ? students.get(c.student) || c.student
        : c.key === "drive:shared"
          ? "共用授权"
          : "系统";
  const why = (c: Check) =>
    data.descriptions[c.code || ""]?.[0] ||
    c.result ||
    (c.slow ? "运行时间较长，仍有进度" : c.backfill ? "正在补拉历史邮件" : names[c.state]);
  const owners = new Set(data.events.map((e) => e.owner).filter(Boolean));
  const rows: { c: Check; i?: Incident }[] =
    tab === "events" ? data.events.map((i) => ({ i, c: i.detail })) : data.checks.map((c) => ({ c }));
  const list = rows.filter(({ c, i }) => {
    const state = i?.closed ? "closed" : i?.level || c.state;
    return (
      (!stage || stage === c.stage) &&
      (!status || status === state) &&
      (!reason || reason === c.code) &&
      (!duration || (i?.closed || at) - (i?.first || c.since || at) >= duration * 60000) &&
      (!owner || (i?.owner || "-") === owner) &&
      [title(c), c.student, c.service, c.book, c.key, c.job, why(c), i?.id, ...(c.impact || [])]
        .join(" ")
        .toLowerCase()
        .includes(search.trim().toLowerCase())
    );
  });
  const selectView = (v: string, s = "") => {
    view(v);
    select(s);
    filter("");
    find("");
    assign("");
    limit(0);
    byReason("");
    more(60);
  };
  return (
    <section className="sync-view">
      {heading}
      <div className="sm-meta">
        <span>
          <Activity size={16} /> {data.notify ? "站内通知已开启" : "静默采集"} · 直连规则{(data as {directNotify?:boolean}).directNotify?"通知开启":"静默采集"} · 东京时间 {time(at)}
        </span>
        <span>
          采集自 {time(data.since)} · {b.services} 份在办服务 · {b.mailboxes} 个邮箱 · {b.workbooks} 份关联工作簿
          · {b.approvedRoots} 个批准目录
        </span>
      </div>
      {error && <p role="alert">{error}</p>}
      {data.acceptance && (
        <details className="sm-gate" open={!data.notify}>
          <summary>
            <strong>{data.notify ? "运行检查" : "自动验收"} · {data.acceptance.items.filter(t=>t.ok).length} / {data.acceptance.items.length} 项通过</strong>
            <span>{data.notify ? "通知开启于 " + time(data.released) :
              !data.armed ? "自动开启已暂停" : at < data.acceptance.due ?
              "最早于 " + time(data.acceptance.due) + " 开启" : "等待剩余项目通过"}</span>
          </summary>
          <p>直连观察自 {time(data.acceptance.since)}（东京时间）。{data.notify ?
            "后续检查发现的异常将按权限提醒。" : "静默满 48 小时且全部通过后才会开启。"}业务提醒发给管理员和教务主管，系统提醒仅发给管理员。</p>
          <ul>{data.acceptance.items.map(t=>(
            <li key={t.key}><span className={t.ok?"sm-pass":"sm-hold"}>{t.ok?"通过":"待验"}</span>
              <div><strong>{t.label}</strong><small>{t.detail}</small></div></li>
          ))}</ul>
        </details>
      )}
      {!!data.notices.length && (
        <aside className="sm-notices">
          <button className="btn" disabled={busy} onClick={() => act("read", data.notices[0].id)}>
            标为已读
          </button>
          {data.notices.map((n) => (
            <div key={n.id}>
              {time(n.at)} · {n.kind} · {data.descriptions[n.code]?.[0]} {n.n} 项
            </div>
          ))}
        </aside>
      )}
      <div className="sm-summary">
        {stages.map((k) => {
          const current = data.checks.filter((c) => c.stage === k),
            eligible = current.filter((c) => !["off", "skip"].includes(c.state)),
            ok = eligible.filter((c) => c.state === "ok").length;
          const alerts = data.events.filter((e) => !e.closed && e.detail.stage === k).length;
          return (
            <button key={k} className={stage === k ? "selected" : ""} onClick={() => selectView("checks", k)}>
              <span>{names[k]}</span>
              <strong>
                {ok}
                <small> / {eligible.length} 正常</small>
              </strong>
              <small>
                {alerts ? <em>{alerts} 项异常</em> : "无活动事件"} ·{" "}
                {eligible.filter((c) => c.state === "wait").length} 等待
              </small>
            </button>
          );
        })}
      </div>
      <div className="sm-tabs">
        {[
          ["events", "异常清单"],
          ["checks", "运行概况"],
          ["trial", "试运行记录"],
        ].map(([k, label]) => (
          <button key={k} aria-pressed={tab === k} onClick={() => selectView(k)}>
            {label}
          </button>
        ))}
      </div>
      {tab === "trial" ? (
        <div className="sm-panel">
          <h3>近 48 小时的等待峰值</h3>
          <p>邮箱无进展 10 / 30 分钟，识别、提取及入库 {data.limits.warn} / {data.limits.block} 分钟，每小时核对联系记录。建档、绑定和正式入库按各自实际轮次核对。</p>
          {user.role==="admin" && <form className="sm-filters" key={data.limits.warn+"-"+data.limits.block}
            onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);
              void act("limits",0,{warn:Number(f.get("warn")),block:Number(f.get("block"))});
            }}>
            <label>识别及入库预警（分钟）<input type="number" name="warn" min={1} max={119} required defaultValue={data.limits.warn}/></label>
            <label>升级（分钟）<input type="number" name="block" min={2} max={120} required defaultValue={data.limits.block}/></label>
            <button className="btn" disabled={busy}>保存阈值</button>
          </form>}
          {Object.entries(data.peak).map(([k, q]) => (
            <p key={k}>
              {names[k]} · 最多 {q.count} 项 · 最长 {elapsed(q.longest)}
            </p>
          ))}
          <h3>其他工作簿的扫描问题 · {b.otherFiles.length}</h3>
          {b.otherFiles.map((f) => (
            <p key={f.book}>
              工作簿 {f.book} · {data.descriptions[f.code]?.[0]}
            </p>
          ))}
        </div>
      ) : (
        <>
          <div className="sm-filters">
            <input
              aria-label="搜索"
              placeholder="学生、服务编号或工作簿编号"
              value={search}
              onChange={(e) => find(e.target.value)}
            />
            <select aria-label="环节" value={stage} onChange={(e) => select(e.target.value)}>
              <option value="">所有环节</option>
              {stages.map((k) => (
                <option key={k} value={k}>
                  {names[k]}
                </option>
              ))}
            </select>
            <select aria-label="状态" value={status} onChange={(e) => filter(e.target.value)}>
              <option value="">所有状态</option>
              {statuses
                .filter((k) => (tab === "events" ? statuses.indexOf(k) < 4 : k !== "closed"))
                .map((k) => (
                  <option key={k} value={k}>
                    {names[k]}
                  </option>
                ))}
            </select>
            <select aria-label="异常" value={reason} onChange={(e) => byReason(e.target.value)}>
              <option value="">全部异常类型</option>
              {Object.entries(data.descriptions).map(([k, [v]]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
            {tab === "events" && (
              <select aria-label="负责人" value={owner} onChange={(e) => assign(e.target.value)}>
                <option value="">所有负责人</option>
                <option value="-">未接手</option>
                {[...owners].map((k) => (
                  <option key={k} value={k}>
                    {k === user.id ? "我" : k}
                  </option>
                ))}
              </select>
            )}
            <select aria-label="持续时间" value={duration} onChange={(e) => limit(+e.target.value)}>
              <option value="0">持续时间</option>
              {[10, 30, 60, 130, 1440].map((m) => (
                <option key={m} value={m}>
                  至少 {m} 分钟
                </option>
              ))}
            </select>
          </div>
          <div className="sm-panel">
            <div className="sm-line sm-labels">
              <span>状态</span>
              <span>环节与对象 · {list.length}</span>
              <span>当前结果或原因</span>
              <span>首次发现 / 等待起点</span>
              <span>最近成功</span>
            </div>
            {!list.length && (
              <div className="sm-empty">
                <Inbox size={24} /> {tab === "events" ? "没有符合条件的异常事件" : "没有符合条件的运行记录"}
              </div>
            )}
            {list.slice(0, size).map(({ c, i }) => {
              const state = i?.closed ? "closed" : i?.level || c.state,
                start = i?.first || c.since;
              const related = data.checks.filter(
                (r) =>
                  r.key === c.key ||
                  r.parent === c.key ||
                  r.key === c.parent ||
                  (c.student && r.student === c.student && (!r.service || !c.service || r.service === c.service)),
              );
              const current = related.find((r) => r.key === c.key);
              return (
                <details key={tab + (i?.id || c.key)}>
                  <summary className="sm-line">
                    <span className={"sm-tag " + state}>{names[state]}</span>
                    <span>
                      <b>{title(c)}</b>
                      <small>
                        {names[c.stage]} {c.box ? " · #" + c.box : ""} {i ? " · 事件 " + i.id : ""}
                      </small>
                    </span>
                    <span>
                      {why(c)}
                      {c.headers ? <small>{c.headers} 封仅保存信头</small> : null}
                      {c.parent && <small>关联上游 {c.parent}</small>}
                    </span>
                    <span>
                      {start ? time(start) : "—"}
                      {start && <small>{elapsed((i?.closed || at) - start)}</small>}
                    </span>
                    <span>
                      {time(i?.proof?.at || c.success)}
                      <small>
                        {i?.owner
                          ? i.owner === user.id
                            ? "我已接手"
                            : i.owner
                          : i && !i.closed
                            ? "待接手"
                            : "查看详情"}
                      </small>
                    </span>
                  </summary>
                  <div className="sm-more">
                    {c.code && (
                      <p>
                        <b>建议处理</b>　{data.descriptions[c.code]?.[1]}
                      </p>
                    )}
                    <p>
                      对象 {c.key}　{c.service && "服务 " + c.service}　{c.book && "工作簿 " + c.book}　

                      {c.importedVersion && "入库版本 " + c.importedVersion}　
                      {c.rounds != null && "已检查 " + c.rounds + " 轮"}
                    </p>
                    {c.impact?.length ? (
                      <p>
                        影响 {c.impact.length} 项 · {c.impact.join("、")}
                      </p>
                    ) : null}
                    {(c.job || c.box) && (
                      <p>
                        启动 {time(c.start || c.started)} · 完成 {time(c.end || c.finished)} · 最近失败{" "}
                        {time(c.failed)} · 进展 {time(c.progress)}
                      </p>
                    )}
                    {c.incoming && <LaneInfo name="收件" lane={c.incoming} />}
                    {c.outgoing && <LaneInfo name="发件" lane={c.outgoing} />}
                    {c.retryAt ? <p>下次可重试 {time(c.retryAt)}</p> : null}
                    {c.student && (
                      <button className="btn" onClick={() => go(studentPath(c.student!, c.service))}>
                        打开学生档案
                      </button>
                    )}
                    <h4>关联环节的最新记录</h4>
                    {related.map((r) => (
                      <div key={r.key}>
                        {names[r.stage]} · {r.key} · {why(r)} · 最近成功 {time(r.success)}{" "}
                        {r.email ? " · 邮箱一致" : ""}
                        {r.reply && r.success ? " · 含回信" : ""}
                      </div>
                    ))}
                    {i && (
                      <>
                        <p>
                          最近发生 {time(i.last)} · 重试 {i.retries} 次 {i.prior ? " · 上次事件 #" + i.prior : ""}{" "}
                          {i.mute && i.mute > at ? " · 静默至 " + time(i.mute) : ""}
                        </p>
                        {i.proof ? (
                          <p>
                            {i.proof.method==="规则停用"?"停用":"恢复"} {time(i.closed)} · {i.proof.method} · {i.proof.result} · 核实{" "}
                            {i.proof.scope.length} 项
                          </p>
                        ) : (
                          <div className="sm-filters">
                            <select value={note} aria-label="处理说明" onChange={(e) => explain(e.target.value)}>
                              {data.notes.map((n) => (
                                <option key={n}>{n}</option>
                              ))}
                            </select>
                            <button
                              className="btn primary"
                              disabled={busy || !!i.owner}
                              onClick={() => act("claim", i.id)}
                            >
                              {i.owner ? "已接手" : "确认接手"}
                            </button>
                            <select value={minutes} aria-label="静默时长" onChange={(e) => mute(+e.target.value)}>
                              {[15, 30, 60, 120].map((n) => (
                                <option key={n} value={n}>
                                  {n} 分钟
                                </option>
                              ))}
                            </select>
                            <button className="btn" disabled={busy} onClick={() => act("mute", i.id)}>
                              静默
                            </button>
                            {current?.retry && current.code === c.code && (
                              <button className="btn" disabled={busy} onClick={() => act("retry", i.id)}>
                                仅重试此对象
                              </button>
                            )}
                          </div>
                        )}
                        {i.history.map((h, k) => (
                          <div key={k}>
                            {time(h.at)} · {h.actor === "system" ? "系统" : h.actor} · {h.action} {h.note}
                          </div>
                        ))}
                      </>
                    )}
                  </div>
                </details>
              );
            })}
            {size < list.length && (
              <button className="btn" onClick={() => more(size + 60)}>
                继续显示
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
