"use client";
import { useEffect, useRef, useState } from "react";
import { ArrowLeft, FileSearch, RotateCw } from "lucide-react";
import { request } from "./ui";
import "./mail-readiness.css";

type Result = {
  editable?: boolean;
  error?: string;
  blankTitle: boolean;
  entered: number;
  tests: number;
  excluded: number;
  invalid: number;
  schools: number;
  contacts: number;
  replies: number;
  tagged: number;
  protectedCells: number;
  manualCells: number;
  flags: { label: string; count: number; rows: number[] }[];
  handled?: Result["flags"];
  reserved?: number;
  hiddenRows?: number;
  duplicates?: number;
  signed?: number;
};
type Entry = {
  name: string;
  service: string;
  phase: string;
  terms: string[];
  file?: string;
  mail: string;
  enabled: boolean;
  issue: boolean;
  at?: number;
  report?: Result;
};
type State = { running: boolean; writeDefault?: boolean; progress?: { done: number; total: number }; error?: string; rows?: Entry[] };
const phase: Record<string, string> = { applying: "出愿中", progress: "进行中", paused: "暂停中" };
const valid = (r: Entry) => !!r.report && !r.report.error;
const blocked = (r: Entry) => r.enabled && r.report?.editable === false;
const waiting = (r: Entry) => r.enabled && r.mail === "未绑定";
const needs = (r: Entry) =>
  !valid(r) || !!r.report?.flags?.length || r.issue || r.mail === "异常" || blocked(r);
