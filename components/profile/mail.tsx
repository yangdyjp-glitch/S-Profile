"use client";
import { useEffect, useState, useCallback, useRef, type FormEvent } from "react";
import { Mail, ArrowLeft, Paperclip, RefreshCw, ChevronRight, Settings } from "lucide-react";
import { mailProvider } from "../../lib/profile/mail-provider.mjs";
import { profilePath } from "../../lib/profile/portal";
import { serviceIdentity, tokyoDay } from "../../lib/profile/model";
import { request, useSite, studentPath } from "./ui";
import { AddContactPlan } from "./school-plans";
import { DriveEntry, DriveMatches } from "./drive-matches";
import { PendingCount, usePendingCount } from "./professor-queue";
import "./mail.css";

type Person = {
  id: number;
  service: string;
  address: string;
  name: string;
  school: string;
  faculty: string;
  lab: string;
  sent: number;
  firstSent: number;
  lastSent: number;
  info?: { major: string; title: string; labName: string };
  excelRow?: number;
  profileIssue?: string;
  lastReply: number;
  replies: number;
  failures: number;
};
type Letter = {
  id: number;
  student: string;
  service: string;
  dir: string;
  at: number;
  subject: string;
  sender: string;
  recipients: string;
  kind: string;
  reason: string;
  unread: number;
  links: number[];
  people?: Person[];
  partial?: number;
  parent?: number;
};
type Original = Letter & {
  body: string;
  cc: string[];
  to: string[];
  attachments: { name: string; size: number }[];
  identity: Person;
};
type Summary = { allowed: boolean; unread: number; problems: number; issues: string[]; alerts: Letter[] };
type Box = {
  id: number;
  address: string;
  preferred: string;
  since: string;
  enabled: number;
  last: number;
  issue: string;
  failedAt: number;
  busy: boolean;
  sent: number;
  sentFolder: string;
};
type SyncTarget = {
  readonlyAt?: number | null;
  testRows?: number;
  confirmed?: boolean;
  driveOnly?: boolean;
  service: string; file: string; enabled: boolean; checked: number | null;
  status: string; extracted: number; written: number;
};
type List = { targets?: SyncTarget[]; ids: string[]; bindableIds: string[]; manager: boolean; contacts: Person[]; rows: Letter[]; boxes: Box[] };
const kinds: Record<string, string> = {
  sent: "教授发件",
  review: "待确认",
  pending: "待识别",
  other: "普通邮件",
  reply: "教授回信",
  office: "学校事务",
  bounce: "退信",
  auto: "自动回复",
};
const time = (ms: number) =>
  ms
    ? new Date(ms).toLocaleString("zh-CN", {
        month: "2-digit",
        day: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
        timeZone: "Asia/Tokyo",
      })
    : "暂无";
