"use client";
import {useState} from "react";
import {getDirectory,postDirectory} from "./professor-recommend";

type Entry={school:string;name:string;email:string;type:string;faculty:string;title:string;lab:string;page:string;ids:string[];field:string;guard:string[]};
type Pair={no:number;key:string;flags:string[];reason:string;a:Entry;b:Entry};
type Audit={counts:Record<string,number>;pairs:Pair[];mailGroups:{address:string;people:string[][]}[];cross:string[][][]};
type Result={token?:string;done:boolean;events:{name:string;alias:string;school:string;mail:string;other:string;pending?:boolean;priorMail?:string}[];
  after:{formal:number;active:number};moved:number};
const action="formalDuplicateAudit";
function Profile({side,p}:{side:string;p:Entry}){
 return <div><b>{side}　{p.name}</b>　{p.school}　{p.faculty}　{p.title}　{p.email||"无邮箱"}　{p.field} {p.ids.join(" / ")}
  {/^https?:\/\//i.test(p.page)&&<a target="_blank" rel="noreferrer" href={p.page}> 个人资料 ↗</a>}
  {/^https?:\/\//i.test(p.lab)&&<a target="_blank" rel="noreferrer" href={p.lab}> 研究室 ↗</a>}
  {p.guard.length>0&&<small>　保护项 {p.guard.join("、")}</small>}</div>;
}
export default function FormalDedup(){
 const [audit,set]=useState<Audit>(),[res,result]=useState<Result>(),[error,fail]=useState(""),[busy,lock]=useState(false),
 [lines,input]=useState(""),[q,search]=useState("");
 async function run(mode:"scan"|"initial"|"receipt"|"preview"|"commit"){
  if(busy)return;
  lock(true);fail("");
  try{
   if(mode==="scan"){set(await getDirectory<Audit>(action));input("");result(undefined);search("");return}
   if(mode==="receipt"||mode==="initial"){result(await getDirectory<Result>(action,{receipt:mode==="initial"?"1":"2"}));return}
   const decisions=lines.trim().split(/\n/).map(line=>{
     const m=/^(#[a-f0-9]{16}|\d+)\s*([AB])(?:\s+(https:\/\/\S+))?(?:\s+mail=(\S+))?(?:\s+lab=(https:\/\/\S+))?(?:\s+name=(.+))?$/i.exec(line.trim());
     const pair=m&&(m[1].startsWith("#")?audit?.pairs.find(x=>x.key===m[1].slice(1)):audit?.pairs[Number(m[1])-1]);
     if(!m||!pair)throw Error("每行输入编号及保留侧，如 12A，必要时附来源链接");
     return {key:pair.key,side:m[2].toUpperCase(),proof:m[3]||"",mail:m[4]||"",labProof:m[5]||"",name:m[6]||""};
   });
   const r=await postDirectory(action,{decisions,commit:mode==="commit"?res?.token:undefined}) as Result;
   result(r);
   if(r.done){set(undefined);input("")}
  }catch(e){fail((e as Error).message);result(undefined)}finally{lock(false)}
 }
 const n=audit?.counts;
 return <section className="panel" style={{padding:18,marginBottom:14,overflowWrap:"anywhere"}}>
  <b>正式教授库查重　</b>
  <button className="btn" disabled={busy} onClick={()=>run("scan")}>扫描正式库</button>{" "}
  <button className="btn" disabled={busy} onClick={()=>run("initial")}>回读首批归并</button>{" "}
  <button className="btn" disabled={busy} onClick={()=>run("receipt")}>回读追加归并</button>
  {busy&&<p role="status">正在核对任教资料、邮箱和历史关联…</p>}
  {error&&<p role="alert">{error}</p>}
  {audit&&n&&<>
   <p>正式库 {n.formal} 份 · 个人邮箱 {n.personal} · 其他邮箱 {n.other} · 无邮箱 {n.missing} · 同邮箱 {n.mailGroups} 组 / {n.mailRows} 份 · 同校同名 {n.schoolGroups} 组 · 同校同名异址 {n.differentMail} 组 · 跨校同名 {n.crossSchool} 组</p>
   <p>候选 {n.candidates} 对，涉及 {n.involved} 份，限制归并 {n.protected} 对。编号只对本次扫描有效。共用地址与跨校同名仅作线索。</p>
   <button className="btn" onClick={()=>{
    const url=URL.createObjectURL(new Blob([JSON.stringify(audit)],{type:"application/json"}));
    const link=document.createElement("a");link.href=url;link.download="formal-duplicate-audit.json";link.click();
    setTimeout(()=>URL.revokeObjectURL(url),30000);
   }}>导出查重明细</button>
   <details><summary>核查数据与来源</summary>
    <pre style={{whiteSpace:"pre-wrap",maxHeight:320,overflow:"auto"}}>{JSON.stringify(audit)}</pre>
   </details>
   <details><summary>逐对查看档案</summary><input aria-label="查找候选档案" value={q} onChange={e=>search(e.target.value)}/>
   {audit.pairs.filter(pair=>!q||JSON.stringify(pair).toLowerCase().includes(q.toLowerCase())).map(pair=>
    <article key={pair.key} style={{borderTop:"1px solid #ddd",padding:"10px 0"}}>
     <strong>{pair.no}　#{pair.key}　{pair.flags.join(" · ")}　{pair.reason}</strong>
     <Profile side="A" p={pair.a}/><Profile side="B" p={pair.b}/>
    </article>)}</details>
   {!res?.done&&<>
   <p>只填写已确认的同一人。每行如 12A 表示保留第 12 对的 A 档，空格后可附公开核实链接。也可用 #加明细中的 key 代替编号。需要同时纠正主档时在链接后按顺序附 mail=邮箱、lab=研究室成员页 或 name=姓名。归档后保留原始来源，受保护的记录不得归档。</p>
   <textarea rows={3} aria-label="正式库归并清单" style={{width:"100%"}} disabled={busy} value={lines} onChange={e=>{input(e.target.value);result(undefined)}}/>
   <button className="btn" disabled={busy||!lines.trim()} onClick={()=>run("preview")}>预览正式库归并</button></>}
  </>}
  {res&&<><h3>{res.done?"已回读正式库归并":"正式库归并预览"}</h3>
   <p>归档 {res.events.length} 份（含待核实库 {res.events.filter(e=>e.pending).length} 份） · 迁移来源 {res.moved} 条 · 正式库 {res.after.formal} 份 · 全库 {res.after.active} 份</p>
   {res.events.map((e,i)=><p key={i}>{e.pending?"【待核实库】":""}{e.school}　{e.alias} {e.other} → {e.name} {e.mail}{e.priorMail&&e.priorMail!==e.mail&&"（原主档 "+e.priorMail+"）"}</p>)}
   {res.token&&<button className="btn" disabled={busy} onClick={()=>run("commit")}>按预览归并正式库</button>}</>}
 </section>;
}
