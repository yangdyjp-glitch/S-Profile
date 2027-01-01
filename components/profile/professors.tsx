"use client";
import { schoolLabel, schoolTableLabel } from "../../lib/profile/universities.mjs";
import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight, BookOpenCheck, CloudDownload, Search } from "lucide-react";
import { PageHead } from "./workbench";
import { useSite } from "./ui";
import { type Professor, mailLabels, getDirectory, postDirectory } from "./professor-recommend";
import { ReviewDetails } from "./professor-review-details";
import { Report } from "./professor-report";

type List = { pending?: boolean; catalog?: boolean; total?: number; count?: number; preparing?: boolean; people: Professor[]; seq: number; manager: boolean; ai: boolean };
type Source = {
  manual?: boolean;
  id: string;
  file: string;
  sheet: string;
  row: number;
  version: string;
  faculty: string;
  major: string;
  title: string;
  reference: string;
  keywords: string;
  extra: Professor["extra"];
  school: string;
  name: string;
  email: string;
  lab: string;
  issue: string;
};
type Detail = { profile: Professor; sources?: Source[]; locked?: string[]; seq: number };
const types = {personal:"个人邮箱",lab:"研究室共用邮箱",office:"学校教务邮箱",pending:"邮箱待核实"};
const identityLabels={confirmed:"任教已确认",basic:"任教基本确认",pending:"身份待核实",conflict:"身份冲突",legacy:"已有校方复核"};
function IdentityLabel({p,explain=false}:{p:Professor;explain?:boolean}){
  if(!p.identityState)return null;
  const label=identityLabels[p.identityState];
  return <span className={"pf-mail-kind pf-kind-"+p.identityState} title={p.identityBasis}>
    {label}{explain&&p.identityBasis&&<> · {p.identityDate} {p.identityUrl?
      <a href={p.identityUrl} target="_blank" rel="noreferrer">{p.identityBasis} ↗</a>:p.identityBasis}</>}
  </span>;
}
function MailboxLabel({p,explain=false}:{p:Professor;explain?:boolean}){
  if(!p.emailType)return null;
  const inferred=p.emailType==="personal"&&p.emailBasis?.includes("推定");
  return <span className={"pf-mail-kind pf-kind-"+(p.emailState||p.emailType)} title={p.emailBasis}>
    {p.emailState?mailLabels[p.emailState]:types[p.emailType]+(inferred?"（推定）":"")}
    {explain&&p.emailBasis&&p.emailState!=="missing"?" · "+p.emailBasis:""}
    {explain&&p.emailProof&&<a href={p.emailProof} target="_blank" rel="noreferrer"> 核实来源 ↗</a>}
  </span>;
}
const status = ["可联系", "待核实", "暂停联系", "停止联系"];
const date = (n: number | null) => (n ? new Date(n).toLocaleDateString("zh-CN", { timeZone: "Asia/Tokyo" }) : "—");
export const labels = {
  school: "学校",
  faculty: "所属研究科",
  major: "所属专攻",
  email: "教授联系邮件",
  name: "教授姓名",
  title: "教授职称",
  keywords: "研究方向关键词",
  reference: "教授介绍链接（选填）",
  lab: "研究室官网链接（选填）",
  labName: "研究室名称",
  field: "研究领域",
  intro: "研究内容简介",
  status: "当前状态",
  batch: "暂停批次",
  until: "暂停联系复核日",
  note: "教授备注",
};
type Key = keyof typeof labels;
const keys = Object.keys(labels) as Key[];
function Badge({ text }: { text: string }) {
  return (
    <span className="pf-badge" data-state={text}>
      {text}
    </span>
  );
}

