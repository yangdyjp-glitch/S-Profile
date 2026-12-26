"use client";
import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useSite } from "./ui";
import { getDirectory, postDirectory } from "./professor-recommend";
import { NameReview, type NameReviewData } from "./professor-names";

type FileRow = {
  id: string;
  title: string;
  version: string;
  matches: number;
  suggestions: string[];
  warnings?: string[];
  student: string;
  service: string;
  active: boolean;
  rows?: number;
  missing?: string[];
  editable: boolean;
  error?: string;
  invalid: number;
  excluded: number;
  imported?: boolean;
  historical?: boolean;
  heldRows?: number[];
  unchanged?: boolean;
};
type Run = {
  nameReview?: NameReviewData;
  id: string;
  mode: string;
  started: number;
  done: boolean;
  error?: string;
  files: FileRow[];
  unavailable?: { id: string; title: string }[];
  totals?: {
    imported?: number;
    unchanged?: number;
    pending?: number;
    emailSources?: number;
    initial?: { people: number; sources: number; held: number; historical: number; historicalRows: number;
      anchors: number; statuses: Record<string, number> };
    files: number;
    readable: number;
    rows: number;
    bound: number;
    failed: number;
    ambiguousRows: number;
    activeStudents?: number;
    activeWithFile: number;
    activeReadable: number;
    activeEditable: number;
    activeMultiFile: number;
    emails: number;
    excluded: number;
    readOnly: number;
    unbound: number;
    unmatched: number;
    multiple: number;
    uniqueNameOnly: number;
    missing: Record<string, number>;
  };
};
type Result = {
  report?: Run;
  hourly?: boolean;
  emailAuto?: boolean;
  priorReview?: NameReviewData;
  priorStarted?: number;
  running: boolean;
  configured: boolean;
  allowImport: boolean;
  events: { seq: number; actor: string; action: string; at: number; reason: string; batch: string }[];
};
const when = (t: number) => new Date(t).toLocaleString("zh-CN", { hour12: false });
const eventName: Record<string, string> = {
  merge: "合并",
  split: "拆分",
  promise: "确认内诺",
  edit: "资料修订",
};
export function Report({ seq, reload }: { seq: number; reload: () => void }) {
  const { w, notice } = useSite();
  const [result, set] = useState<Result>(),
    [error, fail] = useState(""),
    [busy, wait] = useState(false);
  const [query, search] = useState(""),
    [filter, select] = useState(""),
    [limit, more] = useState(60);
  const [reason, basis] = useState(""),
    [bind, choose] = useState(""),
    [service, pick] = useState("");
  const check = useCallback(
    () =>
      getDirectory<Result>("report")
        .then((r) => {
          set(r);
          fail("");
        })
        .catch((e) => fail(e.message)),
    [],
  );
  useEffect(() => {
    void check();
  }, [check]);
  useEffect(() => {
    if (!result?.running) return;
    const timer = window.setTimeout(() => void check(), 4000);
    return () => clearTimeout(timer);
  }, [result, check]);
  const run = result?.report,
    total = run?.totals,
    blocked = busy || !!result?.running;
  async function submit(action: string, data: object = {}) {
    wait(true);
    fail("");
    try {
      await postDirectory(action, { ...data, seq, reason });
      basis("");
      choose("");
      pick("");
      notice(["preview", "import"].includes(action) ? "任务已启动" : "已记录核对结果");
      await check();
      reload();
    } catch (e) {
      fail((e as Error).message);
    } finally {
      wait(false);
    }
  }
  const files = (run?.files || []).filter(
    (f) =>
      (!filter ||
        (filter === "failed" && f.error) ||
        (filter === "missing" && f.missing?.length) ||
        (filter === "unbound" && !f.service) ||
        (filter === "readonly" && !f.editable)) &&
      f.title.includes(query.trim()),
  );
  const selected = run?.files.find((f) => f.id === bind);
  const current = w.services.find((s) => s.id === service);
  const name = (id: string) => w.students.find((s) => s.id === id)?.name || "历史学生";
  return (
    <>
      <div className="pf-bar">
        <h3>工作进程表核对</h3>
        <button
          className="btn"
          disabled={busy}
          onClick={() => {
            void check();
            reload();
          }}
        >
          <RefreshCw size={14} />
          刷新
        </button>
        <button
          className="btn primary"
          disabled={!result?.configured || blocked}
          onClick={() => submit("preview")}
        >
          {result?.running ? "正在扫描…" : "只读试扫描"}
        </button>
      </div>
      <div className="pf-note">
        {result && <p>教授库增量同步 · {result.hourly ? "每小时自动运行" : "未启用或等待正式导入"}　
          教授邮箱写入 · {result.emailAuto ? "已开启，沿用已确认的邮件工作簿" : "未开启自动模式"}</p>}
        {run?.started
          ? when(run.started) +
            " · " +
            (run.mode === "preview" ? "只读试扫描" : run.mode === "sync" ? "增量同步" : "已核对导入")
          : "暂无扫描记录"}
        {!result?.allowImport && "　手动导入已关闭。试扫描不会改动 Drive 文件或访问学生邮箱。"}
        {result && !result.configured && " 尚未配置根目录。"}
        {result?.running && run && !run.done && " 已检查 " + run.files.length + " 份。"}
        {run && !run.done && !result?.running &&
          (result?.hourly && run.mode === "sync" ? " 任务中断，下轮自动重试。" : " 任务中断，请重新试扫描。")}
      </div>
      {(error || run?.error) && <p role="alert">{error || run?.error}</p>}
      {total && (
        <>
          <div className="pf-figures">
            {[
              ["工作簿", total.files],
              ["读取成功", total.readable],
              ["有效教授行", total.rows],
              ["已绑定文件", total.bound],
              ["读取异常", total.failed],
            ].map(([label, v]) => (
              <div key={label}>
                <small>{label}</small>
                <b>{v}</b>
              </div>
            ))}
          </div>
          {total.initial && <div className="pf-note">
            <strong>本批建立 {total.initial.people.toLocaleString("zh-CN")} 份档案</strong>
            <p>关联 {total.initial.sources.toLocaleString("zh-CN")} 行来源，另存 {total.initial.held} 行非个人记录。
              其中 {total.initial.historical} 份历史表尚未绑定，暂不计入学生人数。{total.initial.anchors} 行保留了合并区域的学校依据。</p>
            <p>{Object.entries(total.initial.statuses).map(([k,v]) => k + " " + v).join(" · ")}。待核实档案可能包含同一人的不同记录。</p>
          </div>}
          {total.activeStudents !== undefined && (
            <p>
              在办申请共 {total.activeStudents} 人。按已绑定或候选归属唯一统计，{total.activeWithFile}{" "}
              人有候选表，
              {total.activeReadable} 人有可读表，{total.activeEditable} 人有可编辑表，{total.activeMultiFile}{" "}
              人对应多份。姓名匹配仅供核对。
            </p>
          )}
          <p>
            待绑定 {total.unbound} 份，其中单一候选 {total.uniqueNameOnly} 份，重名 {total.multiple}{" "}
            份，未匹配 {total.unmatched} 份。只读文件 {total.readOnly} 份。
          </p>
          <p>
            有邮箱 {total.emails} 行，已排除测试 {total.excluded} 行。
            {run?.mode === "preview" ? "身份待核实 " + total.ambiguousRows + " 行。" : ""}
            有效行数包含重复教授。
          </p>
          <p>
            缺列工作簿数量（按文件统计）　
            {Object.entries(total.missing)
              .map(([k, v]) => k + " " + v + " 份")
              .join(" · ") || "无"}
          </p>
          {run?.nameReview && <NameReview data={run.nameReview} key={run.id} />}
          {run?.mode === "sync" && <p>本轮更新 {total.imported} 份，跳过未变化的 {total.unchanged} 份，
            待确认归属 {total.pending} 份。库内有邮箱的来源共 {total.emailSources} 行。</p>}
          {result?.priorReview && <details>
            <summary>查看正式导入时的同名核对报告{result.priorStarted ? " · " + when(result.priorStarted) : ""}</summary>
            <NameReview data={result.priorReview} />
          </details>}
          {run?.unavailable?.map((f) => (
            <p key={f.id} role="alert">
              来源失效 · {f.title}
            </p>
          ))}
          <div className="pf-bar">
            <input
              aria-label="搜索文件"
              placeholder="按工作簿名称查找"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            <select aria-label="查看范围" value={filter} onChange={(e) => select(e.target.value)}>
              <option value="">全部文件</option>
              <option value="failed">读取异常</option>
              <option value="unbound">待绑定</option>
              <option value="missing">存在缺列</option>
              <option value="readonly">无编辑权限</option>
            </select>
            <span>{files.length} 份</span>
          </div>
          <div className="pf-scroll">
            <table>
              <thead>
                <tr>
                  {["工作进程表", "版本", "有效行", "申请服务", "编辑权限", "核对结果"].map((k) => (
                    <th key={k}>{k}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {files.slice(0, limit).map((f) => (
                  <tr key={f.id}>
                    <td>
                      <a
                        href={"https://drive.google.com/open?id=" + encodeURIComponent(f.id)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {f.title}
                      </a>
                    </td>
                    <td>{f.version}</td>
                    <td>{f.rows ?? "—"}</td>
                    <td>
                      {f.service
                        ? name(f.student) + " · " + (f.active ? "在办" : "历史")
                        : f.matches === 1
                          ? "候选待核实"
                          : f.matches
                            ? "重名待核实"
                            : "待绑定"}
                      {!!f.warnings?.length && <small>{f.warnings.join(" · ")}</small>}
                      {result?.allowImport && !f.service && !f.error && (
                        <button
                          className="pf-link"
                          onClick={() => {
                            choose(f.id);
                            pick("");
                          }}
                        >
                          核实
                        </button>
                      )}
                    </td>
                    <td>{f.editable ? "可编辑" : "只读"}</td>
                    <td>
                      {f.error ||
                        [
                          f.historical ? "历史来源已入库" : f.imported ? "已导入" : f.unchanged ? "无变化" : "读取成功",
                          f.heldRows?.length ? "非个人记录另存于第 " + f.heldRows.join("、") + " 行" : "",
                          f.missing?.length ? "缺 " + f.missing.join("、") : "",
                          f.excluded ? "排除测试 " + f.excluded + " 行" : "",
                          f.invalid ? "无效 " + f.invalid + " 行" : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {limit < files.length && (
            <button className="btn" onClick={() => more(limit + 100)}>
              显示更多
            </button>
          )}
          {result?.allowImport && selected && (
            <div className="pf-line">
              {selected.title}
              <div className="pf-bar">
                <select aria-label="确认归属" value={service} onChange={(e) => pick(e.target.value)}>
                  <option value="">选择已核实的服务</option>
                  {w.services
                    .filter((s) => s.serviceType !== "teaching")
                    .sort(
                      (a, b) =>
                        Number(selected.suggestions.includes(b.id)) -
                        Number(selected.suggestions.includes(a.id)),
                    )
                    .map((s) => (
                      <option key={s.id} value={s.id}>
                        {name(s.studentId)} · {s.major} · {s.targets.join("、")} · {s.id.slice(0, 8)}
                      </option>
                    ))}
                </select>
                <input
                  aria-label="绑定依据"
                  placeholder="核实依据"
                  value={reason}
                  onChange={(e) => basis(e.target.value)}
                />
                <button
                  className="btn"
                  disabled={blocked || !reason || !current}
                  onClick={() => submit("bind", { file: bind, service, student: current?.studentId })}
                >
                  确认只读绑定
                </button>
              </div>
            </div>
          )}
          {result?.allowImport && run?.mode === "preview" && (
            <button
              className="btn primary"
              disabled={blocked}
              onClick={() => {
                if (window.confirm("确认导入已核实归属、版本未变化的文件？"))
                  void submit("import", { batch: run.id });
              }}
            >
              导入已核实文件
            </button>
          )}
        </>
      )}
      {!!result?.events.length && (
        <details>
          <summary>操作记录与批次撤销</summary>
          <input
            placeholder="撤销依据"
            aria-label="撤销依据"
            value={reason}
            onChange={(e) => basis(e.target.value)}
          />
          {result.events.map((e) => (
            <div key={e.seq} className="pf-line">
              {when(e.at)}　{eventName[e.action] || e.action} · {e.actor} · {e.reason}
              <small>批次 {e.batch}</small>
              <button
                className="btn"
                disabled={!reason || blocked}
                onClick={() => {
                  if (window.confirm("确认撤销该批次的全部变更？")) void submit("undo", { batch: e.batch });
                }}
              >
                撤销批次
              </button>
            </div>
          ))}
        </details>
      )}
    </>
  );
}
