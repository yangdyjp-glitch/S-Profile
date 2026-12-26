"use client";
import { useState } from "react";
import { request } from "./ui";

export type ArchiveStatus = {
  available: boolean;
  scope: string;
  active: boolean;
  busy: boolean;
  checked?: number;
  pending: number;
  total: number;
  issue?: string;
  rows: { name: string; service: string; issue: string }[];
  recent: { name: string; number: number; parent: string }[];
};

export function ArchiveSetup({ initial, writeDefault }: { initial: ArchiveStatus; writeDefault: boolean }) {
  const [state, setState] = useState(initial);
  const [working, setWorking] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [source, setSource] = useState("");
  const disabled = working || state.busy;
  async function act(action: string, service?: string) {
    setWorking(true);
    setNote("");
    setError("");
    try {
      if (action === "refresh") {
        setState(await request<ArchiveStatus>("mail/archive"));
        return;
      }
      const result = await request<{ script?: string; max?: number }>("mail/archive", "POST", {
        action,
        scope: state.scope,
        confirm,
        service,
      });
      if (action === "script") setSource(result.script || "");
      else if (action === "check")
        setNote("空白档案及权限检查通过，当前最大编号为 " + result.max + "。检查未写入文件。");
      else {
        setConfirm(false);
        setState(await request<ArchiveStatus>("mail/archive"));
        if (action === "on" && result.max != null)
          setNote("空白工作簿写入及回读通过，现有最大编号为 " + result.max + "。新生自动建档已开启。");
        if (action === "retry") setNote("已安排重试，稍后刷新查看结果。");
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setWorking(false);
    }
  }
  return (
    <section className="mail-block">
      <div className="mail-tools">
        <strong>新生自动建档 · {state.active ? "已开启" : "未开启"}</strong>
        <button type="button" className="btn" onClick={() => act("refresh")} disabled={working}>
          刷新建档状态
        </button>
        <button type="button" className="btn" onClick={() => act("check")} disabled={disabled}>
          检查建档准备
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => setConfirm(true)}
          disabled={working || (!state.active && !writeDefault)}
        >
          {state.active ? "暂停新生建档" : "开启新生建档"}
        </button>
      </div>
      <small>
        新建在办申请后，系统会分配编号、建立学生和批次目录、填写工作进程表并关联原表。仅建学生档案或新增授课服务不会触发。已有档案不补建。
      </small>
      <small>
        已建档 {state.total} 份 · 待处理 {state.pending} 份{" "}
        {state.busy
          ? "· 正在检查"
          : state.checked
            ? "· 上次检查 " + new Date(state.checked).toLocaleString("zh-CN", { hour12: false })
            : ""}
      </small>
      {!writeDefault && <div className="mail-warning">新生建档需先开启默认自动写入。</div>}
      {confirm && (
        <div className="mail-tools">
          <small>
            {state.active
              ? "暂停后不处理新申请，保留已经创建的文件。恢复时继续未完成的任务，暂停期间新建的服务不补建。"
              : "首次开启会在专用准备目录写入并回读空白模板，检查通过后只处理新建的在办申请。已有同名目录或多份服务时转人工核对。"}
          </small>
          <button className="btn primary" disabled={working} onClick={() => act(state.active ? "off" : "on")}>
            {state.active ? "确认暂停建档" : "确认开启新生建档"}
          </button>
          <button className="btn" onClick={() => setConfirm(false)}>
            取消
          </button>
        </div>
      )}
      <details>
        <summary>所有者账号首次设置</summary>
        <small>
          请用“学生档案”的所有者账号建立私有 Google Apps Script，粘贴下方代码并运行一次 install。脚本每 5
          分钟检查一次，只在缺少空白档案时补充一份。不要发布为网络应用。设置后点击“检查建档准备”。
        </small>
        <div className="mail-tools">
          <a className="btn" href="https://script.google.com/home" target="_blank" rel="noreferrer">
            打开 Apps Script
          </a>
          <button className="btn" disabled={working} onClick={() => act("script")}>
            查看建档脚本
          </button>
          {source && (
            <button
              className="btn"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(source);
                  setNote("脚本已复制。");
                } catch {
                  setError("请在代码框中全选复制。");
                }
              }}
            >
              复制建档脚本
            </button>
          )}
        </div>
        {source && (
          <textarea readOnly aria-label="建档脚本" rows={9} style={{ width: "100%" }} value={source} />
        )}
      </details>
      {note && <small role="status">{note}</small>}
      {(error || state.issue) && (
        <div className="mail-warning" role="alert">
          {error || state.issue}
        </div>
      )}
      {state.rows.map((item) => (
        <div className="mail-tools" key={item.service}>
          <strong>{item.name}</strong>
          <small>{item.issue}</small>
          <button
            className="btn"
            disabled={!state.active || disabled}
            onClick={() => act("retry", item.service)}
          >
            重试建档
          </button>
        </div>
      ))}
      {!!state.recent.length && (
        <div className="mail-tools">
          最近已建档
          {state.recent.map((item) => (
            <a
              className="link"
              key={item.parent}
              target="_blank"
              rel="noreferrer"
              href={"https://drive.google.com/drive/folders/" + item.parent}
            >
              {item.number} {item.name} ↗
            </a>
          ))}
        </div>
      )}
    </section>
  );
}
