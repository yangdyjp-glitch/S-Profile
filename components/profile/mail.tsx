"use client";
import { useEffect, useState, useCallback, useRef, type FormEvent } from "react";
import { Mail, ArrowLeft, Paperclip, RefreshCw } from "lucide-react";
import { profilePath } from "../../lib/profile/portal";
import { serviceIdentity, tokyoDay } from "../../lib/profile/model";
import { request, useSite, studentPath } from "./ui";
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
type List = { ids: string[]; manager: boolean; contacts: Person[]; rows: Letter[]; boxes: Box[] };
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
function useSummary(student = "") {
  const [summary, set] = useState<Summary>();
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true,
      version = 0;
    const refresh = async () => {
      const stamp = ++version;
      try {
        const res = await request<Summary>("mail/summary?student=" + encodeURIComponent(student));
        if (alive && stamp === version) {
          set(res);
          setError("");
        }
      } catch (e) {
        if (alive && stamp === version) {
          set(undefined);
          setError((e as Error).message);
        }
      }
    };
    void refresh();
    const timer = setInterval(refresh, 30000);
    window.addEventListener("mail-updated", refresh);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("mail-updated", refresh);
    };
  }, [student]);
  return { summary, error };
}
export function MailEntry({ student = "", service = "" }: { student?: string; service?: string }) {
  const { open, w } = useSite(),
    { summary: s, error } = useSummary(student);
  if (!s?.allowed && !error) return null;
  const name = w.students.find((a) => a.id === student)?.name;
  return (
    <button
      className="btn mail-entry"
      onClick={() =>
        open(
          student ? name + " · 申请邮件" : "新邮件提醒",
          student ? <Mailbox student={student} service={service} /> : <Alerts />,
          true,
        )
      }
    >
      <Mail size={16} />
      {student ? "申请邮件" : "新邮件"}
      <span aria-live="polite">{error ? "暂不可用" : s?.unread || 0}</span>
      {!!s?.problems && <em>同步异常</em>}
    </button>
  );
}
function Alerts() {
  const { summary: s, error } = useSummary(),
    { w, open } = useSite();
  const name = (id: string) => w.students.find((t) => t.id === id)?.name || "学生档案";
  const show = (student: string, m?: Letter) =>
    open(
      name(student) + " · 申请邮件",
      <Mailbox student={student} service={m?.service || ""} initial={m?.id} />,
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
          <small>每两分钟检查一次已绑定邮箱。打开原信仅更新系统内的查看状态。</small>
        </>
      )}
    </div>
  );
}
function Mailbox({ student, service, initial }: { student: string; service: string; initial?: number }) {
  const { w, go, close } = useSite();
  const [data, set] = useState<List>(),
    [message, select] = useState<Original>(),
    [error, warn] = useState("");
  const [tab, switchTab] = useState("教授联系"),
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
  const options = data?.ids.map((id) => (
    <option key={id} value={id}>
      {label(id)}
    </option>
  ));
  const contacts = data?.contacts.filter((c) => c.sent) || [];
  const rows = data?.rows || [],
    review = rows.filter((m) => ["pending", "review"].includes(m.kind));
  const shown = filter ? rows.filter((m) => m.links.includes(filter)) : tab === "待确认" ? review : rows;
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
        !error && "正在读取申请邮件…"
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
            {["教授联系", "全部邮件", "待确认", "邮箱设置"].map((t) => (
              <button
                key={t}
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
                {t === "待确认" && review.length ? " · " + review.length : ""}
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
                            ? "同步正常"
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
                  {!b.sent && <small>尚未找到发件副本，请核对 163 网页端的已发送文件夹和客户端保存设置。</small>}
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
              {!data.boxes.length && box === undefined && <small>暂无可管理的邮箱。</small>}
              {data.manager && box === undefined && (
                <button className="btn primary" onClick={() => edit(null)}>
                  绑定 163 邮箱
                </button>
              )}
              {data.manager && box !== undefined && (
                <form
                  key={box?.id || 0}
                  className="mail-block"
                  autoComplete="off"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const f = new FormData(e.currentTarget);
                    void action("bind", { ...Object.fromEntries(f), box: box?.id });
                  }}
                >
                  <label>
                    学生专属邮箱
                    <input
                      required
                      name="address"
                      type="email"
                      placeholder="学生申请邮箱 @163.com"
                      defaultValue={box?.address}
                      readOnly={!!box}
                    />
                  </label>
                  <label>
                    163 客户端授权码
                    <input
                      required
                      name="token"
                      type="password"
                      autoComplete="new-password"
                      placeholder="请先在 163 邮箱开启 IMAP，请勿填写登录密码"
                    />
                  </label>
                  <label>
                    优先归入
                    <select
                      name="preferred"
                      defaultValue={box ? box.preferred || "" : data.ids.length === 1 ? data.ids[0] : ""}
                    >
                      <option value="">自动判断，无法确定时由主管分配</option>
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
                  <small>只读同步收件箱和已发送。历史邮件不提醒。请核对学生和邮箱，授权后即开始同步。</small>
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
          ) : tab === "教授联系" && !filter ? (
            <>
              <div className="mail-metrics">
                {[
                  ["联系教授", contacts.length],
                  ["教授发件", rows.filter((m) => m.kind === "sent").length],
                  ["回复教授", contacts.filter((c) => c.replies).length],
                  ["有效回信", incoming],
                ].map(([k, v]) => (
                  <div key={k}>
                    <small>{k}</small>
                    <b>{v}</b>
                  </div>
                ))}
              </div>
              {contacts.map((c) => (
                <button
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
                    首次 {time(c.firstSent)}　最近发件 {time(c.lastSent)}　最近回信 {time(c.lastReply)}
                  </small>
                </button>
              ))}
              {!contacts.length && (
                <div className="mail-block">
                  <b>{data.boxes.length ? "尚无已确认的教授联系记录" : "尚未建立邮件统计"}</b>
                  <small>
                    {data.boxes.length
                      ? "同步完成后，可在全部邮件中查看原信或确认收件人。"
                      : data.manager
                        ? "请在邮箱设置中绑定学生专属的 163 申请邮箱。"
                        : "请联系主管检查该学生的邮箱绑定。"}
                  </small>
                  {!data.boxes.length && data.manager && (
                    <button
                      className="btn primary"
                      onClick={() => {
                        switchTab("邮箱设置");
                        edit(null);
                      }}
                    >
                      绑定 163 邮箱
                    </button>
                  )}
                </div>
              )}
              <small>
                统计当前可见的申请服务，按服务区分同一教授。发件含投递尝试，退信另计。时间均为日本时间。
              </small>
            </>
          ) : (
            <>
              {!!filter && (
                <button className="btn" onClick={() => filterBy(0)}>
                  ← {title(filter)?.name || title(filter)?.address} · 返回教授名单
                </button>
              )}
              {!shown.length && <small>暂无邮件</small>}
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