function MergeSearch({ profile, value, choose }: {profile:Professor; value:string; choose:(id:string)=>void}) {
  const [term, search] = useState(profile.name);
  const [rows, set] = useState<Professor[]>([]);
  const [page, turn] = useState(0);
  const [total, count] = useState(0);
  const [problem, fail] = useState("");
  useEffect(()=>{
    let live = true;
    const controller = new AbortController();
    const timer = setTimeout(()=>{
      getDirectory<List>("list",{page:String(page),q:term},controller.signal).then(r=>{
        if(live){ set(r.people.filter(t=>t.id!==profile.id));count(r.count??0);fail(""); }
      }).catch(e=>{if(live)fail(e.message);});
    },200);
    return ()=>{live=false;controller.abort();clearTimeout(timer);};
  },[term,page,profile.id]);
  function changePage(next:number){choose("");set([]);turn(next);}
  return <>
    <input aria-label="搜索待合并教授" placeholder="姓名、学校或邮箱" value={term}
      onChange={e=>{search(e.target.value);changePage(0);}}/>
    <select aria-label="选择待合并教授" value={value} onChange={e=>choose(e.target.value)}>
      <option value="">选择并入当前档案的教授</option>
      {rows.map(t=><option key={t.id} value={t.id}>{t.name} · {schoolTableLabel(t.schoolDisplay || t.school, t.email)} · {t.email || t.faculty} · {t.id.slice(0,6)}</option>)}
    </select>
    {problem && <p role="alert">{problem}</p>}
    {total>40 && <>
      <button className="btn" disabled={!page} onClick={()=>changePage(page-1)}>上一页</button>
      <button className="btn" disabled={(page+1)*40>=total} onClick={()=>changePage(page+1)}>下一页</button>
    </>}
  </>;
}