const changed = () => window.dispatchEvent(new Event("mail-updated"));
function useMailUpdates<T>(url: string) {
  const [result, set] = useState<{ url: string; data: T }>();
  const [attempt, reload] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!url) return;
    const card = url.startsWith("mail/card?");
    let controller: AbortController | undefined;
    let retryTimer: number | undefined;
    const refresh = async (retry=false) => {
      window.clearTimeout(retryTimer);
      controller?.abort();
      const run = controller = new AbortController();
      const deadline = card ? window.setTimeout(()=>run.abort(), 5500) : undefined;
      try {
        const data = await request<T>(url,"GET",undefined,undefined,undefined,run.signal);
        if (controller!==run) return;
        set(previous => card && previous?.url===url && JSON.stringify(data)===JSON.stringify(previous.data)
          ? previous : {url,data});
        setError("");
      } catch (e) {
        if (controller!==run) return;
        const status = (e as {status?:number}).status;
        if (card && !retry && (!status || status===502 || status===503 || status===504)) {
          retryTimer = window.setTimeout(()=>void refresh(true),350);
          return;
        }
        set(undefined);
        setError((e as Error).message);
      } finally {
        window.clearTimeout(deadline);
        if (controller===run) controller=undefined;
      }
    };
    const update = ()=>void refresh();
    const poll = ()=>{if (!document.hidden && !controller) update();};
    update();
    const timer = setInterval(poll, 30000);
    window.addEventListener("mail-updated", update);
    document.addEventListener("visibilitychange",poll);
    return () => {
      controller?.abort();
      controller=undefined;
      window.clearTimeout(retryTimer);
      clearInterval(timer);
      window.removeEventListener("mail-updated", update);
      document.removeEventListener("visibilitychange",poll);
    };
  }, [url, attempt]);
  return { summary: result?.url === url ? result.data : undefined, error, retry: () => { setError(""); reload((n) => n + 1); } };
}
const tabs = ["已发教授", "回复教授", "全部邮件", "教授回信", "未读来信", "待确认", "邮箱设置"] as const;
type MailTab = (typeof tabs)[number];
type CardData = {
  allowed: true;
  hasDrive: boolean;
  canBind: boolean;
  boxes: { address: string; enabled: boolean; last: number | null; issue: boolean; busy: boolean }[];
  professors: number;
  repliedProfessors: number;
  replies: number;
  unread: number;
  review: number;
  messages: number;
};

export function useStudentMail(student?: string, service?:string) {
  const pending = usePendingCount(student,service);
  const mail = useMailUpdates<CardData | { allowed: false }>(
    student ? "mail/card?student=" + encodeURIComponent(student) : "",
  );
  return {...mail,pending};
}

