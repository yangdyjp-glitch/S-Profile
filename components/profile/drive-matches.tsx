"use client";
import { useCallback, useEffect, useState } from "react";
import { FolderSearch, RefreshCw } from "lucide-react";
import { request, useSite } from "./ui";
import { MailReadiness } from "./mail-readiness";
import { ArchiveSetup, type ArchiveStatus } from "./archive-setup";

const statuses = { review: "待核对", matched: "可确认", missing: "未找到", bound: "已绑定" };
const phases: Record<string, string> = { progress: "进行中", paused: "暂停中", applying: "出愿中" };
type State = keyof typeof statuses;
type Candidate = {
  readonly?: boolean;
  file: string;
  title: string;
  path: string[];
  issues: string[];
  inspected?: boolean;
  blocked: boolean;
};
type Match = {
  student: string;
  service: string;
  name: string;
  phase: string;
  targets: string[];
  mail: boolean;
  bound?: string;
  link?: "auto" | "manual";
  notes?: string[];
  access?: string;
  enabled?: boolean;
  issue?: string;
  state: State;
  candidates: Candidate[];
};
type Preview = Candidate &
  Pick<Match, "student" | "service" | "name" | "targets" | "mail"> & { ticket: string };
type Automatic = {
  scope: string;
  active: boolean;
  writeDefault: boolean;
  count?: number;
  batch?: string;
  available: boolean;
  running: boolean;
  progress?: { done: number; total: number };
  report?: { at: number; checked: number; passed: number; added: number; changed: number; error?: string };
};
type Directory = { auto?: Automatic; archive?: ArchiveStatus; email: string; issue: string; rows: Match[] };
const url = (id: string) => "https://docs.google.com/spreadsheets/d/" + id + "/edit";

export function DriveEntry() {
  const { open, user } = useSite();
  if (user.role !== "admin") return null;
  return (
    <button className="btn" onClick={() => open("Drive 匹配", <DriveMatches />, true)}>
      <FolderSearch size={16} />
      Drive 匹配
    </button>
  );
}

