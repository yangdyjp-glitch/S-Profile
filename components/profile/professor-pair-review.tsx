"use client";
import {useEffect,useState} from "react";
import {ArrowUpRight,Check,ChevronLeft,ChevronRight} from "lucide-react";
import {getDirectory,postDirectory} from "./professor-recommend";
import {useSite} from "./ui";
import {PageHead} from "./workbench";
import "./professor-pair-review.css";

const labels = {same:"同一人",different:"不同人",unsure:"暂不确定"};
const kinds = {possibleGlyph:"疑似异体字",reordered:"姓名顺序不同",one:"仅一字不同",short:"一边的姓名较短",prefix:"前两个字相同"};
type Choice=keyof typeof labels;
type Card={name:string;aliases:string[];school:string;faculty:string;major:string;title:string;research:string;labName:string;
 link:string;lab:string;reference:string;official:boolean;sources:number};
type Pair={key:string;school:string;email:string;kind:keyof typeof kinds;together:boolean;cards:[Card,Card]};
type Data={pairs:Pair[];answers:Record<string,Choice>;version:string};
const options=Object.keys(labels) as Choice[];
function Name({name,other}:{name:string;other:string}){
 const letters=(v:string)=>Array.from(v.normalize("NFKC").replace(/\s/gu,"").toLowerCase());
 const a=letters(name),b=letters(other);
 let start=0,end=0;
 while(start<a.length&&start<b.length&&a[start]===b[start])start++;
 while(end<a.length-start&&end<b.length-start&&a[a.length-1-end]===b[b.length-1-end])end++;
 let i=0;
 return <>{Array.from(name).map((c,k)=>{
   if(/\s/u.test(c))return c;
   const idx=i++;
   return idx>=start&&idx<a.length-end?<mark key={k}>{c}</mark>:c;
 })}</>;
}
function Evidence({c,other,index}:{c:Card;other:Card;index:number}){
 const links=[[c.link,"校方核查页"],[c.lab,"研究室"],[c.reference,"原表链接"]].filter(([href],i,all)=>href&&all.findIndex(a=>a[0]===href)===i);
 return <article>
   <div className="pr-caption"><b>档案 {index?"B":"A"}</b> · {c.official?"正式库":"待核实池"} · {c.sources} 条来源</div>
   <h2><Name name={c.name} other={other.name}/></h2>
   <dl>{[["职称",c.title],["学校原文",c.school],["研究科",c.faculty],["专业",c.major],["研究室",c.labName],["研究方向",c.research],
    ...(c.aliases.length?[["其他写法",c.aliases.join("、")]]:[])].map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v||"—"}</dd></div>)}</dl>
   <div className="pr-links">{links.length?links.map(([url,label])=><a target="_blank" rel="noopener noreferrer" href={url} key={url}>{label}<ArrowUpRight size={14}/></a>):"暂无核查链接"}</div>
 </article>;
}
type Outcome={done?:boolean;token?:string;names:string[];active:number;before:number;remaining:number;
 sources:number;choices:number;redirects:number;formalRemoved:number;heldRows:{number:number;owner:string;mail:string;sameSheet:boolean;
 sent:number;replies:number;cards:{name:string;events:number;matches:number;records:string[]}[]}[]};