export function StudentMailCard({ student, name, service, mail }: { student: string; name: string; service: string; mail: ReturnType<typeof useStudentMail> }) {
  const { open } = useSite();
  const { summary: data, error, retry } = mail;
  const target = {student,service,name};
  if (data && !data.allowed) return <PendingCount target={target} pending={mail.pending} standalone/>;
  const show = (tab: MailTab) =>
    open(name + " · 学生邮件", <Mailbox student={student} initialTab={tab} />, true);
  const boxes = data?.boxes ?? [];
  const last = Math.max(0, ...boxes.map((b) => b.last || 0));
  const issue = boxes.some((b) => b.enabled && b.issue);
  const status = !boxes.length ? (data?.canBind ? "尚未绑定邮箱" : "暂无可见邮箱")
    : issue ? "同步异常"
    : boxes.some((b) => b.busy) ? "正在同步"
    : boxes.every((b) => !b.enabled) ? "已暂停同步"
    : boxes.some((b) => !b.enabled) ? "部分已暂停"
    : boxes.some((b) => !b.last) ? "等待首次同步"
    : "最近同步 " + time(last);
  return (
    <section className="panel service-summary-row student-mail" aria-labelledby="student-mail-heading">
      <h2 id="student-mail-heading">学生邮件</h2>
      {!data ? (
        <>
        <div className="student-mail-account" role="status">
          {error ? <>邮件加载失败 <button className="link" onClick={retry}>重新加载</button></> : "正在读取邮件…"}
        </div>
        <div className="student-mail-counts"><PendingCount target={target} pending={mail.pending}/></div>
        </>
      ) : (
        <>
          <div className="student-mail-account">
            <span title={boxes.map((b) => b.address).join("、")}>
              {boxes.length > 1 ? boxes.length + " 个邮箱" : boxes[0]?.address || "申请邮箱"}
            </span>
            <small className={issue ? "has-issue" : ""}>{status}</small>
          </div>
          <div className="student-mail-counts">
              <PendingCount target={target} pending={mail.pending}/>
            {([
              ["已发教授", data.professors, "位"],
              ["回复教授", data.repliedProfessors, "位"],
              ["教授回信", data.replies, "封"],
              ["未读来信", data.unread, "封"],
              ["待确认", data.review, "封"],
            ] as const).map(([tab, count, unit]) => (
              <button key={tab} onClick={() => show(tab)}
                className={count && (tab === "未读来信" || tab === "待确认") ? "needs-attention" : ""}>
                <span>{tab}<ChevronRight size={13} aria-hidden="true" /></span>
                <strong>{count}<small>{unit}</small></strong>
              </button>
            ))}
          </div>
          <div className="student-mail-tools">
            <button className={"btn" + (boxes.length || !data.canBind ? " primary" : "")} onClick={() => show("全部邮件")}>
              {!data.messages && <Mail size={15} aria-hidden="true" />}全部邮件
              {data.messages > 0 && <span>{data.messages > 999 ? "999+" : data.messages}</span>}
            </button>
            <button className={"btn" + (!boxes.length && data.canBind ? " primary" : "")} onClick={() => show("邮箱设置")}>
              <Settings size={15} aria-hidden="true" />邮箱设置
            </button>
          </div>
        </>
      )}
    </section>
  );
}
export function MailEntry() {
  const { open } = useSite();
  const { summary: s, error } = useMailUpdates<Summary>("mail/summary");
  if (!s?.allowed && !error) return <DriveEntry />;
  return (
    <>
      <DriveEntry />
      <button className="btn mail-entry" onClick={() => open("新邮件提醒", <Alerts />, true)}>
        <Mail size={16} />
        新邮件
        <span aria-live="polite">{error ? "暂不可用" : s?.unread || 0}</span>
        {!!s?.problems && <em>同步异常</em>}
      </button>
    </>
  );
}
function Alerts() {
  const { summary: s, error } = useMailUpdates<Summary>("mail/summary"),
    { w, open } = useSite();
  const name = (id: string) => w.students.find((t) => t.id === id)?.name || "学生档案";
  const show = (student: string, m?: Letter) =>
    open(
      name(student) + " · 学生邮件",
      <Mailbox student={student} initial={m?.id} />,
      true,
    );
  return (
    <div className="dialog-body mail-pane">
      {error || !s ? (
        error || "正在读取提醒…"
      ) : (
        <>
          {s.issues.map((id) => (
            <button key={id} className="mail-warning" onClick={() => show(id)}>
              {name(id)} · 邮件同步不完整，查看状态
            </button>
          ))}
          <strong>
            {s.unread
              ? "未查看 " + s.unread + " 封" + (s.unread > 100 ? " · 显示最近 100 封" : "")
              : "暂无未查看的来信"}
          </strong>
          {s.alerts.map((m) => (
            <button key={m.id} className="mail-line" onClick={() => show(m.student, m)}>
              <b>
                {name(m.student)} · {m.subject || "无主题"}
              </b>
              <small>{time(m.at)}</small>
              <small>
                {m.people?.map((c) => c.school + " " + c.name).join(" ")} {m.sender} · {kinds[m.kind]}
              </small>
            </button>
          ))}
          <small>系统每两分钟查收邮件并检查邮箱已读状态。任何人在原邮箱将来信标为已读后，所有人的对应提醒都会消失。在这里查看不会改变原邮箱的已读状态。负责教务查看后，主管和管理员的提醒也会消失，管理人员先看不影响教务。</small>
        </>
      )}
    </div>
  );
}
function MailCredentials({ bound }: { bound?: string }) {
  const [address, setAddress] = useState(bound ?? "");
  const provider = mailProvider(address);
  return (
    <>
      <label>
        学生专属邮箱
        <input
          required
          name="address"
          type="email"
          placeholder="支持 @163.com 和 @126.com"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          readOnly={!!bound}
        />
      </label>
      <small role="status">
        {provider
          ? `已识别为网易 ${provider.name} 邮箱`
          : "请填写完整的 @163.com 或 @126.com 邮箱地址，系统会自动识别。"}
      </small>
      <label>
        {provider ? `${provider.name} 客户端授权码` : "客户端授权码"}
        <input
          key={provider?.name}
          required
          name="token"
          type="password"
          autoComplete="new-password"
          placeholder="请先在邮箱开启 IMAP，请勿填写登录密码"
        />
      </label>
    </>
  );
}

