"use client";
import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight, BookOpenCheck, CloudDownload, Search } from "lucide-react";
import { PageHead } from "./workbench";
import { useSite } from "./ui";
import { type Professor, getDirectory, postDirectory } from "./professor-recommend";
import { Report } from "./professor-report";

type List = { people: Professor[]; seq: number; manager: boolean; ai: boolean };
type Source = {
  id: string;
  file: string;
  sheet: string;
  row: number;
  version: string;
  historical?: boolean;
  reviewKind?: string;
  schoolAnchor?: [number, number, string];
  appointmentReview?: boolean;
  student: string;
  service: string;
  school: string;
  name: string;
  email: string;
  lab: string;
  contacted: boolean;
  replied: boolean;
  removed: boolean;
  issue: string;
  promise: boolean | null;
  mail: { kind: string; at: number }[];
};
type Detail = { profile: Professor; sources?: Source[]; locked?: string[]; seq: number };
const status = ["可联系", "待核实", "暂停联系", "停止联系"];
const date = (n: number | null) =>
  n ? new Date(n).toLocaleDateString("zh-CN", { timeZone: "Asia/Tokyo" }) : "—";
const rate = (p: Professor) =>
  p.rate === null ? "暂无数据" : +(100 * p.rate).toFixed(1) + "%（" + p.replies + "/" + p.contacts + "）";
const labels = {
  name: "教授姓名",
  title: "职称",
  school: "学校",
  faculty: "研究科或学部",
  major: "专攻",
  email: "教授邮箱",
  labName: "研究室名称",
  lab: "研究室官网",
  field: "研究领域",
  keywords: "研究关键词",
  intro: "研究内容简介",
  reference: "公开资料来源",
  status: "当前状态",
  batch: "暂停批次",
  until: "复核日期",
  note: "教授备注",
};
type Key = keyof typeof labels;
const keys = Object.keys(labels) as Key[];
const fold = (s: string) => s.normalize("NFKC").replace(/\s/g, "").toLowerCase();
function Badge({ text }: { text: string }) {
  return (
    <span className="pf-badge" data-state={text}>
      {text}
    </span>
  );
}