const empty = (r: Entry) => valid(r) && !r.report?.entered;
const rate = (n: number, d: number) => (d ? ((100 * n) / d).toFixed(1) + "%" : "—");
const filters: Record<string, (r: Entry) => boolean> = {
  全部: () => true,
  待复核: needs,
  写入受限: blocked,
  空表: empty,
  只读: (r) => r.report?.editable === false,
  邮箱未绑定: (r) => r.mail === "未绑定",
  写入已开启待绑邮箱: waiting,
  已有回信: (r) => !!r.report?.replies,
  已去重: (r) => !!r.report?.duplicates,
  含预留行: (r) => !!r.report?.reserved,
  含隐藏行: (r) => !!r.report?.hiddenRows,
  含测试行: (r) => !!r.report?.tests,
};
function rowLabel(f: Result["flags"][number]) {
  const groups: string[] = [];
  for (let i = 0; i < f.rows.length; i++) {
    const start = f.rows[i];
    while (f.rows[i + 1] === f.rows[i] + 1) i++;
    groups.push(start === f.rows[i] ? String(start) : start + "–" + f.rows[i]);
  }
  return "第 " + groups.join("、") + (f.count > f.rows.length ? " 等" : "") + " 行";
}
function ReviewList({ rows }: { rows: Entry[] }) {
  const check = rows.filter((r) => r.file && r.report && needs(r));
  const holds = rows.filter(blocked);
  if (!check.length) return null;
  return (
    <>
      {!!holds.length && (
        <div className="mail-warning" role="status">
          <strong>写入受限 · {holds.map((r) => r.name).join("、")}</strong>
          <div>
            检查时，服务账号只能查看这些工作簿。邮箱同步和提醒独立运行，写回 Excel 需要单独的编辑权限。
          </div>
        </div>
      )}
      <details className="mr-method mr-list">
        <summary>复核清单 · {check.length} 份 · 展开查看原因和行号</summary>
        {check.map((r) => (
          <div className="mr-item" key={r.service}>
            <a
              target="_blank"
              rel="noreferrer"
              href={"https://docs.google.com/spreadsheets/d/" + r.file + "/edit"}
            >
              {r.name} ↗
            </a>
            <div>
              {blocked(r) && <div>写入受限</div>}
              {r.issue && <div>同步异常，请核对邮件设置</div>}
              {r.mail === "异常" && <div>邮箱异常</div>}
              {r.report?.error && <div>{r.report.error}</div>}
              {r.report?.blankTitle && <div>首行标题为空，已核对六列表头</div>}
              {r.report?.flags?.map((f) => (
                <div key={f.label}>
                  {f.label} · {f.count} 处 · {rowLabel(f)}
                </div>
              ))}
              {!!r.report?.invalid && <small>排除 {r.report.invalid} 行</small>}
            </div>
          </div>
        ))}
      </details>
    </>
  );
}
function StudentRow({ r, writeDefault }: { r: Entry; writeDefault?: boolean }) {
  const [expanded, toggle] = useState(false);
  const a = valid(r) ? r.report : undefined;
  const structure = !r.file
    ? "未绑定"
    : r.report?.error
      ? "检查失败"
      : !a
        ? "未检查"
        : a.flags.length
          ? "需复核"
          : empty(r)
            ? "空表"
            : "通过";
  return (
    <div className="mr-entry">
      <button className="mr-line" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
        <span>
          <strong>{r.name}</strong>
          <small>
            {phase[r.phase]} · {r.terms.join(" / ") || "批次待补"}
          </small>
        </span>
        <span className={needs(r) ? "mr-check" : ""}>
          {structure}
          <small>{r.report?.editable == null ? "权限待查" : r.report.editable ? "可编辑" : "只读"}</small>
        </span>
        <span>
          {r.mail}
          <small className={blocked(r) ? "mr-blocked" : ""}>
            {!r.file && writeDefault ? "默认开启，待关联" :
              blocked(r) ? "写入受限" : r.issue ? "同步异常" : waiting(r) ? "已开启，待绑邮箱" :
              r.enabled ? "开关已开启" : "未启用写入"}
          </small>
        </span>
        <span>{a?.schools ?? "—"}</span>
        <span>{a?.contacts ?? "—"}</span>
        <span>{a?.replies ?? "—"}</span>
        <span>{a ? rate(a.replies, a.contacts) : "—"}</span>
        <span aria-hidden>{expanded ? "−" : "+"}</span>
      </button>
      {expanded && (
        <div className="mr-details">
          <div className="mail-tools">
            <strong>申请 {r.service.slice(-8)}</strong>
            {r.file && (
              <a
                href={"https://docs.google.com/spreadsheets/d/" + r.file + "/edit"}
                target="_blank"
                rel="noreferrer"
              >
                查看原表 ↗
              </a>
            )}
          </div>
          {r.report?.error && <div className="mr-check">{r.report.error}</div>}
          {a && (
            <>
              <div>
                登记 {a.entered} 行 · 未联系 {a.excluded} 行 · 异常排除 {a.invalid} 行 · 另排除测试 {a.tests}{" "}
                行
              </div>
              <div>
                回信栏已有内容 {a.protectedCells} 格，其中未以系统回信标记开头 {a.manualCells}{" "}
                格。可识别的回信编号 {a.tagged} 个。
              </div>
              {a.handled?.map((f) => (
                <div key={f.label}>
                  {f.label} · {f.count} 处 · {rowLabel(f)}
                </div>
              ))}
              {a.flags.map((f) => (
                <div className="mr-check" key={f.label}>
                  {f.label} · {f.count} 处 · {rowLabel(f)}
                </div>
              ))}
            </>
          )}
          {!r.file && <div>请返回匹配列表，确认此申请的工作簿。</div>}
          {r.report?.editable === false && <div>当前原表只读，自动更新需要单独核实编辑权限。</div>}
        </div>
      )}
    </div>
  );
}
export function MailReadiness({ back }: { back: () => void }) {
  const [state, set] = useState<State>(),
    [busy, wait] = useState(true),
    [error, warn] = useState("");
  const [filter, choose] = useState("全部"),
    [query, find] = useState("");
  const seq = useRef(0);
  async function load(start = false) {
    const id = ++seq.current;
    wait(true);
    warn("");
    try {
      const data = await request<State>(
        "mail/readiness",
        start ? "POST" : "GET",
        start ? { action: "scan" } : undefined,
      );
      if (id === seq.current) set(data);
    } catch (e) {
      if (id === seq.current) warn((e as Error).message);
    } finally {
      if (id === seq.current) wait(false);
    }
  }
  useEffect(() => {
    let live = true;
    queueMicrotask(() => {
      if (live) void load();
    });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    if (!state?.running || error) return;
    const timer = setTimeout(() => void load(), 2500);
    return () => clearTimeout(timer);
  }, [state, error]);
  const rows = state?.rows || [],
    count = (fn: (r: Entry) => boolean) => rows.filter(fn).length;
  const passed = rows.filter(valid);
  const sum = (
    k:
      | "contacts"
      | "replies"
      | "tests"
      | "tagged"
      | "manualCells"
      | "invalid"
      | "excluded"
      | "hiddenRows"
      | "reserved"
      | "signed"
      | "duplicates",
  ) => passed.reduce((n, r) => n + (r.report![k] ?? 0), 0);
  const contacts = sum("contacts"),
    replies = sum("replies");
  const show = rows.filter(
    (r) =>
      filters[filter](r) &&
      [r.name, ...r.terms, phase[r.phase], r.service.slice(-8)].join(" ").includes(query.trim()),
  );
  const time = rows.find((r) => r.at)?.at;
  return (
    <div className="dialog-body mail-pane mr-board">
      <div className="mail-tools">
        <button className="btn" onClick={back}>
          <ArrowLeft size={15} />
          返回匹配列表
        </button>
        <h3>邮件准备看板</h3>
        <button className="btn" aria-label="刷新看板" onClick={() => load()} disabled={busy}>
          <RotateCw size={14} />
        </button>
        <button
          className="btn primary"
          onClick={() => load(true)}
          disabled={busy || state?.running || !rows.some((r) => r.file)}
        >
          <FileSearch size={15} />
          只读检查全部原表
        </button>
      </div>
      {(error || state?.error) && (
        <div role="alert" className="mail-warning">
          {error || state?.error}
        </div>
      )}
      {state?.running ? (
        <section role="status" className="mail-block">
          <strong>
            正在只读核对 {state.progress ? state.progress.done + " / " + state.progress.total : "在办申请"}
          </strong>
          <progress value={state.progress?.done} max={state.progress?.total || 1} />
          <small>可关闭窗口，稍后重新打开查看结果。不会启用邮箱或修改原表。</small>
        </section>
      ) : !state ? (
        <div role="status">{busy ? "正在读取申请…" : "请刷新看板"}</div>
      ) : (
        <>
          <small>
            {time
              ? "检查开始于 " + new Date(time).toLocaleString("zh-CN", { hour12: false })
              : "首次使用请点击只读检查全部原表"}{" "}
            · 只检查已绑定的在办申请，不启用邮箱或写入。表格和权限有变更后请重新检查。
          </small>
          <div className="mr-metrics">
            <div>
              表头通过 / 在办
              <strong>
                {passed.length} / {rows.length}
              </strong>
            </div>
            <div>
              登记教授人次<strong>{passed.length ? contacts : "—"}</strong>
            </div>
            <div>
              有回信人次<strong>{passed.length ? replies : "—"}</strong>
            </div>
            <div>
              登记回复率<strong>{rate(replies, contacts)}</strong>
            </div>
          </div>
          <div className="mr-summary">
            <span>已关联 {count((r) => !!r.file)}</span>
            <span>可编辑 {time ? count((r) => r.report?.editable === true) : "待查"}</span>
            <span>已启用邮箱 {count((r) => r.mail === "已启用")}</span>
            <span>写入开关已开 {count((r) => r.enabled)}</span>
            <span>其中待绑定邮箱 {count(waiting)}</span>
            <span>检查失败 {count((r) => !!r.report?.error)}</span>
          </div>
          {state.writeDefault && <small>新申请默认开启自动写入。系统关联原表后计入开关数量，邮箱同步成功并通过原表复核后开始写入。</small>}
          <ReviewList rows={rows} />
          {passed.some((r) => !r.report?.handled) && <small>部分数据按旧规则统计，请重新检查原表。</small>}
          {passed.some((r) => r.report?.handled?.length) && (
            <details className="mr-method mr-list">
              <summary>
                已按规则处理 · 隐藏 {sum("hiddenRows")} 行 · 预留 {sum("reserved")} 行 · 去重{" "}
                {sum("duplicates")} 行 · 署名确认 {sum("signed")} 行
              </summary>
              <small>只调整统计，保留原表全部内容。以下项目无需处理。</small>
              {passed
                .filter((r) => r.report?.handled?.length)
                .map((r) => (
                  <div key={r.service} className="mr-item">
                    <a
                      target="_blank"
                      rel="noreferrer"
                      href={"https://docs.google.com/spreadsheets/d/" + r.file + "/edit"}
                    >
                      {r.name} ↗
                    </a>
                    <div>
                      {r.report?.handled?.map((f) => (
                        <div key={f.label}>
                          {f.label} · {f.count} 处 · {rowLabel(f)}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
            </details>
          )}
          <details className="mr-method">
            <summary>
              统计口径与排除项 · 测试 {sum("tests")} 行 · 异常排除 {sum("invalid")} 行 · 未联系{" "}
              {sum("excluded")} 行
            </summary>
            <small>
              每份申请按学校和姓名去空格、统一全半角后去重。同一教授在不同学生的记录分开计算。所属学院可留空。多人同栏时，只计能由唯一回信署名确认的联系人。仅填学校的预留行、测试、明确未联系、隐藏行、公式行、合并行和身份不全的记录不计入分母。按回信栏文本估算有回信人数，排除常见未回复、退信和自动回复标记。该比例只反映表内登记，无法证明邮件已送达或完整还原往来次数。
            </small>
            <small>
              回信栏已有 {sum("manualCells")} 格非系统标记内容，保留原文供核对。可识别的系统回信编号{" "}
              {sum("tagged")} 个。筛选仅影响下方明细。
            </small>
          </details>
          <div className="mail-tools drive-filters">
            <input
              type="search"
              aria-label="搜索申请"
              placeholder="搜索姓名、阶段或年月"
              value={query}
              onChange={(e) => find(e.target.value)}
            />
            <select aria-label="筛选准备状态" value={filter} onChange={(e) => choose(e.target.value)}>
              {Object.entries(filters).map(([tag, fn]) => (
                <option value={tag} key={tag}>
                  {tag} {count(fn)}
                </option>
              ))}
            </select>
            <small>显示 {show.length} 份 · 点击行查看明细</small>
          </div>
          <div className="mr-scroll" role="region" aria-label="学生申请准备明细" tabIndex={0}>
            <div className="mr-line mr-label">
              {["学生 / 申请时间", "原表 / 权限", "邮箱 / 写入", "学校", "教授", "回信", "回复率", ""].map(
                (t) => (
                  <span key={t}>{t}</span>
                ),
              )}
            </div>
            {show.map((r) => (
              <StudentRow r={r} writeDefault={state.writeDefault} key={r.service} />
            ))}
            {!show.length && <small>暂无符合条件的申请。</small>}
          </div>
        </>
      )}
    </div>
  );
}
