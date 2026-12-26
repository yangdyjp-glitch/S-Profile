"use client";
import { useCallback, useEffect, useState } from "react";
import { FolderSearch, RefreshCw } from "lucide-react";
import { request, useSite } from "./ui";

const statuses = { review: "待核对", matched: "可确认", missing: "未找到", bound: "已绑定" };
const phases: Record<string, string> = { progress: "进行中", paused: "暂停中", applying: "出愿中" };
type State = keyof typeof statuses;
type Candidate = { file: string; title: string; path: string[]; issues: string[]; blocked: boolean };
type Match = {
  student: string;
  service: string;
  name: string;
  phase: string;
  targets: string[];
  mail: boolean;
  bound?: string;
  access?: string;
  enabled?: boolean;
  issue?: string;
  state: State;
  candidates: Candidate[];
};
type Preview = Candidate &
  Pick<Match, "student" | "service" | "name" | "targets" | "mail"> & { ticket: string };
type Directory = { email: string; issue: string; rows: Match[] };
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
  const [confirmed, agree] = useState(false);
  const [identity, typeName] = useState("");
  const [preview, show] = useState<Preview>();
  const [working, select] = useState("");
  const load = useCallback(async () => {
    wait(true);
    warn("");
    show(undefined);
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
    void load();
  }, [load]);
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
            已验证编辑权限和“邮件发送情况”表头。此步骤未写入数据。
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
            确认后将按文件 ID 关联。更名或移动后仍写入这份文件。OpenAI
            将提取该服务历史及新增邮件中的教授信息，教授资料与回信将写入共享表。
            {!preview.mail && "该学生还没有启用的邮箱，启用后开始处理。"}
          </small>
          <label className="drive-consent">
            <input type="checkbox" checked={confirmed} onChange={(e) => agree(e.target.checked)} />
            我已核对学生、申请服务及工作簿，确认启用同步
          </label>
          {alert}
          <button
            className="btn primary"
            disabled={busy || !confirmed || (!!preview.issues.length && identity !== preview.name)}
            onClick={() => save(preview)}
          >
            {busy ? "正在复核…" : "确认绑定并启用"}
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
        <button className="btn" disabled={busy} onClick={load}>
          <RefreshCw size={14} />
          重新匹配
        </button>
      </div>
      <small>
        仅检查进行中、暂停中和出愿中的申请。“未找到”仅代表后台没有可见的匹配文件。检查原表不会写入数据，确认绑定后才会启用同步。
        {data?.email && (
          <>
            请仅向 <strong>{data.email}</strong> 授予对应 Excel 的编辑权限。
          </>
        )}
      </small>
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
                  {!r.enabled && " · 已暂停"}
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