function Profile({ p, list, reload }: { p: Professor; list: List; reload: () => void }) {
  const { w, notice, close } = useSite();
  const [info, setInfo] = useState<Detail>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [edits, edit] = useState<Partial<Record<Key, string>>>({}),
    [reason, basis] = useState(""),
    [from, choose] = useState(""),
    [text, excerpt] = useState("");
  useEffect(() => {
    getDirectory<Detail>("detail", { id: p.id })
      .then(setInfo)
      .catch((e) => setError(e.message));
  }, [p.id]);
  const current = info?.profile || p;
  async function run(action: string, data: object) {
    setError("");
    setBusy(true);
    try {
      const r = await postDirectory(action, { id: p.id, seq: info?.seq, reason, ...data });
      if (action === "research") {
        edit({ ...edits, ...r });
        return;
      }
      close();
      notice("已更新教授档案");
      reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const canSave = !!reason.trim() && !busy && !!info;
  const sourceInfo = (s: Source) =>
    [
      s.historical ? "历史来源 · 未绑定学生" : w.students.find((t) => t.id === s.student)?.name || "历史学生",
      s.school || "原校名空白",
      s.schoolAnchor && "原表合并区 " + s.schoolAnchor[0] + "–" + s.schoolAnchor[1] + " 行 · " + s.schoolAnchor[2],
      s.reviewKind,
      s.appointmentReview && "关注任职状态",
      s.name,
      s.email,
      s.contacted ? "有联系证据" : "仅名单",
      s.replied ? "有回信" : "",
      s.mail.length ? s.mail.length + " 封归属邮件" : "",
      s.issue,
      s.removed ? "该行已移除" : "",
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <div className="prof prof-dialog">
      <div className="pf-bar">
        <h3>
          {current.school}　{current.name}
        </h3>
        <Badge text={current.status} />
      </div>
      <div className="pf-figures">
        {[
          ["联系学生", current.contacts],
          ["回复学生", current.replies],
          ["回复率", rate(current)],
          ["确认内诺", current.offers ?? "未知"],
          ["最近联系", date(current.last)],
        ].map(([name, value]) => (
          <div key={name}>
            <small>{name}</small>
            <b>{value}</b>
          </div>
        ))}
      </div>
      <small>
        首次联系 {date(current.first)}　邮件库发件 {current.sentCount ?? "未知"} 封 · 回信{" "}
        {current.replyCount ?? "未知"} 封　历史表可能不完整。
      </small>
      <div className="pf-grid">
        {keys.map((k) => {
          const value = edits[k] ?? current[k];
          const set = (v: string) => edit({ ...edits, [k]: v });
          const link = k === "lab" || k === "reference",
            long = k === "intro" || k === "note";
          const label = labels[k];
          return (
            <div className={long ? "pf-wide" : ""} key={k}>
              <small>
                {label}
                {info?.locked?.includes(k) ? " · 人工维护" : ""}
                {link && current[k] && (
                  <a href={current[k]} target="_blank" rel="noreferrer">
                    {" "}
                    打开链接 ↗
                  </a>
                )}
              </small>
              {!list.manager ? (
                <span>{value || "—"}</span>
              ) : k === "status" ? (
                <select aria-label={label} value={value} onChange={(e) => set(e.target.value)}>
                  {status.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              ) : long ? (
                <textarea
                  aria-label={label}
                  rows={2}
                  value={value}
                  onChange={(e) => set(e.target.value)}
                  placeholder={k === "note" ? "仅填写适合全公司查看的教授信息" : ""}
                />
              ) : (
                <input
                  aria-label={label}
                  type={k === "until" ? "date" : "text"}
                  value={value}
                  onChange={(e) => set(e.target.value)}
                />
              )}
            </div>
          );
        })}
      </div>
      <small>
        身份核实 {date(current.verifiedAt)}　研究资料核对 {date(current.researchAt)}
        　可联系仅表示尚未发现限制。
      </small>
      {list.manager && (
        <>
          {list.ai && (
            <details>
              <summary>从官网摘录提取研究方向</summary>
              <textarea
                aria-label="官网原文"
                rows={4}
                placeholder="粘贴已核实、包含学校与教授姓名的公开原文"
                value={text}
                onChange={(e) => excerpt(e.target.value)}
              />
              <button
                className="btn"
                disabled={busy}
                onClick={() =>
                  run("research", { text, reference: edits.reference || current.reference || current.lab })
                }
              >
                提取并核对
              </button>
            </details>
          )}
          <div className="pf-bar">
            <input
              aria-label="操作依据"
              placeholder="填写核实依据，适用于下方保存、合并、拆分及内诺确认"
              value={reason}
              onChange={(e) => basis(e.target.value)}
            />
            <button
              className="btn primary"
              disabled={!canSave || !Object.keys(edits).length}
              onClick={() => run("edit", { values: edits })}
            >
              保存修改
            </button>
          </div>
          <details>
            <summary>统计来源与内诺核实（{current.sourceCount}）</summary>
            {info?.sources?.map((s) => (
              <div className="pf-line" key={s.id}>
                <a
                  href={"https://drive.google.com/open?id=" + encodeURIComponent(s.file)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {s.sheet} · 第 {s.row} 行 · v{s.version}
                </a>
                <div>{sourceInfo(s)}</div>
                {!s.removed && (
                  <div className="pf-bar">
                    <span>内诺 · {s.promise == null ? "未知" : s.promise ? "已确认" : "未获得"}</span>
                    {([true, false, null] as const).map((value, i) => (
                      <button
                        className="btn"
                        key={i}
                        disabled={!canSave || s.promise === value}
                        onClick={() => run("promise", { source: s.id, value })}
                      >
                        {["确认获得", "确认未获", "撤销确认"][i]}
                      </button>
                    ))}
                    {current.sourceCount > 1 && (
                      <button
                        className="btn"
                        disabled={!canSave}
                        onClick={() => run("split", { source: s.id })}
                      >
                        拆为新档案
                      </button>
                    )}
                  </div>
                )}
              </div>
            ))}
          </details>
          <details>
            <summary>合并重复档案</summary>
            <div className="pf-bar">
              <select aria-label="选择待合并教授" value={from} onChange={(e) => choose(e.target.value)}>
                <option value="">选择并入当前档案的教授</option>
                {list.people
                  .filter((t) => t.id !== p.id)
                  .sort((a, b) => Number(b.name === p.name) - Number(a.name === p.name))
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} · {t.school} · {t.email || t.faculty} · {t.id.slice(0, 6)}
                    </option>
                  ))}
              </select>
              <button className="btn" disabled={!from || !canSave} onClick={() => run("merge", { from })}>
                确认并入
              </button>
            </div>
          </details>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export default function Professors() {
  const { open } = useSite();
  const [list, setList] = useState<List>(),
    [query, setQuery] = useState(""),
    [school, setSchool] = useState(""),
    [stage, setStage] = useState("");
  const [error, setError] = useState(""),
    [report, showReport] = useState(false),
    [page, turn] = useState(0);
  const reload = useCallback(() => {
    getDirectory<List>("list")
      .then((r) => {
        setList(r);
        setError("");
      })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);
  const people = list?.people || [];
  const results = people.filter(
    (p) =>
      (!school || p.school === school) &&
      (!stage || p.status === stage) &&
      fold(
        [p.name, p.school, p.faculty, p.email, p.labName, p.keywords, p.major, p.field, p.intro].join(" "),
      ).includes(fold(query)),
  );
  const schools = [...new Set(people.map((p) => p.school).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, "zh"),
  );
  const openProfile = (p: Professor) =>
    list && open("教授档案", <Profile key={p.id} p={p} list={list} reload={reload} />, true);
  return (
    <>
      <PageHead
        title="教授库"
        count={people.length.toLocaleString("zh-CN") + " 份档案"}
        actions={
          list?.manager && (
            <button className="btn primary" onClick={() => showReport(!report)}>
              {report ? <BookOpenCheck size={16} /> : <CloudDownload size={16} />}
              {report ? "返回教授列表" : "Drive 扫描与核对"}
            </button>
          )
        }
      />
      <div className="prof panel">
        {error && (
          <p role="alert">
            {error} <button onClick={reload}>重新加载</button>
          </p>
        )}
        {!list && !error && (
          <div role="status" className="pf-empty">
            读取教授档案中…
          </div>
        )}
        {report && list?.manager ? (
          <Report seq={list.seq} reload={reload} />
        ) : (
          list && (
            <>
              <div className="pf-bar">
                <label className="pf-search">
                  <Search size={16} />
                  <input
                    aria-label="搜索教授"
                    placeholder="姓名、学校、研究室、邮箱或研究方向"
                    value={query}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      turn(0);
                    }}
                  />
                </label>
                <select
                  aria-label="学校"
                  value={school}
                  onChange={(e) => {
                    setSchool(e.target.value);
                    turn(0);
                  }}
                >
                  <option value="">全部学校</option>
                  {schools.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
                <select
                  aria-label="状态"
                  value={stage}
                  onChange={(e) => {
                    setStage(e.target.value);
                    turn(0);
                  }}
                >
                  <option value="">全部状态</option>
                  {status.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
                <button
                  className="btn"
                  onClick={() => {
                    setSchool("");
                    setStage("");
                    setQuery("");
                    turn(0);
                  }}
                >
                  重置
                </button>
              </div>
              <div className="pf-scroll">
                <table>
                  <thead>
                    <tr>
                      {[
                        "教授 / 职称",
                        "学校 / 所属学院",
                        "研究方向",
                        "联系学生",
                        "回复率（回复 / 联系）",
                        "内诺",
                        "最近联系",
                        "状态",
                      ].map((k) => (
                        <th key={k}>{k}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {results.slice(page * 40, page * 40 + 40).map((p) => (
                      <tr key={p.id} onClick={() => openProfile(p)}>
                        <td>
                          <button className="pf-link">
                            {p.name}
                            <ArrowUpRight size={14} />
                          </button>
                          <small>{p.title}</small>
                        </td>
                        <td>
                          {p.school || "待补充"}
                          <small>{p.faculty}</small>
                        </td>
                        <td>{p.keywords || p.field || p.major || "—"}</td>
                        <td>{p.contacts}</td>
                        <td>{rate(p)}</td>
                        <td>{p.offers ?? "未知"}</td>
                        <td>{date(p.last)}</td>
                        <td>
                          <Badge text={p.status} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {!results.length && (
                <div className="pf-empty">
                  <BookOpenCheck size={32} />
                  <b>{people.length ? "未找到符合条件的教授" : "暂无已入库教授"}</b>
                  <span>
                    {people.length
                      ? "请调整关键词或筛选条件。"
                      : "试扫描只生成核对报告，确认入库后将在这里显示档案。"}
                  </span>
                  {!people.length && list.manager && (
                    <button className="btn" onClick={() => showReport(true)}>
                      查看扫描报告
                    </button>
                  )}
                </div>
              )}
              <div className="pf-bar">
                <small>共 {results.length} 位 · 按学生去重，历史表可能不完整。回复率不代表录取概率。</small>
                {results.length > 40 && (
                  <>
                    <button className="btn" disabled={!page} onClick={() => turn(page - 1)}>
                      上一页
                    </button>
                    {page + 1} / {Math.ceil(results.length / 40)}
                    <button
                      className="btn"
                      disabled={(page + 1) * 40 >= results.length}
                      onClick={() => turn(page + 1)}
                    >
                      下一页
                    </button>
                  </>
                )}
              </div>
            </>
          )
        )}
      </div>
    </>
  );
}