export function DriveMatches({ student, done }: { student?: string; done?: () => void }) {
  const { w, notice } = useSite();
  const [data, set] = useState<Directory>();
  const [state, filter] = useState<State | "">("");
  const [query, find] = useState("");
  const [error, warn] = useState("");
  const [busy, wait] = useState(false);
  const [only, keepOnly] = useState(true);
  const [confirmPolicy, setConfirmPolicy] = useState(false);
  const [release, selectRelease] = useState("");
  const [confirmed, agree] = useState(false);
  const [identity, typeName] = useState("");
  const [preview, show] = useState<Preview>();
  const [board, showBoard] = useState(false);
  const [working, select] = useState("");
  const load = useCallback(async () => {
    wait(true);
    warn("");
    show(undefined);
    setConfirmPolicy(false);
    select("");
    try {
      set(await request<Directory>("mail/drive"));
    } catch (e) {
      warn((e as Error).message);
      set(undefined);
    } finally {
      wait(false);
    }
  }, []);
  useEffect(() => {
    let live = true;
    queueMicrotask(() => { if (live) void load(); });
    return () => { live = false; };
  }, [load]);
  const auto = data?.auto;
  const report = auto?.report;
  useEffect(() => {
    if (!auto?.running) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        const next = await request<Automatic>("mail/drive?action=status");
        if (!live) return;
        if (!next.running) {
          await load();
          done?.();
          return;
        }
        set((d) => (d ? { ...d, auto: next } : d));
        timer = setTimeout(poll, 2500);
      } catch (e) {
        if (live) warn((e as Error).message);
      }
    }
    timer = setTimeout(poll, 2000);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [auto?.running, load, done]);
  async function control(action: string, row?: Match) {
    wait(true);
    warn("");
    select("");
    selectRelease("");
    try {
      const next = await request<Automatic>("mail/drive", "POST", {
        action,
        driveOnly: !auto?.writeDefault,
        confirm: confirmPolicy,
        batch: auto?.batch,
        scope: auto?.scope,
        student: row?.student,
        service: row?.service,
        file: row?.bound,
      });
      if (next.running) set((d) => (d ? { ...d, auto: next } : d));
      else {
        await load();
        done?.();
      }
    } catch (e) {
      warn((e as Error).message);
    } finally {
      wait(false);
    }
  }
  const rows = (data?.rows || []).filter((r) => !student || r.student === student);
  const visible = rows.filter(
    (r) =>
      (!state || r.state === state) &&
      [r.name, ...r.targets, ...r.candidates.flatMap((c) => [c.title, ...c.path])]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  async function check(row: Match, link: string) {
    select(row.service);
    warn("");
    wait(true);
    agree(false);
    keepOnly(!auto?.writeDefault);
    typeName("");
    try {
      show(
        await request<Preview>("mail/drive", "POST", {
          action: "preview",
          student: row.student,
          service: row.service,
          url: link,
        }),
      );
    } catch (e) {
      warn((e as Error).message);
    } finally {
      wait(false);
    }
  }
  async function save(p: Preview) {
    wait(true);
    warn("");
    try {
      await request("mail/drive", "POST", {
        student: p.student,
        service: p.service,
        action: "confirm",
        ticket: p.ticket,
        identity,
        confirm: confirmed,
        driveOnly: only,
      });
      notice("工作簿已按文件 ID 绑定");
      done?.();
      await load();
    } catch (e) {
      warn((e as Error).message);
      show(undefined);
      select("");
      wait(false);
    }
  }
  const serviceText = (s: string) => {
    const a = w.services.find((x) => x.id === s);
    return (
      a?.projects
        .map((id) => w.catalogs.find((x) => x.id === id)?.name)
        .filter(Boolean)
        .join("、") || "申请服务"
    );
  };
  const bookLink = (id: string, label: string) => (
    <a href={url(id)} target="_blank" rel="noreferrer" className="link">
      {label} ↗
    </a>
  );
  const alert = error ? (
    <div className="mail-warning" role="alert">
      {error}
    </div>
  ) : null;
  if (!student && board) return <MailReadiness back={() => showBoard(false)} />;
  if (preview)
    return (
      <div className="dialog-body mail-pane">
        <button
          className="btn drive-back"
          disabled={busy}
          onClick={() => {
            show(undefined);
            select("");
          }}
        >
          返回匹配列表
        </button>
        <section className="mail-block">
          <h3>
            {preview.name} · {preview.targets.join(" / ") || "目标待补"}
          </h3>
          <span>
            {serviceText(preview.service)} · {preview.service.slice(-8)}
          </span>
          {bookLink(preview.file, preview.title)}
          <small>
            {preview.path.slice().reverse().join(" / ") || "服务账号无法查看父目录"}
            <br />
            已验证“邮件发送情况”表头。{preview.readonly ? "当前仅可查看，支持关联。" : "服务账号可编辑。"}
            此步骤未写入数据。
          </small>
          {preview.issues.length > 0 && (
            <>
              <div className="mail-warning">{preview.issues.join(" · ")}</div>
              <label>
                请核对原表、申请批次与共享范围，再输入完整姓名「{preview.name}」
                <input autoComplete="off" value={identity} onChange={(e) => typeName(e.target.value)} />
              </label>
            </>
          )}
          <small>
            按文件 ID 关联，更名或移动后仍指向原表。可在学生邮箱设置中单独暂停或恢复自动写入。
          </small>
          <label className="drive-consent">
            <input type="checkbox" checked={!only} onChange={(e) => keepOnly(!e.target.checked)} />
            开启自动写入。邮箱同步成功且原表可编辑后，由 OpenAI 提取教授信息，将教授资料与回信写入此表。
          </label>
          <label className="drive-consent">
            <input type="checkbox" checked={confirmed} onChange={(e) => agree(e.target.checked)} />
            我已核对学生、申请服务及工作簿的归属
          </label>
          {alert}
          <button
            className="btn primary"
            disabled={busy || !confirmed || (!!preview.issues.length && identity !== preview.name)}
            onClick={() => save(preview)}
          >
            {busy ? "正在复核…" : only ? "确认仅绑定工作簿" : "确认绑定并启用"}
          </button>
        </section>
      </div>
    );
  return (
    <div className="dialog-body mail-pane" aria-busy={busy}>
      <div className="mail-tools">
        <strong>
          {student ? "当前学生的在办申请" : "在办申请服务"} {data ? rows.length : ""}
        </strong>
        {!student && <button className="btn primary" onClick={() => showBoard(true)}>邮件准备看板</button>}
        <button className="btn" disabled={busy} onClick={load}>
          <RefreshCw size={14} />
          重新匹配
        </button>
      </div>
      <small>
        仅检查进行中、暂停中和出愿中的申请。“未找到”仅代表后台没有可见的匹配文件。检查原表不会写入数据，仅绑定工作簿不会开启邮件同步。
        {data?.email && (
          <>
            服务账号为 <strong>{data.email}</strong>，查看权限可关联原表，启用写入时才需要编辑权限。
          </>
        )}
      </small>
      {!student && auto?.available && (
        <section className="mail-block">
          <div className="mail-tools">
            <strong>自动绑定工作簿 · {auto.active ? "已开启" : "未开启"}</strong>
            {auto.active ? (
              <>
                <button className="btn" disabled={busy || auto.running} onClick={() => control("auto-run")}>
                  立即检查并绑定
                </button>
                <button className="btn" disabled={busy} onClick={() => control("auto-off")}>
                  停止自动绑定
                </button>
              </>
            ) : (
              <button
                className="btn primary"
                disabled={busy || auto.running}
                onClick={() => control("auto-on")}
              >
                {auto.writeDefault ? "开启自动绑定" : "开启自动绑定（仅关联）"}
              </button>
            )}
          </div>
          <small>
            每小时核对全名、两级目录、申请记录和表头。已登记延期且旧批次符合条件的唯一工作簿可关联。多个候选、归属或批次冲突需人工确认。绑定工作簿不会自动授权邮箱。
          </small>
          <div className="mail-tools">
            <strong>新绑定的工作簿 · 默认自动写入{auto.writeDefault ? "已开启" : "未开启"}</strong>
            {!confirmPolicy && (
              <button className="btn" disabled={busy || auto.running} onClick={() => setConfirmPolicy(true)}>
                {auto.writeDefault ? "关闭默认写入" : "开启默认写入"}
              </button>
            )}
          </div>
          <small>
            未绑定邮箱时只保存开关。邮箱同步成功且原表可编辑后，OpenAI 会从导入的历史邮件和新邮件中提取教授信息，系统将教授资料与回信写入对应 Excel。可在学生邮箱设置中单独暂停。
          </small>
          {confirmPolicy && (
            <div className="mail-tools">
              <small>
                {auto.writeDefault ? "仅关闭后续新绑定工作簿的默认写入，已有开关不变。"
                  : `新绑定的工作簿将默认开启写入，同时开启当前 ${auto.count || 0} 份已关联且未绑定邮箱的在办申请。单独暂停的设置不变。`}
              </small>
              <button className="btn primary" disabled={busy || auto.running}
                onClick={() => control(auto.writeDefault ? "write-off" : "write-on")}>
                {auto.writeDefault ? "确认关闭默认写入" : "确认开启默认写入"}
              </button>
              <button className="btn" disabled={busy} onClick={() => setConfirmPolicy(false)}>取消</button>
            </div>
          )}
          {auto.running ? (
            <div role="status">
              正在核对工作簿{auto.progress ? " " + auto.progress.done + " / " + auto.progress.total : "…"}
              ，可关闭窗口。
            </div>
          ) : (
            report &&
            (report.error ? (
              <div role="alert" className="mail-warning">
                {report.error}
              </div>
            ) : (
              <small>
                上次检查 {new Date(report.at).toLocaleString("zh-CN", { hour12: false })} · 核对{" "}
                {report.checked} 份 · 表头通过 {report.passed} 份 · 新增绑定 {report.added} 份
                {report.changed > 0 && " · 信息变化暂缓 " + report.changed + " 份"}
              </small>
            ))
          )}
        </section>
      )}
      {!student && data?.archive?.available && !busy && (
        <ArchiveSetup initial={data.archive} writeDefault={!!auto?.writeDefault} />
      )}
      {data?.issue && (
        <div role="alert" className="mail-warning">
          {data.issue}
        </div>
      )}
      {!working && alert}
      {busy && !working && <div role="status">正在读取 Drive 文件目录…</div>}
      {data && (
        <>
          <div className="mail-tools drive-filters">
            {(["", ...Object.keys(statuses)] as (State | "")[]).map((k) => (
              <button
                key={k}
                className={"btn" + (state === k ? " primary" : "")}
                aria-pressed={k === state}
                onClick={() => filter(k)}
              >
                {k ? statuses[k] : "全部"} {rows.filter((r) => !k || r.state === k).length}
              </button>
            ))}
            {!student && (
              <input
                type="search"
                placeholder="搜索姓名、年月或文件"
                aria-label="搜索姓名、年月或文件"
                value={query}
                onChange={(e) => find(e.target.value)}
              />
            )}
          </div>
          {!visible.length && <small>没有符合条件的申请服务。</small>}
          {visible.map((r) => (
            <section key={r.service} className="mail-block drive-row">
              <div className="mail-tools">
                <strong>{r.name}</strong>
                <span>{r.targets.join(" / ") || "目标待补"}</span>
                <b className={"drive-state " + r.state}>{statuses[r.state]}</b>
              </div>
              <small>
                {phases[r.phase]} · {serviceText(r.service)} · {r.service.slice(-8)}
                {!r.mail && " · 邮箱未启用"}
              </small>
              {r.bound ? (
                <div>
                  {bookLink(r.bound, "查看绑定原表")}　{r.access}
                  {r.link && (r.link === "auto" ? " · 自动绑定" : " · 手工绑定")}
                  {r.enabled ? (r.mail ? " · 自动写入已开启" : " · 已开启写入，等待邮箱") : " · 写入未启用"}
                  {!!r.notes?.length && <small>{r.notes.join(" · ")}</small>}
                  {r.link && !r.enabled && (
                    <div className="mail-tools">
                      {release === r.service ? (
                        <>
                          <small>撤销后只允许手动关联，不改动原表。</small>
                          <button className="btn" disabled={busy} onClick={() => control("release", r)}>
                            确认撤销关联
                          </button>
                          <button className="btn" onClick={() => selectRelease("")}>
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          className="btn"
                          disabled={busy || auto?.running}
                          onClick={() => selectRelease(r.service)}
                        >
                          撤销关联
                        </button>
                      )}
                    </div>
                  )}
                  {r.issue && " · " + r.issue}
                </div>
              ) : (
                <>
                  {r.state === "missing" && (
                    <small>服务账号未匹配到可见文件。请检查单表共享权限、名称或目录。</small>
                  )}
                  {r.candidates.map((c) => (
                    <div key={c.file} className="drive-option">
                      <div>
                        {bookLink(c.file, c.title)}
                        <small>{c.path.slice().reverse().join(" / ")}</small>
                        <small>
                          {c.readonly ? "只读" : "可编辑"}
                          {c.inspected && " · 原表结构已通过"}
                        </small>
                        {c.issues.length > 0 && <small className="drive-note">{c.issues.join(" · ")}</small>}
                      </div>
                      <button
                        className="btn"
                        disabled={busy || c.blocked}
                        onClick={() => check(r, url(c.file))}
                      >
                        检查原表
                      </button>
                    </div>
                  ))}
                  <details>
                    <summary>用原表链接核对</summary>
                    <form
                      className="mail-tools"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void check(r, String(new FormData(e.currentTarget).get("url") || "").trim());
                      }}
                    >
                      <input
                        name="url"
                        type="url"
                        aria-label={r.name + " 的工作簿链接"}
                        required
                        placeholder="粘贴 Google 表格或 Drive 文件链接"
                      />
                      <button disabled={busy} className="btn">
                        检查原表
                      </button>
                    </form>
                  </details>
                  {working === r.service &&
                    (busy ? <small role="status">正在核对工作簿权限、版本及表头…</small> : alert)}
                </>
              )}
            </section>
          ))}
        </>
      )}
    </div>
  );
}
