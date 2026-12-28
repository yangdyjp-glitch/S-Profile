"use client";
import { useCallback, useEffect, useState } from "react";
import { ChevronRight, Copy, Plus, Search } from "lucide-react";
import { useSite, studentPath } from "./ui";
import { getDirectory, postDirectory, type Professor } from "./professor-recommend";
import { Profile, ProfessorTable, labels } from "./professors";
import { profilePath } from "../../lib/profile/portal";

type Target = { student: string; service: string; name: string };
type Count = { allowed: boolean; count?: number };
type Page = { people: Professor[] };
const fields = ["name","school","faculty","email","major","title","labName","lab","reference","keywords","field","intro"] as const;
const template = Object.fromEntries(fields.map(k => [k,""]));

function promptFor({name, student, service}: Target) {
  const link = new URL(profilePath("/") + "#" + studentPath(student,service), location.origin);
  return [
    "请将本次查到的教授加入 S-Profile 学生「" + name + "」的待发教授。",
    "目标页面 " + link.href + " 。核对页面姓名和地址栏中的申请服务编号 " + service + "，不一致就停止。",
    "只用学校或研究室公开信息，核实教授姓名、学校、研究科、个人邮箱和官网出处，不猜邮箱，不填学生隐私或私人备注。缺少必填信息的单独报告。",
    "在已授权的浏览器中打开学生邮件 → 待发教授 → 批量导入。将资料按以下 JSON 数组格式填入，每批不超过 50 位。非必填项未知留空。",
    JSON.stringify([template]),
    fields.map(k=>k+"="+labels[k]).join("，"),
    "reference 和 lab 至少填写一项。点击「预览并核对」，无误后点击「确认加入待发」。遇到身份冲突请单列并移出本批，再提交其余条目。刷新待发名单，报告新增、复用、跳过和需核实的教授。不得发送邮件、改动其他服务或修改现有教授档案。没有登录权限时只返回待导入 JSON。"
  ].join("\n");
}

export function PendingCount({target, standalone=false}: {target:Target;standalone?:boolean}) {
  const {open} = useSite();
  const {student,service,name} = target;
  const [result,set] = useState<Count>();
  const [error,fail] = useState(false);
  useEffect(()=>{
    let generation = 0;
    const refresh = () => {
      if(document.hidden) return;
      const current = ++generation;
      getDirectory<Count>("queue-count",{student,service}).then(r=>{
        if(current===generation){set(r);fail(false);}
      }).catch(()=>{if(current===generation)fail(true);});
    };
    refresh();
    window.addEventListener("professor-queue-change",refresh);
    document.addEventListener("visibilitychange",refresh);
    const timer = window.setInterval(refresh,60000);
    return ()=>{
      generation++;
      window.removeEventListener("professor-queue-change",refresh);
      document.removeEventListener("visibilitychange",refresh);
      window.clearInterval(timer);
    };
  },[student,service]);
  if (result?.allowed===false || (standalone && !result?.allowed)) return null;
  const button = <button className={result?.count ? "needs-attention":""}
    onClick={()=>open(name+" · 待发教授", <ProfessorQueue target={target}/>,true)}>
    <span>待发教授<ChevronRight size={13} aria-hidden="true"/></span>
    <strong>{error?"重试":result?.count??"…"}<small>{!error && "位"}</small></strong>
  </button>;
  return standalone ? <section className="panel service-summary-row student-mail"><h2>学生邮件</h2>
    <div className="student-mail-counts">{button}</div></section> : button;
}

