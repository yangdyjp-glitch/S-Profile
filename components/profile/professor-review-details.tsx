"use client";
import {useState,useEffect} from "react";
import {getDirectory} from "./professor-recommend";
type Row={queried?:boolean;searchFailure?:boolean;leads?:string[];number:number;name:string;school:string;faculty?:string;mail?:string;home?:string;lab?:string;
 previousGrade?:string;previousScore?:number;legacyGrade?:string;legacyScore?:number;titleNote?:string;titleEffect?:boolean;
 grade:string;best:number;reason:string;flags:string[];read:number;points:number[];bestURL?:string;
 major?:string;majorURL?:string;field?:string;labName?:string;labURL?:string;attempts:{url:string;state:string}[]};
type Result={report?:{searched?:number;processed?:number;leads?:number;failed?:number;manual?:number;changed?:number;complete?:boolean;detailRows:number;sample:number;final:boolean;pages:number;at:number;confirmed?:number;conflict?:number;linked?:number;hits?:number;remaining?:number;noRoute?:number;queueDrained?:boolean;until?:number};total:number;rows:Row[]};
const labels:Record<string,string>={invalidQuery:"姓名待核，未发出检索",noUniversityEvidence:"校方证据不足",changedOrRemoved:"原档案已变更或合并，需复核",processing:"检索异常",candidate:"候选线索",observation:"B 级观察组 · 身份待核对，不评级",mixedBlock:"多人或多邮箱，需人工复核",unmatched:"未命中姓名",noRoute:"缺少可核查的校方入口",indexOnly:"仅查到校级页面",unreadable:"校方页面未能读取",waiting:"尚未访问",skipped:"排除历史页面",strong:"四项匹配，待复核",review:"优先复核",conflict:"证据冲突",sameName:"同名待区分",
 noSchool:"大学依据不足",noHit:"未找到姓名匹配",roleMissing:"缺少明确职称",mailUnproven:"邮箱未获佐证",
 partial:"仅部分匹配",linkedEvidence:"名录与主页互证",restricted:"网页访问受限",unreachable:"页面读取失败",
 noLink:"没有可读链接",parseError:"页面解析失败",denied:"受限",failed:"读取失败",hit:"姓名命中",read:"已读",supplement:"补充依据"};
