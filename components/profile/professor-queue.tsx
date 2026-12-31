"use client";
import { schoolLabel, schoolTableLabel } from "../../lib/profile/universities.mjs";
import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronRight, Copy, FileSpreadsheet, Plus, Search } from "lucide-react";
import { useSite } from "./ui";
import { getDirectory, postDirectory, type Professor } from "./professor-recommend";
import { Profile, ProfessorTable, labels } from "./professors";
import { parseProfessorWorkbook, professorFields as fields, workbookError, workbookPrompt } from "../../lib/profile/professor-workbook";

type Target = { student: string; service: string; name: string };
type Count = { allowed: boolean; count?: number; recommend?: boolean };
type Page = { people: Professor[] };
export function usePendingCount(student?:string, service?:string) {
  const [last,set] = useState<{service:string;result?:Count;error?:boolean}>();
  useEffect(()=>{
    if(!student || !service) return;
    let generation = 0;
    const refresh = () => {
      if(document.hidden) return;
      const current = ++generation;
      getDirectory<Count>("queue-count",{student,service}).then(r=>{
        if(current===generation)set(old=>old?.service===service && !old.error &&
          old.result?.count===r.count && old.result?.allowed===r.allowed && old.result?.recommend===r.recommend
          ? old : {service,result:r});
      }).catch(()=>{if(current===generation)set({service,error:true});});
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
  return last?.service===service ? last : undefined;
}
export function PendingCount({target, pending, standalone=false}: {target:Target;pending:ReturnType<typeof usePendingCount>;standalone?:boolean}) {
  const {open} = useSite();
  const {name} = target;
  const {result,error} = pending ?? {};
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
  const picker=useRef<HTMLInputElement>(null);
  const [dragging,drag]=useState(false);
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
    const controller = new AbortController();
    const q = finding ? term : "";
    const timer = window.setTimeout(()=>{
      setBusy(true);
      getDirectory<Page>(finding?"queue-find":"queue",{student,service,q},controller.signal).then(r=>{
        if(live){setPeople(r.people);fail("");}
      }).catch(e=>{if(live)fail(e.message);}).finally(()=>{if(live)setBusy(false);});
    },0);
    return ()=>{live=false;controller.abort();window.clearTimeout(timer);};
  },[listing,finding,student,service,term,revision]);
  async function save(data:object,remove=false,rowNumbers:number[]=[]){
    setBusy(true);fail("");notify("");
    try{
      const r=await postDirectory(remove?"queue-remove":"queue-add",{student,service,...data});
      window.dispatchEvent(new Event("professor-queue-change"));
      reset("待发名单");
      if(!remove && preview)fill({});
      notify(remove?"已移出待发名单，教授档案已保留。":
        "加入 "+r.added+" 位，其中新建档案 "+r.created+" 位，复用 "+(r.added-r.created)+" 位。重复或已发跳过 "+r.skipped+" 位。");
    }catch(e){
      const problem = e as Error & {status?:number};
      if(!batch) fail(problem.message);
      else if(problem.status && problem.status < 500)
        fail(workbookError(problem.message,rowNumbers)+"。整份未导入。");
      else fail("未收到导入结果，请刷新待发名单后再试。重复的教授会自动跳过。");
    }
    finally{setBusy(false);}
  }
  async function importFile(files: FileList | null) {
    drag(false);
    if(busy || !files?.length) return;
    fail("");notify("");
    if(files.length!==1){fail("每次只接收一份 .xlsx 工作簿");return;}
    setBusy(true);
    try {
      const {rowNumbers,...payload}=await parseProfessorWorkbook(files[0],service);
      await save(payload,false,rowNumbers);
    }catch(e){fail((e as Error).message+"。本次未写入。");setBusy(false);}
  }
  function prepare(){
    fail("");
    if(![form.name,form.school,form.faculty,form.email,form.reference?.trim()||form.lab].every(v=>v?.trim())){
      fail("请核对姓名、学校、研究科、邮箱和官网出处");return;
    }
    review([form]);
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
    </> : batch ? <>
      <div className="pf-bar pf-file-tools">
        <b>导入到{target.name}的待发名单</b>
        <button className="btn" disabled={busy} onClick={async()=>{
          try{await navigator.clipboard.writeText(workbookPrompt(service));fail("");notify("已复制，请发给查找教授的 Codex 生成 Excel 文件");}
          catch{fail("复制失败，请展开下方指令手动复制");}
        }}><Copy size={15}/>复制 Codex 制表指令</button>
      </div>
      <input hidden ref={picker} type="file" accept=".xlsx" aria-label="选择待发教授 Excel 文件"
        onChange={e=>{void importFile(e.currentTarget.files);e.currentTarget.value="";}}/>
      <button type="button" className="pf-file-drop" disabled={busy} data-dragging={dragging}
        onClick={()=>picker.current?.click()} onDragOver={e=>{e.preventDefault();drag(true);}}
        onDragLeave={()=>drag(false)} onDrop={e=>{e.preventDefault();void importFile(e.dataTransfer.files);}}>
        <FileSpreadsheet size={30} aria-hidden="true"/>
        <strong>{busy?"正在核对并导入…":"拖入 Excel 文件，或点击选择"}</strong>
        <small>仅限 .xlsx · 每份 1–300 位 · 自动忽略空白行 · 最大 2 MB</small>
      </button>
      <p>选择文件后自动加入待发名单。重复或已发的教授会跳过，新教授同步到教授库并标为待核实。服务编号不符或资料冲突时，整份暂停导入。</p>
      <details><summary>查看本服务的 Codex 制表指令</summary>
        <textarea aria-label="Codex 制表指令" rows={9} readOnly value={workbookPrompt(service)}/>
      </details>
    </> : <>
      <p>姓名、学校、研究科、个人邮箱必填。教授介绍和研究室官网至少填一个。仅录入公开资料，新档案标记为待核实。</p>
      {preview ? <div className="pf-scroll"><table><thead><tr><th>教授</th><th>大学 / 研究科</th><th>邮箱</th><th>来源</th></tr></thead>
        <tbody>{preview.map((p,i)=><tr key={i}><td>{p.name}</td><td>{schoolTableLabel(p.school, p.email)} · {p.faculty}</td><td>{p.email}</td><td>{p.reference||p.lab}</td></tr>)}</tbody></table></div>
        : <div className="pf-grid">{fields.map(k=><label key={k}><small>{labels[k].replace("（选填）","")}{["name","email","school","faculty"].includes(k)?" *":""}</small>
          <input type={k==="email"?"email":"text"} value={form[k]||""} onChange={e=>fill({...form,[k]:e.target.value})}/>{k==="school" && <small>{schoolLabel(form[k])}</small>}</label>)}</div>}
      <div className="pf-bar">{preview?<><button className="btn" disabled={busy} onClick={()=>{review(undefined);fail("");}}>返回修改</button>
        <button className="btn primary" disabled={busy} onClick={()=>save({rows:preview})}>确认加入待发（{preview.length}）</button></>:
        <button className="btn primary" onClick={prepare}>预览并核对</button>}</div>
    </>}
  </div>;
}
