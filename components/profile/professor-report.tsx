"use client";
import { useCallback, useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useSite } from "./ui";
import { getDirectory, postDirectory } from "./professor-recommend";

type FileRow = {
  id: string;
  title: string;
  version: string;
  error?: string;
  rows: number;
  people?: number;
  unchanged?: boolean;
  legacy?: boolean;
  layouts?: { sheet: string; cols: string[]; mailMode: string; missing: string }[];
  rejected: [string, number, string, string][];
};
type Run = {
  id: string;
  mode: string;
  started: number;
  done: boolean;
  error?: string;
  files: FileRow[];
  totals?: {
    files: number;
    legacy?: { files: number; contributed: number; rows: number; recognized: number; noUsableMail: number };
    readable: number;
    rows: number;
    people?: number;
    failed: number;
    rejected: number;
    unchanged: number;
    issues: Record<string, number>;
  };
};
type Result = {
  report?: Run;
  hourly: boolean;
  running: boolean;
  configured: boolean;
  allowImport: boolean;
  priorStarted?: number;
  events: { seq: number; actor: string; action: string; at: number; reason: string; batch: string }[];
};
const when = (t: number) => new Date(t).toLocaleString("zh-CN", { hour12: false });
const names = [
  "学校",
  "所属研究科",
  "所属专攻",
  "教授联系邮件",
  "教授姓名",
  "教授职称",
  "研究方向关键词",
  "教授介绍链接",
];
function Missing({ file, letter }: { file: FileRow; letter: string }) {
  const [limit, more] = useState(30);
  const rows = file.rejected.filter((row) => row[2].includes(letter));
  if (!rows.length) return null;
  return (
    <details>
      <summary>核对 {rows.length} 行</summary>
      {rows.slice(0, limit).map(([sheet, n, cols, blank]) => (
        <div key={sheet + "-" + n}>
          {sheet} · 第 {n} 行{blank && <small>缺项或占位　{blank.split("").join("、")}</small>}
          {cols !== blank && <small>格式待核实　{[...cols].filter((c) => !blank.includes(c)).join("、")}</small>}
        </div>
      ))}
      {limit < rows.length && (
        <button className="btn" onClick={() => more(limit + 50)}>
          继续查看
        </button>
      )}
    </details>
  );
}
export function Report({ seq, reload }: { seq: number; reload: () => void }) {
  const { notice } = useSite();
  const [result, set] = useState<Result>(),
    [error, fail] = useState(""),
    [busy, wait] = useState(false);
  const [query, search] = useState(""),
    [filter, select] = useState(""),
    [limit, more] = useState(40);
  const [reason, basis] = useState(""),
    [letter, choose] = useState("");
  const check = useCallback(async () => {
    try {
      const data = await getDirectory<Result>("report");
      set(data);
      fail("");
      return data;
    } catch (e) {
      fail((e as Error).message);
    }
  }, []);
  useEffect(() => {
    void check();
  }, [check]);
  useEffect(() => {
    if (!result?.running) return;
    const timer = window.setInterval(
      () =>
        void check().then((r) => {
          if (r && !r.running) reload();
        }),
      7000,
    );
    return () => clearInterval(timer);
  }, [result, check, reload]);
  const run = result?.report,
    total = run?.totals,
    blocked = busy || !!result?.running;
  async function submit(action: string, data: object = {}) {
    wait(true);
    fail("");
    try {
      await postDirectory(action, { ...data, seq, reason });
      basis("");
      notice(action === "undo" ? "已撤销该批次" : "任务已启动");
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
      f.title.includes(query.trim()) &&
      (!filter ||
        (filter === "failed" && f.error) ||
        (filter === "legacy" && f.legacy) ||
        (filter === "withoutD" && f.layouts?.some((x) => x.missing.includes("D"))) ||
        (filter === "missing" && f.rejected.length) ||
        (filter === "ok" && f.rows)) &&
      (!letter || f.rejected.some((row) => row[2].includes(letter))),
  );
  return (
    <>
      <div className="pf-bar">
        <h3>申请校信息库核对</h3>
        <button className="btn" onClick={() => void check()}>
          <RefreshCw size={15} />
          刷新
        </button>
        <button className="btn" disabled={blocked || !result?.configured} onClick={() => void submit("preview")}>
          只读试扫描
        </button>
        {result?.allowImport && run?.mode === "preview" && run.done && !run.error && (
          <button
            className="btn primary"
            disabled={blocked}
            onClick={() => {
              if (window.confirm("将按已核对的申请校信息库更新教授档案。确认继续？"))
                void submit("import", { batch: run.id });
            }}
          >
            导入完整记录
          </button>
        )}
      </div>
      <p>
        仅从申请校信息库读取资料。教授姓名、教授邮箱、大学、所属研究科四项必填，列的位置不限。其他字段选填，缺失时留空。
      </p>
      <small>
        {result?.hourly ? "每小时自动同步" : "等待完成首次导入或启用定时同步"}
        {result?.priorStarted && "　最近一次成功入库 " + when(result.priorStarted)}
      </small>
      {result?.running && <p role="status">正在核对文件，完成后自动刷新。下方显示上一次结果。</p>}
      {(error || run?.error) && <p role="alert">{error || run?.error}</p>}
      {run && (
        <p>
          {run.mode === "preview" ? "只读试扫描" : run.mode === "sync" ? "自动同步" : "正式导入"}　
          {when(run.started)}
        </p>
      )}
      {total && (
        <>
          <div className="pf-figures">
            {[
              ["可识别文件", total.readable + " / " + total.files],
              ["待核对文件", total.failed],
              ["合格行", total.rows],
              ["未入库行", total.rejected],
              ["去重后档案", total.people ?? "待核对"],
            ].map(([k, v]) => (
              <div key={k}>
                <small>{k}</small>
                <b>{v}</b>
              </div>
            ))}
          </div>
          {!!total.legacy?.files && (
            <p>
              旧表复核共 {total.legacy.files} 份，识别出 {total.legacy.recognized} 份。其中{" "}
              {total.legacy.contributed} 份有合格资料，共 {total.legacy.rows} 行。已识别的文件中有{" "}
              {total.legacy.noUsableMail} 份没有可用的教授邮箱。
            </p>
          )}
          <small>
            表内人数按文件分别去重，各表人数不能相加。问题字母为标准字段代码，见「字段对应」。同一行可能有多项问题。点击字段查看文件和行号。
          </small>
          <div className="pf-bar">
            {[4, 3, 0, 1].map((i) => {
              const label = names[i];
              const col = "ABCDEFGH"[i],
                issues = total.issues;
              const n =
                (issues[col + "Empty"] || 0) + (issues[col + "Placeholder"] || 0) + (issues[col + "Format"] || 0);
              return (
                <button
                  key={col}
                  className={letter === col ? "btn primary" : "btn"}
                  aria-pressed={letter === col}
                  onClick={() => {
                    choose(letter === col ? "" : col);
                    select("");
                    more(40);
                  }}
                >
                  {col} {label} · {n}
                </button>
              );
            })}
          </div>
        </>
      )}
      {run && (
        <>
          <div className="pf-bar">
            <input
              placeholder="搜索文件名"
              aria-label="搜索文件名"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            <select
              value={filter}
              aria-label="核对状态"
              onChange={(e) => {
                select(e.target.value);
                choose("");
                more(40);
              }}
            >
              <option value="">全部文件</option>
              <option value="legacy">原表头不匹配的文件</option>
              <option value="withoutD">未找到教授邮箱列</option>
              <option value="failed">文件或表头待核对</option>
              <option value="missing">含未入库行</option>
              <option value="ok">含合格行</option>
            </select>
            <small>共 {files.length} 份</small>
          </div>
          <div className="pf-scroll">
            <table>
              <thead>
                <tr>
                  {["来源文件", "合格行", "表内去重人数", "未入库行", "结果", "问题明细"].map((k) => (
                    <th key={k}>{k}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {files.slice(0, limit).map((f) => (
                  <tr key={f.id}>
                    <td>
                      {f.id.startsWith("history:") ? <span>{f.title}</span> : (<a
                        href={"https://drive.google.com/open?id=" + encodeURIComponent(f.id)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {f.title} ↗
                      </a>)}
                    </td>
                    <td>{f.error ? "—" : f.rows}</td>
                    <td>{f.error ? "—" : (f.people ?? "—")}</td>
                    <td>{f.error ? "—" : f.rejected.length}</td>
                    <td>
                      {f.error ||
                        (f.layouts?.every((x) => x.missing)
                          ? "必填字段未定位"
                          : f.unchanged
                            ? "版本未变"
                            : "已核对")}
                      {f.legacy && <small>旧表复核</small>}
                      {!!f.layouts?.length && (
                        <details>
                          <summary>字段对应</summary>
                          {f.layouts.map(({ sheet, cols, mailMode, missing }) => (
                            <div key={sheet}>
                              <b>{sheet}</b>
                              {missing && <small>缺少或无法确认　{[...missing].join("、")}</small>}
                              {names.map((name, i) => (
                                <small key={name}>
                                  {"ABCDEFGH"[i]} {name}
                                  {[0, 1, 3, 4].includes(i) ? "" : "（选填）"}　
                                  {cols[i] ? "原表 " + cols[i] + " 列" : "未定位"}
                                </small>
                              ))}
                              <small>I 研究室官网（选填）　{cols[8] ? "原表 " + cols[8] + " 列" : "未定位"}</small>
                              {mailMode && <small>{mailMode}</small>}
                            </div>
                          ))}
                        </details>
                      )}
                    </td>
                    <td>
                      <Missing file={f} letter={letter} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {limit < files.length && (
            <button className="btn" onClick={() => more(limit + 50)}>
              加载更多文件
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
              {when(e.at)}　
              {({ edit: "资料修订", merge: "合并", split: "拆分" } as Record<string, string>)[e.action] ||
                e.action}{" "}
              · {e.actor} · {e.reason}
              <button
                className="btn"
                disabled={!seq || !reason || blocked}
                onClick={() => {
                  if (window.confirm("确认撤销该批次？下次同步将以原表为准。"))
                    void submit("undo", { batch: e.batch });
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