function Mailbox({ student, initialTab = "已发教授", initial }: { student: string; initialTab?: MailTab; initial?: number }) {
  const { w, go, close, open } = useSite();
  const [data, set] = useState<List>(),
    [message, select] = useState<Original>(),
    [error, warn] = useState("");
  const [tab, switchTab] = useState<MailTab>(initialTab),
    [filter, filterBy] = useState(0),
    [box, edit] = useState<Box | null>(),
    [limit, more] = useState(50);
  const [busy, setBusy] = useState(false),
    first = useRef(initial);
  const reload = useCallback(async () => {
    try {
      const d = await request<List>("mail/list?student=" + encodeURIComponent(student));
      set(d);
      return d;
    } catch (e) {
      set(undefined);
      select(undefined);
      warn((e as Error).message);
    }
  }, [student]);
  const action = useCallback(
    async (op: string, payload: object) => {
      warn("");
      setBusy(true);
      try {
        const v = await request("mail/" + op, "POST", { student, ...payload });
        if (op === "open") select(v);
        if (op === "bind") edit(undefined);
        if (op === "assign") {
          select(undefined);
          filterBy(0);
        }
        await reload();
        changed();
      } catch (e) {
        warn((e as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [student, reload],
  );
  useEffect(() => {
    if (first.current) {
      const id = first.current;
      first.current = undefined;
      switchTab("全部邮件");
      void action("open", { id });
    } else void reload();
    const timer = setInterval(reload, 15000);
    return () => clearInterval(timer);
  }, [action, reload]);
  const label = (id: string) => {
    const sv = w.services.find((v) => v.id === id);
    return sv ? serviceIdentity(sv, w.catalogs, w.services) : "待分配";
  };
  const openLetter = (id: number) => void action("open", { id });
  const bindableIds = data?.bindableIds ?? [];
  const canBind = bindableIds.length > 0;
  const options = bindableIds.map((id) => (
    <option key={id} value={id}>
      {label(id)}
    </option>
  ));
  const contacts = data?.contacts.filter((c) => c.sent) || [];
  const responders = contacts.filter((c) => c.replies > 0);
  const people = tab === "回复教授" ? responders : contacts;
  const rows = data?.rows || [],
    review = rows.filter((m) => ["pending", "review"].includes(m.kind));
  const shown = filter ? rows.filter((m) => m.links.includes(filter))
    : tab === "待确认" ? review
    : tab === "教授回信" ? rows.filter((m) => m.kind === "reply")
    : tab === "未读来信" ? rows.filter((m) => m.unread)
    : rows;
  const incoming = rows.filter((m) => m.kind === "reply").length;
  const title = (idx: number) => contacts.find((c) => c.id === idx);
  return (
    <div className="dialog-body mail-pane" aria-busy={busy}>
      {error && (
        <div className="mail-warning" role="alert">
          {error}
        </div>
      )}
      {!data ? (
        !error && "正在读取学生邮件…"
      ) : message ? (
        <article key={message.id}>
          <div className="mail-tools">
            <button
              className="btn"
              onClick={() => {
                select(undefined);
                warn("");
              }}
            >
              <ArrowLeft size={15} />
              返回列表
            </button>
            <button
              className="btn"
              onClick={() => {
                close();
                go(studentPath(student, message.service || data.ids[0]));
              }}
            >
              学生详情
            </button>
          </div>
          <h3>{message.subject || "无主题"}</h3>
          <small>
            {time(message.at)} · 日本时间 · {kinds[message.kind]} · {message.reason}
          </small>
          <div>发件人　{message.sender}</div>
          <div>收件人　{message.to.join("，")}</div>
          {!!message.cc.length && <div>抄送　{message.cc.join("，")}</div>}
          <div className="mail-text">{message.partial ? message.reason : message.body || "（正文为空）"}</div>
          <div className="mail-tools">
            {!message.partial &&
              [...message.attachments, { name: "下载原信 .eml", size: 0 }].map((a, i) => (
                <a
                  key={i}
                  href={profilePath(
                    "/api/mail/file?" +
                      new URLSearchParams({
                        student,
                        id: String(message.id),
                        part: i === message.attachments.length ? "raw" : String(i),
                      }),
                  )}
                >
                  <Paperclip size={13} />
                  {a.name} {a.size ? Math.ceil(a.size / 1024) + " KB" : ""}
                </a>
              ))}
            {!!message.parent && rows.some((m) => m.id === message.parent) && (
              <button className="btn" onClick={() => openLetter(message.parent!)}>
                查看原发件
              </button>
            )}
          </div>
          {!message.partial && (
            <Assignment
              m={message}
              data={data}
              label={label}
              busy={busy}
              save={(payload) => action("assign", payload)}
            />
          )}
        </article>
      ) : (
        <>
          <div className="mail-tools">
            {tabs.map((t) => (
              <button
                key={t}
                aria-pressed={tab === t && !filter}
                className={"btn " + (tab === t && !filter ? "primary" : "")}
                onClick={() => {
                  switchTab(t);
                  filterBy(0);
                  more(50);
                  edit(undefined);
                  warn("");
                }}
              >
                {t}
                {t === "全部邮件" ? " · " + rows.length : t === "待确认" && review.length ? " · " + review.length : ""}
              </button>
            ))}
            <button
              aria-label="刷新邮件列表"
              className="btn"
              onClick={() => {
                warn("");
                void reload();
                changed();
              }}
            >
              <RefreshCw size={15} />
            </button>
          </div>
          {data.boxes.some((b) => b.issue || !b.enabled || !b.last || !b.sent) && tab !== "邮箱设置" && (
            <button
              className="mail-warning"
              onClick={() => {
                switchTab("邮箱设置");
                filterBy(0);
              }}
            >
              存在未验证的发件记录、同步中或已暂停的邮箱，请查看邮箱设置。
            </button>
          )}
          {tab === "邮箱设置" ? (
            <>
              {data.boxes.map((b) => (
                <section className="mail-block" key={b.id}>
                  <b>
                    {b.address} ·{" "}
                    {!b.enabled
                      ? "已暂停"
                      : b.busy
                        ? "正在同步"
                        : b.issue
                          ? "同步异常"
                          : b.last
                            ? "邮箱同步正常"
                            : "等待首次同步"}
                  </b>
                  <small>
                    {b.preferred ? label(b.preferred) : "按会话和申请服务匹配"} · 从 {b.since} 导入
                  </small>
                  <small>
                    最近成功　{time(b.last)}　已发送文件夹　{b.sentFolder || "未确认"}　已获取 {b.sent} 封发件
                  </small>
                  {b.issue && (
                    <div className="mail-warning">
                      {b.failedAt && time(b.failedAt) + " 起 · "}
                      {b.issue}
                    </div>
                  )}
                  {!b.sent && <small>尚未找到发件副本，请核对原邮箱网页端的已发送文件夹和客户端保存设置。</small>}
                  {data.manager && (
                    <div className="mail-tools">
                      <button
                        className="btn"
                        disabled={busy}
                        onClick={() => action(b.enabled ? "pause" : "resume", { box: b.id })}
                      >
                        {b.enabled ? "暂停同步" : "恢复同步"}
                      </button>
                      <button
                        className="btn"
                        disabled={busy || !b.enabled || b.busy}
                        onClick={() => action("sync", { box: b.id })}
                      >
                        立即同步
                      </button>
                      <button className="btn" onClick={() => edit(b)}>
                        更新授权
                      </button>
                    </div>
                  )}
                </section>
              ))}
              {data.targets && box === undefined && (
                <section className="mail-block">
                  <b>教授信息提取与 Excel 同步</b>
                  {data.targets.map((target) => (
                    <div key={target.service} className="mail-block">
                      <span>{label(target.service)}</span>
                      <strong>{target.status} · 已提取 {target.extracted} 位 · 已写入过 {target.written} 位</strong>
                      {target.enabled && !!target.readonlyAt && (
                        <div role="status" className="mail-warning">
                          Excel 写入受限。{time(target.readonlyAt)}（日本时间）检查时，服务账号只有查看权限。邮箱同步和提醒不受此权限影响，新增记录暂时无法写回原表。
                        </div>
                      )}
                      {!!target.testRows && <small>上次检查发现 {target.testRows} 条测试行。学生邮件保留实际收发记录，邮件准备看板排除测试行。</small>}
                      <small>{target.checked ? "上次检查 " + time(target.checked) : "尚未检查"} · 邮件发送情况{target.confirmed && " · 按文件 ID 关联"}</small>
                      {target.driveOnly && <small>仅关联原表。可提前开启写入，邮箱同步成功且原表通过复核后再提取教授信息并写入。</small>}
                      <div className="mail-tools">
                        <a className="btn" target="_blank" rel="noreferrer"
                          href={"https://docs.google.com/spreadsheets/d/" + target.file + "/edit"}>查看工作簿</a>
                        <button className="btn" disabled={busy} onClick={() => action("professors", {
                          action: target.enabled ? "pause" : "resume", service: target.service,
                        })}>{target.enabled ? "暂停提取与写入" : target.driveOnly ? "启用提取与写入" : "恢复提取与写入"}</button>
                        {target.enabled && data.boxes.some(b => b.enabled) && <button className="btn" disabled={busy}
                          onClick={() => action("professors", { action: "retry", service: target.service })}>重新检查</button>}
                      </div>
                    </div>
                  ))}
                  {data.ids.some((id) => !data.targets?.some((t) => t.service === id)) && (
                    <button className="btn" onClick={() => open("Drive 匹配",
                      <DriveMatches student={student} done={() => { void reload(); changed(); }} />, true)}>
                      匹配申请服务的 Excel
                    </button>
                  )}
                </section>
              )}
              {!data.boxes.length && (box === undefined || !canBind) && (
                <small>{canBind ? "尚未绑定邮箱。" : "暂无可见邮箱，请联系主管核对邮箱绑定。"}</small>
              )}
              {canBind && box === undefined && (
                <button className="btn primary" onClick={() => edit(null)}>
                  绑定邮箱（163 / 126）
                </button>
              )}
              {canBind && box !== undefined && (data.manager || box === null) && (
                <form
                  key={box?.id ?? bindableIds.join(",")}
                  className="mail-block"
                  autoComplete="off"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const f = new FormData(e.currentTarget);
                    void action("bind", { ...Object.fromEntries(f), box: box?.id });
                  }}
                >
                  {!data.manager && <small>只能为自己负责的学生首次绑定。请核对邮箱、申请服务和导入日期。绑定后如需修改，请联系教务主管或管理员。</small>}
                  <MailCredentials bound={box?.address} />
                  <label>
                    {data.manager ? "优先归入" : "申请服务"}
                    <select
                      name="preferred"
                      required={!data.manager}
                      defaultValue={box ? box.preferred || "" : bindableIds.length === 1 ? bindableIds[0] : ""}
                    >
                      <option value="" disabled={!data.manager}>{data.manager ? "自动判断，无法确定时由主管分配" : "请选择本人负责的申请服务"}</option>
                      {options}
                    </select>
                  </label>
                  <label>
                    历史导入起始日
                    <input
                      type="date"
                      name="since"
                      required
                      defaultValue={box?.since || tokyoDay(new Date())}
                      readOnly={!!box}
                      max={tokyoDay(new Date())}
                    />
                  </label>
                  <small>只读同步收件箱和已发送。历史邮件和原邮箱中已读的来信不提醒。在此查看不会改变原邮箱的已读状态。请核对学生和邮箱，授权后即开始同步。若已开启自动写入，OpenAI 将从导入的历史邮件和新邮件中提取教授信息，系统会将教授资料与回信写入对应 Excel。</small>
                  <div className="mail-tools">
                    <button className="btn primary" disabled={busy}>
                      保存并同步
                    </button>
                    <button type="button" className="btn" onClick={() => edit(undefined)}>
                      取消
                    </button>
                  </div>
                </form>
              )}
            </>
          ) : (tab === "已发教授" || tab === "回复教授") && !filter ? (
            <>
              <div className="mail-metrics">
                {[
                  ["联系教授", contacts.length],
                  ["教授发件", rows.filter((m) => m.kind === "sent").length],
                  ["回复教授", responders.length],
                  ["有效回信", incoming],
                ].map(([k, v]) => (
                  <div key={k}>
                    <small>{k}</small>
                    <b>{v}</b>
                  </div>
                ))}
              </div>
              {people.map((c) => (
                <div className="plan-contact" key={c.id}><button
                  className="mail-line"
                  key={c.id}
                  onClick={() => {
                    filterBy(c.id);
                    more(50);
                  }}
                >
                  <b>
                    {c.name || c.address}　{c.school} {c.faculty}
                  </b>
                  <strong>
                    发 {c.sent} · 回 {c.replies}
                    {!!c.failures && " · 退信 " + c.failures}
                  </strong>
                  <small>
                    {c.address} · {label(c.service)}
                  </small>
                  <small>
                    {c.info && <>AI 提取 · {[c.info.major, c.info.title, c.info.labName].filter(Boolean).join(" · ") || "教授身份已核对"}
                      {c.excelRow ? " · Excel 第 " + c.excelRow + " 行" : ""}<br /></>}
                    {c.profileIssue && <>{c.profileIssue}<br /></>}
                    首次 {time(c.firstSent)}　最近发件 {time(c.lastSent)}　最近回信 {time(c.lastReply)}
                  </small>
                </button>
                <AddContactPlan service={c.service} contact={{id:String(c.id),name:c.name||c.address,school:c.school,faculty:c.faculty,major:c.info?.major||""}}/>
                </div>
              ))}
              {tab === "回复教授" && contacts.length > 0 && !responders.length && <small>暂无已回复的教授</small>}
              {!contacts.length && (
                <div className="mail-block">
                  <b>{data.boxes.length ? "尚无已确认的教授联系记录" : "尚未建立邮件统计"}</b>
                  <small>
                    {data.boxes.length
                      ? "同步完成后，可在全部邮件中查看原信或确认收件人。"
                      : canBind
                        ? "请在邮箱设置中绑定学生专属的 163 或 126 邮箱。"
                        : "请联系主管检查该学生的邮箱绑定。"}
                  </small>
                  {!data.boxes.length && canBind && (
                    <button
                      className="btn primary"
                      onClick={() => {
                        switchTab("邮箱设置");
                        edit(null);
                      }}
                    >
                      绑定邮箱（163 / 126）
                    </button>
                  )}
                </div>
              )}
              <small>
                同一申请服务中，教授多次回信只计 1 位，回信按封统计。不同服务分别计数。发件含投递尝试，退信另计。时间均为日本时间。
              </small>
            </>
          ) : (
            <>
              {!!filter && (
                <button className="btn" onClick={() => filterBy(0)}>
                  ← {title(filter)?.name || title(filter)?.address} · 返回教授名单
                </button>
              )}
              {!shown.length && <small>{tab === "未读来信" ? "暂无未读来信" : tab === "待确认" ? "暂无待确认邮件" : tab === "教授回信" ? "暂无教授回信" : "暂无邮件"}</small>}
              {shown.slice(0, limit).map((m) => (
                <button disabled={busy} className="mail-line" key={m.id} onClick={() => openLetter(m.id)}>
                  <b>
                    {!!m.unread && "● "}
                    {m.subject || "无主题"}
                  </b>
                  <small>{time(m.at)}</small>
                  <small>
                    {m.dir === "in" ? "收自 " + m.sender : "发给 " + JSON.parse(m.recipients).join("，")} ·{" "}
                    {kinds[m.kind]} · {m.reason}
                  </small>
                </button>
              ))}
              {shown.length > limit && (
                <button className="btn" onClick={() => more(limit + 50)}>
                  加载更多
                </button>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
function Assignment({
  m,
  data,
  label,
  busy,
  save,
}: {
  m: Original;
  data: List;
  label: (id: string) => string;
  busy: boolean;
  save: (p: object) => void;
}) {
  const [service, choose] = useState(m.service || ""),
    out = m.dir === "out";
  const [kind, setKind] = useState(["pending", "review"].includes(m.kind) ? "" : m.kind);
  const people = data.contacts.filter((c) => c.service === service && c.sent);
  const linked = data.rows.find((r) => r.id === m.id)?.links || [];
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    save({
      id: m.id,
      service,
      kind,
      contact: Number(f.get("person")),
      people: m.to.flatMap((address, i) =>
        f.has("use" + i)
          ? [
              {
                address,
                alias: Number(f.get("alias" + i)),
                name: f.get("name" + i),
                school: f.get("school" + i),
                faculty: f.get("faculty" + i),
                lab: f.get("lab" + i),
              },
            ]
          : [],
      ),
    });
  }
  const types = ["auto", "bounce"].includes(m.kind)
    ? [m.kind]
    : out
      ? ["sent", "office", "other"]
      : ["reply", "office", "other", "auto", "bounce"];
  return (
    <form className="mail-block" onSubmit={submit}>
      <b>核对邮件归属</b>
      <label>
        申请服务
        <select required value={service} onChange={(e) => choose(e.target.value)}>
          <option value="">请选择申请服务</option>
          {data.ids.map((id) => (
            <option key={id} value={id}>
              {label(id)}
            </option>
          ))}
        </select>
      </label>
      <label>
        邮件类型
        <select required value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">请选择类型</option>
          {types.map((k) => (
            <option key={k} value={k}>
              {kinds[k]}
            </option>
          ))}
        </select>
      </label>
      {kind === "reply" && (
        <label>
          回信教授
          <select key={service} required name="person" defaultValue={linked[0] || ""}>
            <option value="">请选择已有教授</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} {p.address}
              </option>
            ))}
          </select>
        </label>
      )}
      {kind === "sent" &&
        m.to.map((a, i) => {
          const known = people.find((p) => p.address === a),
            info = known || m.identity;
          const alias = people.find((p) => linked.includes(p.id) && !m.to.includes(p.address));
          return (
            <div key={service + a} className="mail-person">
              <label>
                <input
                  name={"use" + i}
                  type="checkbox"
                  defaultChecked={m.to.length === 1 || (!!known && linked.includes(known.id))}
                />{" "}
                {a}
              </label>
              <select aria-label="归并教授" name={"alias" + i} defaultValue={alias?.id || ""}>
                <option value="">按该地址建档或修订</option>
                {people
                  .filter((p) => p.address !== a)
                  .map((p) => (
                    <option value={p.id} key={p.id}>
                      归并至 {p.name} {p.address}
                    </option>
                  ))}
              </select>
              <input placeholder="教授姓名" aria-label="教授姓名" name={"name" + i} defaultValue={info.name} />
              <input placeholder="学校" aria-label="学校" name={"school" + i} defaultValue={info.school} />
              <input placeholder="研究科" aria-label="研究科" name={"faculty" + i} defaultValue={info.faculty} />
              <input placeholder="研究室网址" aria-label="研究室网址" name={"lab" + i} defaultValue={info.lab} />
            </div>
          );
        })}
      <small>修改只影响联系记录和统计，保留原信。</small>
      <button className="btn primary" disabled={busy}>
        确认归属
      </button>
    </form>
  );
}