export function Profile({ p, list, reload }: { p: Professor; list: List; reload: () => void }) {
  const { notice, close } = useSite();
  const [merging, toggleMerge] = useState(false);
  const [info, setInfo] = useState<Detail>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [edits, edit] = useState<Partial<Record<Key, string>>>({}),
    [reason, basis] = useState(""),
    [from, choose] = useState(""),
    [text, excerpt] = useState("");
  useEffect(() => {
    getDirectory<Detail>("detail", { id: p.id, pool:list.pending ? "pending" : "official" })
      .then(setInfo)
      .catch((e) => setError(e.message));
  }, [p.id,list.pending]);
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
  return (
    <div className="prof prof-dialog">
      <div className="pf-bar">
        <h3>
          {schoolTableLabel(current.schoolDisplay || current.school, current.email)}　{current.name || "姓名待核对"}
        </h3>
        <Badge text={current.status} />
        <IdentityLabel p={current} explain />
        {current.personalRoute==="missing"&&<small>待补个人邮箱或个人主页</small>}
        {current.personalHomepage&&<a href={current.personalHomepage} target="_blank" rel="noreferrer">个人主页 ↗</a>}
        <MailboxLabel p={current} explain />
        {current.publicEmail&&<small>校方公开的个人邮箱　{current.publicEmail}　<a href={current.publicEmailUrl} target="_blank" rel="noreferrer">来源 ↗</a></small>}
        {current.schoolProof && <small>{current.schoolProof === "pending" ? "原表缺少有效校名，待核实" :
          current.schoolProof === "universitySite" ? "校名依据校方网页与邮箱域名补显" : "校名依据原始资料与邮箱域名补显"}</small>}
      </div>
      <small>
        {current.mailSource ? "含邮件资料" : current.manual ? "含学管补录资料" : current.reviewUrl ? "含历史复核资料" : "来源为申请校信息库"} · 其他来源 {current.sourceCount} 条
        <br />联系学生 {current.contacts} 人 · 发件 {current.sentCount||0} 封 · 有效回信 {current.replyCount||0} 封 · 退信 {current.bounceCount||0} 封
      </small>
      <div className="pf-grid">
        {keys
          .filter((k) => list.manager || keys.indexOf(k) < 9 || current[k])
          .map((k) => {
            const value = edits[k] ?? current[k];
            const set = (v: string) => edit({ ...edits, [k]: k === "keywords" ? Array.from(v).slice(0,100).join("") : v });
            const link = k === "lab" || k === "reference",
              long = k === "intro" || k === "note";
            const label = labels[k];
            return (
              <div className={long ? "pf-wide" : ""} key={k}>
                <small>
                  {label}
                  {k === "school" && list.manager && value && " · " + schoolLabel(edits.school == null ? current.schoolDisplay || value : value, current.email)}
                  {k === "keywords" && list.manager && " · " + Array.from(value || "").length + "/100"}
                  {info?.locked?.includes(k) ? " · 人工维护" : ""}
                  {link && current[k] && (
                    <a href={current[k]} target="_blank" rel="noreferrer">
                      {" "}
                      打开链接 ↗
                    </a>
                  )}
                </small>
                {!list.manager ? (
                  <span>{k === "school" ? schoolLabel(current.schoolDisplay || value, current.email) : value}</span>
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
        {current.extra?.map(({ col, label, value }) => (
          <div key={col}>
            <small>{label}</small>
            {/^https?:\/\/\S+$/i.test(value) ? (
              <a target="_blank" rel="noreferrer" href={value}>
                {value}
              </a>
            ) : (
              <span>{value}</span>
            )}
          </div>
        ))}
      </div>
      <small>
        资料复核日期 {current.reviewDate || "—"}　{current.reviewUrl ? (
          <a href={current.reviewUrl} target="_blank" rel="noreferrer">{current.reviewBasis} ↗</a>
        ) : current.reviewBasis}
        <br />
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
              placeholder="填写核实依据，适用于保存、合并和拆分"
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
            <summary>教授资料来源（{current.sourceCount}）</summary>
            {info?.sources?.map((s) => (
              <div className="pf-line" key={s.id}>
                {s.manual ? <b>学管补录</b> : s.file.startsWith("history:") ? <span>{s.sheet} · 第 {s.row} 行</span> : <a
                  href={"https://drive.google.com/open?id=" + encodeURIComponent(s.file)}
                  target="_blank"
                  rel="noreferrer"
                >
                  {s.sheet} · 第 {s.row} 行 · v{s.version}
                </a>}
                <div>{[schoolLabel(s.school, s.email), s.faculty, s.major, s.email, s.name, s.title, s.keywords].join(" · ")}</div>
                <div>
                  {s.reference && (
                    <a href={s.reference} target="_blank" rel="noreferrer">
                      教授介绍 ↗
                    </a>
                  )}
                  　
                  {s.lab && (
                    <a href={s.lab} target="_blank" rel="noreferrer">
                      研究室官网 ↗
                    </a>
                  )}
                </div>
                {s.extra?.map((x) => (
                  <small key={x.col}>
                    {x.label}　{x.value}
                  </small>
                ))}
                {!s.manual && current.sourceCount > 1 && (
                  <div className="pf-bar">
                    <button className="btn" disabled={!canSave} onClick={() => run("split", { source: s.id })}>
                      拆为新档案
                    </button>
                  </div>
                )}
              </div>
            ))}
          </details>
          <details onToggle={e=>{toggleMerge(e.currentTarget.open);choose("");}}>
            <summary>合并重复档案</summary>
            <div className="pf-bar">
              {merging && <MergeSearch profile={p} value={from} choose={choose}/>}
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
  const { open, go } = useSite();
  const [list, setList] = useState<List>(),
    [query, setQuery] = useState(""),
    [school, setSchool] = useState(""),
    [emailState,setEmailState]=useState(""),
    [identityState,setIdentityState]=useState(""),
    [stage, setStage] = useState("");
  const [error, setError] = useState(""),
    [report, showReport] = useState(false),
    [page, turn] = useState(0);
  const [schools, setSchools] = useState<string[]>([]);
  const [schoolError, setSchoolError] = useState(false);
  const [revision, bump] = useState(0);
  const [settled, settle] = useState("");
  const [pending,setPending] = useState(false);
  const [details,setDetails] = useState(false);
  const pool = pending ? "pending" : "official";
  const pageKey = JSON.stringify([pool,page,query,school,stage,emailState,identityState,revision]);
  const [term, search] = useState("");
  const reload = useCallback(()=>bump(n=>n+1),[]);
  useEffect(()=>{
    const timer = setTimeout(()=>search(query),query ? 150 : 0);
    return ()=>clearTimeout(timer);
  },[query]);
  useEffect(()=>{
    if (term!==query) return;
    const controller = new AbortController();
    let live=true;
    const read = async () => {
      const args = {pool, page:String(page), q:term, school, status:stage,emailState,identityState:identityState==="needsContact"?"":identityState,personalRoute:identityState==="needsContact"?"missing":""};
      try {
        return await getDirectory<List>("list",args,AbortSignal.any([controller.signal,AbortSignal.timeout(6000)]));
      } catch (e) {
        const status = (e as {status?:number}).status;
        if (!live || (status && ![502,503,504].includes(status))) throw e;
        return getDirectory<List>("list",args,controller.signal);
      }
    };
    read()
      .then(r=>{
        if(!live)return;
        if (page && !r.people.length) { turn(0);return; }
        setList(r);setError("");
      })
      .catch(e=>{if(live)setError(e.message);})
      .finally(()=>{if(live)settle(pageKey);});
    return ()=>{live=false;controller.abort();};
  },[term,query,page,school,stage,emailState,identityState,pageKey,pool]);
  const preparing = !!list?.preparing;
  useEffect(()=>{
    if(preparing) return;
    let live=true;
    const controller = new AbortController();
    getDirectory<{schools:string[]}>("list",{schools:"1",pool},controller.signal).then(r=>{
      if(live){setSchools(r.schools || []);setSchoolError(false);}
    }).catch(()=>{if(live)setSchoolError(true);});
    return ()=>{live=false;controller.abort();};
  },[preparing,revision,pool]);
  useEffect(() => {
    if (!list?.preparing) return;
    const timer = window.setTimeout(reload, 15000);
    return () => window.clearTimeout(timer);
  }, [list, reload]);
  const people = list?.people || [];
  const total = list?.total ?? people.length;
  const count = list?.count ?? people.length;
  const waiting = settled!==pageKey || term!==query;
  const openProfile = (p: Professor) =>
    list && open(pending ? "待核实档案（只读）" : "教授档案", <Profile key={p.id} p={p} list={pending ? {...list,manager:false,pending:true} : list} reload={reload} />, true);
  return (
    <>
      <PageHead
        title={pending ? "待核实池" : "教授库"}
        count={list ? total.toLocaleString("zh-CN") + " 份档案" : "加载中…"}
        actions={
          <>
          {list?.manager && !report && !details && <button className="btn" onClick={()=>go("professors/review37")}>同邮箱姓名核对</button>}
          {(pending || (list?.manager && list.catalog && !report)) && (
            <button className="btn" onClick={()=>{
              setList(undefined);setSchools([]);setSchoolError(false);setError("");showReport(false);
              setQuery("");search("");setSchool("");setStage("");setEmailState("");setIdentityState("");turn(0);setDetails(false);setPending(!pending);
            }}>{pending ? "返回正式教授库" : "待核实池"}</button>
          )}
          {list?.manager && pending && (
            <button className="btn primary" onClick={()=>setDetails(!details)}>
              {details ? "返回待核实列表" : "500 人核查明细"}
            </button>
          )}
          {list?.manager && !pending && (
            <button className="btn primary" onClick={() => showReport(!report)}>
              {report ? <BookOpenCheck size={16} /> : <CloudDownload size={16} />}
              {report ? "返回教授列表" : "Drive 扫描与核对"}
            </button>
          )}
          </>
        }
      />
      <div className="prof panel">
        {error && (
          <p role="alert">
            {error} <button onClick={reload}>重新加载</button>
          </p>
        )}
        {schoolError && !error && <p role="alert">学校筛选暂时无法加载 <button onClick={reload}>重试</button></p>}
        {!list && !error && (
          <div role="status" className="pf-empty">
            读取教授档案中…
          </div>
        )}
        {details && pending && list?.manager ? <ReviewDetails /> : report && list?.manager ? (
          <Report seq={list.seq} reload={reload} />
        ) : (
          list && (
            <>
              <small>{pending ? "仅管理员可见。待核实档案保留历史关联，不参与正式库搜索和推荐。" : "点击教授姓名可查看完整资料和申请条件。"}</small>
              <div className="pf-bar">
                <label className="pf-search">
                  <Search size={16} />
                  <input
                    aria-label="搜索教授"
                    placeholder="姓名、学校、研究科、专攻、邮箱或关键词"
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
                    <option key={t} value={t}>{schoolTableLabel(t)}</option>
                  ))}
                </select>
                <select aria-label="任教身份" value={identityState} onChange={e=>{setIdentityState(e.target.value);turn(0)}}>
                  <option value="">全部任教身份</option>
                  {pending&&<option value="needsContact">待补个人邮箱或个人主页</option>}
                  {Object.entries(identityLabels).filter(([k])=>pending||["confirmed","legacy"].includes(k)).map(([key,label])=><option key={key} value={key}>{label}</option>)}
                </select>
                <select aria-label="邮箱核实状态" value={emailState} onChange={e=>{setEmailState(e.target.value);turn(0)}}>
                  <option value="">全部邮箱状态</option>
                  {Object.entries(mailLabels).map(([key,label])=><option key={key} value={key}>{label}</option>)}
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
                    setStage("");setEmailState("");setIdentityState("");
                    setQuery("");
                    turn(0);
                  }}
                >
                  重置
                </button>
              </div>
              {waiting ? <div role="status" className="pf-empty">读取中…</div> : !error && <ProfessorTable people={people} openProfile={openProfile} />}
              {!waiting && !error && !count && (
                <div className="pf-empty">
                  <BookOpenCheck size={32} />
                  <b>{total ? "未找到符合条件的教授" : "暂无已入库教授"}</b>
                  <span>
                    {total
                      ? "请调整关键词或筛选条件。"
                      : list.preparing
                        ? "正在重新核对申请校信息库，完成后将自动刷新。"
                        : "请联系管理员核对申请校信息库。"}
                  </span>
                  {!total && list.manager && (
                    <button className="btn" onClick={() => showReport(true)}>
                      查看扫描报告
                    </button>
                  )}
                </div>
              )}
              <div className="pf-bar">
                <small>共 {count} 位 · 正式库须有个人邮箱或个人主页。待核实的邮箱请先确认归属。</small>
                {count > 40 && (
                  <>
                    <button className="btn" disabled={waiting || !page} onClick={() => turn(page - 1)}>
                      上一页
                    </button>
                    {page + 1} / {Math.ceil(count / 40)}
                    <button
                      className="btn"
                      disabled={waiting || (page + 1) * 40 >= count}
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

export function ProfessorTable({people, openProfile, action}: {people: Professor[]; openProfile: (p:Professor)=>void; action?: (p:Professor)=>React.ReactNode}) {
  return (
    <div className="pf-scroll">
    <table>
      <thead>
        <tr>
          {action && <th>操作</th>}
          {[
            "教授 / 职称",
            "学校 / 研究科",
            "所属专攻",
            "研究方向关键词",
            "教授联系邮件",
            "官网",
            "状态",
          ].map((k) => (
            <th key={k}>{k}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {people.map((p) => (
          <tr key={p.id} onClick={() => openProfile(p)}>
            {action && <td onClick={e=>e.stopPropagation()}>{action(p)}</td>}
            <td>
              <button className="pf-link">
                {p.name || "姓名待核对"}
                <ArrowUpRight size={14} />
              </button>
              {p.name && (p as Professor & {needsNameReview?:boolean}).needsNameReview && <small>姓与名待核对</small>}
              <small>{p.title}</small>
              <IdentityLabel p={p} />
              {p.personalRoute==="missing"&&<small>待补个人邮箱或个人主页</small>}
              {p.mailSource && <small>联系 {p.contacts} 人 · 发 {p.sentCount||0} / 回 {p.replyCount||0}</small>}
              {p.reviewDate && <small>资料复核 {p.reviewDate}</small>}
            </td>
            <td>
              <span>{schoolTableLabel(p.schoolDisplay || p.school, p.email) || "待补充"}</span>
              <small>{p.faculty}</small>
            </td>
            <td>{p.major}</td>
            <td>{p.keywords}</td>
            <td>{p.publicEmail&&<div>{p.publicEmail}<small>校方公布的个人邮箱</small></div>}{p.email||(p.publicEmail?"":"未填写")}{(!p.publicEmail||p.email)&&<small><MailboxLabel p={p}/></small>}</td>
            <td onClick={(e) => e.stopPropagation()}>
              {p.personalHomepage&&<div><a target="_blank" rel="noreferrer" href={p.personalHomepage}>个人主页 ↗</a></div>}
              {p.reference && p.reference!==p.personalHomepage && (
                <a target="_blank" rel="noreferrer" href={p.reference}>
                  教授介绍 ↗
                </a>
              )}
              {p.lab && (
                <>
                  {p.reference && <br />}
                  <a target="_blank" rel="noreferrer" href={p.lab}>
                    研究室 ↗
                  </a>
                </>
              )}
            </td>
            <td>
              <Badge text={p.status} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
  );
}