function Resolution(){
 const [list,write]=useState(""),[result,show]=useState<Outcome>(),[busy,setBusy]=useState(false),[error,fail]=useState("");
 async function run(read=false,commit=false){
   if(busy)return;
   setBusy(true);fail("");
   try{
     const r=read?await getDirectory<Outcome>("resolve37"):await postDirectory("resolve37",{list,commit:commit?result?.token:undefined});
     if(r.done||r.token)show(r);else fail("暂无已提交的合并记录");
   }catch(e){fail((e as Error).message);show(undefined)}finally{setBusy(false)}
 }
 return <div className="panel" style={{padding:18,marginBottom:14,overflowWrap:"anywhere"}}>
   <b>校方资料复核 · 32 组合并，28–32 组单独保留</b>
   <button className="btn" disabled={busy} onClick={()=>run(true)}>回读合并结果</button>
   {error&&<p role="alert">{error}</p>}
   {!result?.done&&<details><summary>导入本批次核查名单</summary>
     <p>按原编号每行一个主姓名，共 37 行。第 28–32 组只标注邮箱归属。</p>
     <textarea aria-label="核查姓名清单" rows={6} style={{width:"100%"}} disabled={busy} value={list} onChange={e=>{write(e.target.value);show(undefined)}}/>
     <button className="btn" disabled={busy||!list.trim()} onClick={()=>run()}>预览 32 组合并</button></details>}
   {busy&&<p role="status">正在核对档案与来源…</p>}
   {result&&<><h3>{result.done?"已合并并回读 32 组":"预览 · 尚未写入"}</h3>
     <p>档案 {result.before} → {result.active}，剩余同邮箱 {result.remaining} 组。正式档案减少 {result.formalRemoved}，迁移来源 {result.sources} 条，调整收藏 {result.choices} 条，更新旧档案指向 {result.redirects} 条。</p>
     <p>{result.names.map((name,i)=>i>=27&&i<=31?"":(i+1)+" "+name).filter(Boolean).join("　")}</p>
     {result.heldRows.map(h=><div key={h.number} style={{borderTop:"1px solid #ddd",padding:"9px 0"}}>
       <b>第 {h.number} 组 · {h.mail} · 归属 {h.owner}</b>　{h.sameSheet?"原表同页":"原表未见同页"} · 可关联发信 {h.sent} 封，回信 {h.replies} 封
       {h.cards.map(c=><div key={c.name}><strong>{c.name}</strong> · 档案邮件事件 {c.events} · 姓名匹配 {c.matches}
       {c.records.map((r,i)=><div key={i}>{r}</div>)}</div>)}
     </div>)}
     {!result.done&&<button className="btn primary" disabled={busy||!result.token} onClick={()=>run(false,true)}>确认合并 32 组并保留 5 组</button>}
   </>}
 </div>;
}
export default function PairReview(){
 const {go}=useSite();
 const [data,setData]=useState<Data>(),[pos,select]=useState(0),[saving,setSaving]=useState(false),[error,fail]=useState(""),[token,load]=useState(0);
 const [last,saved]=useState<number>();
 useEffect(()=>{
   const ctl=new AbortController();
   fail("");setData(undefined);
   getDirectory<Data>("review37",{},ctl.signal).then(d=>{
     if(ctl.signal.aborted)return;
     setData(d);
     const next=d.pairs.findIndex(p=>!d.answers[p.key]);
     select(next<0?d.pairs.length:next);
   }).catch(e=>{if(!ctl.signal.aborted)fail(e.message)});
   return ()=>ctl.abort();
 },[token]);
 const pairs=data?.pairs||[],answers=data?.answers||{},n=pairs.length,current=pairs[pos];
 const count=(answer?:Choice)=>pairs.filter(p=>answers[p.key]===answer).length;
 const left=count();
 const jump=(i:number)=>{if(!saving)select(i)};
 async function decide(choice:Choice|""){
   if(!data||saving||!current||error)return;
   setSaving(true);
   try{
     const result=await postDirectory("review37",{key:current.key,choice,version:data.version});
     setData({...data,...result});saved(pos);
     if(choice){
       const next=pairs.findIndex((p,i)=>i>pos&&!result.answers[p.key]);
       const first=pairs.findIndex(p=>!result.answers[p.key]);
       select(next>=0?next:first>=0?first:n);
     }
   }catch(e){fail((e as Error).message)}finally{setSaving(false)}
 }
 return <div className="pair-review">
   <PageHead title="同邮箱姓名核对" count={n?"已核对 "+(n-left)+" / "+n+" 组":"核对清单"}
    actions={<button className="btn" disabled={saving} onClick={()=>go("professors")}>返回教授库</button>}/>
   {error&&<p role="alert">{error} <button className="btn" onClick={()=>load(t=>t+1)}>重新加载</button></p>}
   {!data&&!error&&<p role="status">正在读取核对进度…</p>}
   {data&&<><Resolution/><div className="panel pr-review">
    <div className="pr-line"><span>2026 年 12 月 31 日快照 · 选择后自动保存到当前账号，不会合并档案。</span>
     <span aria-live="polite">{saving?"正在保存…":last!==undefined?"第 "+(last+1)+" 组已保存":""}</span></div>
    <progress value={n-left} max={n} aria-label="核对进度"/>
    {current?<><div className="pr-head"><div><strong>第 {pos+1} 组 · {current.school}</strong>
      <div className="pr-mail">{current.email}</div></div>
      <div className="pr-tags"><span>{kinds[current.kind]}</span>{current.together&&<span>原表同一工作表中均有记录</span>}</div></div>
      <div className="pr-grid">{current.cards.map((c,i)=><Evidence key={i} c={c} index={i} other={current.cards[1-i]}/>)}</div>
      <div className="pr-decide"><b>两份档案是同一位教授吗？</b>
       {options.map(k=><button key={k} className="btn" disabled={saving||!!error} aria-pressed={answers[current.key]===k} onClick={()=>decide(k)}>
       {answers[current.key]===k&&<Check size={16}/>}{labels[k]}</button>)}
       {answers[current.key]&&<button className="pr-clear" disabled={saving||!!error} onClick={()=>decide("")}>撤回本组选择</button>}
      </div>
    </>:<div className="pr-done"><h2>{left?"核对进度":"已核对全部 "+n+" 组"}</h2>
      <p>{options.map(k=>labels[k]+" "+count(k)+" 组").join("　·　")}　·　未核对 {left} 组</p>
      <p>可以点击下方任一组，重新查看或修改选择。此处仅显示原始判断，实际合并结果请在上方回读。</p>
      {left>0&&<button className="btn primary" onClick={()=>jump(pairs.findIndex(p=>!answers[p.key]))}>继续核对</button>}
      {count("unsure")>0&&<button className="btn" onClick={()=>jump(pairs.findIndex(p=>answers[p.key]==="unsure"))}>查看暂不确定的组</button>}
    </div>}
    <div className="pr-nav"><button className="btn" disabled={saving||!pos} onClick={()=>jump(pos-1)}><ChevronLeft size={16}/>上一组</button>
      <span>{current&&answers[current.key]?"已选 "+labels[answers[current.key]]:"还剩 "+left+" 组"}</span>
      <button className="btn" disabled={saving||!current} onClick={()=>jump(pos+1)}>{pos===n-1?"查看汇总":"下一组"}<ChevronRight size={16}/></button></div>
    </div>
    <details className="panel pr-index" open={!current}>
      <summary>全部 {n} 组　·　{options.map(k=>labels[k]+" "+count(k)).join("　")}</summary>
      {pairs.map((p,i)=><button key={p.key} aria-current={pos===i?"true":undefined} disabled={saving} onClick={()=>{jump(i);document.querySelector(".pair-review")?.scrollIntoView({block:"start"})}}>
       <span>{String(i+1).padStart(2,"0")}</span><span>{p.school}</span><b>{p.cards[0].name} / {p.cards[1].name}</b><span>{labels[answers[p.key]]||"未核对"}</span></button>)}
    </details></>}
 </div>;
}