function ProfessorQueue({target}:{target:Target}) {
  const {student,service}=target;
  const [tab,setTab]=useState("待发名单");
  const [people,setPeople]=useState<Professor[]>([]);
  const [detail,view]=useState<Professor>();
  const [selection,choose]=useState<string[]>([]);
  const [query,search]=useState("");
  const [term,submit]=useState("");
  const [form,fill]=useState<Record<string,string>>({});
  const [raw,paste]=useState("");
  const [preview,review]=useState<Record<string,string>[]>();
  const [busy,setBusy]=useState(false);
  const [error,fail]=useState("");
  const [message,notify]=useState("");
  const [revision,reload]=useState(0);
  const finding=tab==="教授库推荐", listing=tab==="待发名单", batch=tab==="批量导入";
  const reset=useCallback((next:string)=>{
    setTab(next);setPeople([]);choose([]);search("");submit("");review(undefined);fail("");notify("");reload(v=>v+1);
  },[]);
  useEffect(()=>{
    if (!listing && !finding) return;
    let live=true;
    const q = finding ? term : "";
    const timer = window.setTimeout(()=>{
      setBusy(true);
      getDirectory<Page>(finding?"queue-find":"queue",{student,service,q}).then(r=>{
        if(live){setPeople(r.people);fail("");}
      }).catch(e=>{if(live)fail(e.message);}).finally(()=>{if(live)setBusy(false);});
    },0);
    return ()=>{live=false;window.clearTimeout(timer);};
  },[listing,finding,student,service,term,revision]);
  async function save(data:object,remove=false){
    setBusy(true);fail("");notify("");
    try{
      const r=await postDirectory(remove?"queue-remove":"queue-add",{student,service,...data});
      window.dispatchEvent(new Event("professor-queue-change"));
      reset("待发名单");
      if(!remove && preview){fill({});paste("");}
      notify(remove?"已移出待发名单，教授档案已保留。":
        "加入 "+r.added+" 位，其中新建档案 "+r.created+" 位，复用 "+(r.added-r.created)+" 位。重复或已发跳过 "+r.skipped+" 位。");
    }catch(e){fail((e as Error).message);}
    finally{setBusy(false);}
  }
  function prepare(){
    fail("");
    try{
      const rows = batch ? JSON.parse(raw) : [form];
      if (!Array.isArray(rows) || !rows.length || rows.length>50) throw Error("请填入 1–50 位教授的 JSON 数组");
      for (const [i,row] of rows.entries()){
        if(!row || Object.entries(row).some(([k,v])=>!Object.hasOwn(template,k) || typeof v!=="string") ||
          ![row.name,row.school,row.faculty,row.email,row.reference||row.lab].every(v=>typeof v==="string" && v.trim()))
          throw Error("第 "+(i+1)+" 条请核对字段、姓名、学校、研究科、邮箱和官网出处");
      }
      review(rows);
    }catch(e){fail(e instanceof SyntaxError?"JSON 格式有误，请只粘贴数组内容":(e as Error).message);}
  }
  if(detail) return <><button className="btn" onClick={()=>view(undefined)}>← 返回{tab}</button>
    <Profile p={detail} list={{people,seq:0,manager:false,ai:false}} reload={()=>{}}/></>;
  return <div className="prof prof-dialog pf-queue">
    <div className="pf-bar">{["待发名单","教授库推荐","新增教授","批量导入"].map(t=>
      <button key={t} disabled={busy} aria-pressed={tab===t} className={"btn"+(tab===t?" primary":"")} onClick={()=>reset(t)}>{t}</button>)}</div>
    <div className="pf-note">仅当前申请服务 · 不会自动发信。邮件同步确认已发后，将从待发名单中移除。</div>
    {finding && <form className="pf-bar" onSubmit={e=>{e.preventDefault();choose([]);setPeople([]);submit(query.trim());reload(v=>v+1);}}>
      <input aria-label="检索教授库" placeholder="姓名、大学、研究方向或邮箱，留空按专业推荐" value={query} onChange={e=>search(e.target.value)}/>
      <button className="btn" disabled={busy}><Search size={15}/>查询</button>
      <button type="button" className="btn primary" disabled={busy||!selection.length} onClick={()=>save({ids:selection})}>加入待发（{selection.length}）</button>
    </form>}
    {message && <p role="status">{message}</p>}
    {error && <p role="alert">{error}</p>}
    {listing || finding ? <>
      <div className="pf-bar"><small>{busy?"正在读取…":finding?"最多显示 60 位，点击姓名查看档案":"共 "+people.length+" 位 · 点击姓名查看档案"}</small>
        {listing && <button className="btn" disabled={busy} onClick={()=>reset(tab)}>刷新名单</button>}
      </div>
      {!!people.length ? <ProfessorTable people={people} openProfile={view} action={p=>listing?
        <button className="link" disabled={busy} onClick={()=>save({id:p.id},true)}>移出</button>:
        <input type="checkbox" aria-label={"选择 "+p.name} checked={selection.includes(p.id)}
          onChange={e=>choose(e.target.checked?[...selection,p.id]:selection.filter(x=>x!==p.id))}/>}/> :
        !busy && !error && <div className="pf-empty">{listing?<><b>暂无待发教授</b>
          <button className="btn" onClick={()=>reset("教授库推荐")}><Plus size={14}/>从教授库选择</button></>:"暂无匹配，请换关键词或新增教授"}</div>}
    </> : <>
      <p>姓名、学校、研究科、个人邮箱必填。教授介绍和研究室官网至少填一个。仅录入公开资料，新档案标记为待核实。</p>
      {preview ? <div className="pf-scroll"><table><thead><tr><th>教授</th><th>大学 / 研究科</th><th>邮箱</th><th>来源</th></tr></thead>
        <tbody>{preview.map((p,i)=><tr key={i}><td>{p.name}</td><td>{p.school} · {p.faculty}</td><td>{p.email}</td><td>{p.reference||p.lab}</td></tr>)}</tbody></table></div>
        : batch ? <>
          <details><summary>获取本服务的 Codex 录入指令</summary>
            <textarea aria-label="Codex 录入指令" rows={7} readOnly value={promptFor(target)}/>
            <button className="btn" onClick={async()=>{try{await navigator.clipboard.writeText(promptFor(target));notify("已复制录入指令");}catch{fail("请手动复制上方录入指令");}}}><Copy size={14}/>复制指令</button>
          </details>
          <textarea aria-label="教授 JSON 数组" rows={8} placeholder={JSON.stringify([template],null,2)} value={raw} onChange={e=>paste(e.target.value)}/>
        </> : <div className="pf-grid">{fields.map(k=><label key={k}><small>{labels[k].replace("（选填）","")}{["name","email","school","faculty"].includes(k)?" *":""}</small>
          <input type={k==="email"?"email":"text"} value={form[k]||""} onChange={e=>fill({...form,[k]:e.target.value})}/></label>)}</div>}
      <div className="pf-bar">{preview?<><button className="btn" disabled={busy} onClick={()=>{review(undefined);fail("");}}>返回修改</button>
        <button className="btn primary" disabled={busy} onClick={()=>save({rows:preview})}>确认加入待发（{preview.length}）</button></>:
        <button className="btn primary" onClick={prepare}>预览并核对</button>}</div>
    </>}
  </div>;
}