function Source({href,label}:{href?:string;label:string}){
  return href?.startsWith("https://")?<a href={href} target="_blank" rel="noreferrer noopener" className="pf-link">{label} ↗ </a>:null;
}
export function ReviewDetails(){
  const [run,setRun]=useState("four"),[scope,setScope]=useState(""),[delta,setDelta]=useState("");
  const [data,setData]=useState<Result>(),[q,query]=useState(""),[grade,filter]=useState(""),[page,turn]=useState(0);
  const [error,setError]=useState(false),[version,bump]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();
    setError(false);setData(undefined);
    const timer=setTimeout(()=>{
      getDirectory<Result>("check500",{q,grade,page:String(page),run,delta,scope},controller.signal).then(r=>{
        if(!controller.signal.aborted)setData(r);
      }).catch(()=>{if(!controller.signal.aborted)setError(true)});
    },q?250:0);
    return ()=>{clearTimeout(timer);controller.abort()};
  },[page,q,grade,version,run,delta,scope]);
  const info=data?.report;
  return <>
    <h3>待核实池核查明细</h3>
    <small>仅管理员可见 · 只读评分，未写入教授档案。分项取同一条最高分证据，总分上限 100 分。</small>
    <div className="pf-bar">
      <select aria-label="核查轮次" value={run} onChange={e=>{setRun(e.target.value);setDelta("");setScope("");turn(0)}}>
        <option value="individual">逐人联网检索 · 上轮未命中</option>
        <option value="four">四项验证 · 本轮待核实池</option>
        <option value="person100">100 人逐人检索对照 · 12 月 31 日</option>
        <option value="pending8">全量复查 · 12 月 31 日</option>
        <option value="current">500 人对照 · 职称仅备注</option>
        <option value="previous">500 人基线 · 原始明细</option>
      </select>
      {(run==="four"||run==="pending8")&&<select aria-label="查阅范围" value={scope} onChange={e=>{setScope(e.target.value);turn(0)}}>
        <option value="">全部范围</option><option value="matched">姓名命中</option><option value="linked">读过关联页，未命中</option>
        <option value="indexOnly">仅校级页面</option><option value="noRoute">无校方入口</option>
        <option value="unreadable">校方页面未读到</option><option value="waiting">尚未访问</option>
      </select>}
      {run==="current"&&<label><input type="checkbox" checked={delta==="title"} onChange={e=>{setDelta(e.target.checked?"title":"");turn(0)}}/> 仅看职称规则影响评级的样本</label>}
      <input aria-label="检索核查明细" placeholder="姓名、学校、研究科或邮箱" value={q}
        onChange={e=>{query(e.target.value);turn(0)}}/>
      <select aria-label="按评级筛选" value={grade} onChange={e=>{filter(e.target.value);turn(0)}}>
        <option value="">全部评级</option>{["S","A","B","C","D"].map(g=><option key={g}>{g}</option>)}
      </select>
      <button className="btn" onClick={()=>bump(n=>n+1)}>刷新进度</button>
    </div>
    {error?<p role="alert">明细加载失败，请刷新重试。</p>:!data?<p role="status">加载中…</p>:!info?<p>等待本轮首次回读。</p>:<>
      {run==="individual"?<div aria-live="polite">
        <p>{info.final?(info.complete?"检索完成":"已收尾，仍有未检索记录"):"检索中"} · 已获检索响应 {info.searched} / {info.sample} 人 · 待处理 {info.remaining} 人 · 检索失败 {info.failed} 人 · 姓名待核 {info.manual} 人</p>
        <p>有线索 {info.leads} 人 · 校方姓名命中 {info.hits} 人 · 四项相符 {info.confirmed} 人 · 邮箱冲突 {info.conflict} 人 · 档案变更 {info.changed} 人</p>
        <small>仅统计新检索结果，线索不计入四项验证。选 S 查看四项相符记录。更新于 {new Date(info.at).toLocaleString("zh-CN")}</small>
      </div>:run==="four"?<div aria-live="polite">
        <p>{info.final&&info.queueDrained?"队列已完成":info.until&&info.until<=Date.now()?"已到期，队列未完成":"核查中"} · 启动时待核 {info.sample} 人 · 实读 {info.pages} 页 · 关联页已读 {info.linked} 人 · 姓名命中 {info.hits} 人 · 剩余链接 {info.remaining}</p>
        <p>四项相符 {info.confirmed} 人 · 邮箱冲突 {info.conflict} 人 · 缺少校方入口 {info.noRoute} 人 · 本次筛选 {data.total} 人</p>
        <small>选 S 查看姓名、大学、研究科和个人邮箱均有校方依据的候选。仍需复核才可转正。统计更新于 {new Date(info.at).toLocaleString("zh-CN")}</small>
      </div>:<p>{info.final?"已收尾":"核查中"} · {run==="pending8"||run==="person100"?"已列入":"已处理"} {info.detailRows} / {info.sample} 人 · 实读 {info.pages} 页 · 本次筛选 {data.total} 人</p>}
      <div className="pf-scroll"><table>
        <thead><tr>{["序号 / 姓名","大学 / 研究科","评级","核查结论","页面依据与建议"].map(s=><th key={s}>{s}</th>)}</tr></thead>
        <tbody>{data.rows.map(r=><tr key={r.number}>
          <td>#{r.number}　{r.name}<small>{run==="individual"?(r.searchFailure?"检索失败":r.queried?"已获检索响应":"待人工核查"):r.mail||"无独立邮箱"}</small></td>
          <td>{r.school}<small>{r.faculty||"研究科待补"}</small></td>
          <td><b>{r.grade==="—"?"未评级":r.grade+" · "+r.best+" 分"}</b>
            {r.previousGrade&&<small>上轮 {r.previousGrade} · {r.previousScore} 分</small>}
            {r.legacyGrade&&<small>{run==="person100"?"同页旧解析":"本次证据按原职称规则"} {r.legacyGrade} · {r.legacyScore} 分</small>}
            <small>{["姓名","大学","邮箱","研究科","主页","名录互证"].map((s,i)=>s+" "+(r.points?.[i]??0)).join(" / ")}</small></td>
          <td>{labels[r.reason]||r.reason}<small>{(r.flags||[]).filter(f=>f!==r.reason).map(f=>labels[f]||f).join(" · ")}</small>
            {r.titleNote&&<small>{r.titleNote==="varies"?"职称表述不一":"未见明确职称"}，仅备注</small>}
            {r.major&&<small><Source href={r.majorURL} label={"专攻建议 "+r.major}/></small>}
            {r.field&&<small><Source href={r.labURL} label={r.labName+" · "+r.field}/></small>}
          </td>
          <td><Source href={r.bestURL} label="评分依据"/><Source href={r.home} label="档案主页"/><Source href={r.lab} label="档案研究室"/>
            <details><summary>实读 {r.read??0} 页 · 展开链接</summary>
              {r.attempts.map((a,i)=><div key={i}>{a.url?<Source href={a.url} label={(labels[a.state]||a.state)+" · "+new URL(a.url).hostname}/>:(labels[a.state]||a.state)}</div>)}
            </details></td>
        </tr>)}</tbody>
      </table></div>
      <div className="pf-bar">
        <button className="btn" disabled={!page} onClick={()=>turn(page-1)}>上一页</button>
        {page+1} / {Math.max(1,Math.ceil(data.total/20))}
        <button className="btn" disabled={(page+1)*20>=data.total} onClick={()=>turn(page+1)}>下一页</button>
      </div>
    </>}
  </>;
}
