"use client";
import {useEffect,useState} from "react";
import {ArrowUpRight,Check,ChevronLeft,ChevronRight} from "lucide-react";
import {getDirectory,postDirectory} from "./professor-recommend";
import FormalDedup from "./formal-dedup";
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
type VariantReport={token?:string;done:boolean;before:number;active:number;archived:number;remaining:number;extra:number;
 groups:number;whole:number;sources:number;choices:number;redirects:number;formal:number;formalRemoved:number;held:number[];
 items:{n:number;names:string[];name:string;kept:number}[]};
type IdentityResult={token?:string;done?:boolean;active:number;formal:number;archived:number;remaining:number;extra:number;bad:number;invalid:number;
  moved:number;lists:number;events:{n:number;kind:string;name:string;alias:string;school:string;old:string;next:string;url:string}[];
  held:unknown[];unresolved:unknown[]};
type RosterResult=Omit<IdentityResult,"unresolved"|"bad"|"lists">&{filled:number;hints:unknown[]}
type SharedResult=Omit<RosterResult,"filled"|"hints">&{withdrawn:number};
function ContactReview({individual=false,overlap=false}:{individual?:boolean;overlap?:boolean}){
 const action=overlap?"reviewOccupiedIndividuals":individual?"reviewIndividualAddresses":"reviewFacultyContacts";
 const title=overlap?"同人归并":individual?"逐人邮箱复核":"名录更正";
 const [list,write]=useState(""),[r,set]=useState<SharedResult>(),[busy,lock]=useState(false),[error,fail]=useState("");
 async function run(mode:"read"|"preview"|"commit"){
   if(busy||mode==="commit"&&!r?.token)return;
   lock(true);fail("");
   try{
     set(mode==="read"?await getDirectory<SharedResult>(action):await postDirectory(action,{list,commit:mode==="commit"?r?.token:undefined}));
   }catch(e){fail((e as Error).message);set(undefined)}finally{lock(false)}
 }
 return <div className="panel" style={{padding:18,marginBottom:14,overflowWrap:"anywhere"}}>
   <b>{individual?title:"校方名录更正"}　</b><button className="btn" disabled={busy} onClick={()=>run("read")}>回读{title}</button>
   {error&&<p role="alert">{error}</p>}
   {busy&&<p role="status">正在逐人核对姓名、地址与来源…</p>}
   {!r?.done&&<>
     {individual&&<label>{overlap?"选择归并复核文件":"选择逐人复核文件"}<input type="file" accept=".json" disabled={busy} onChange={async e=>{
       const file=e.target.files?.[0];set(undefined);write("");fail("");
       if(!file)return;
       if(file.size>65536){fail("文件过大");return}
       lock(true);
       try{write(await file.text())}catch{fail("文件读取失败")}finally{lock(false)}
     }}/></label>}
     <textarea aria-label={overlap?"归并复核清单":individual?"逐人复核清单":"校方名录复核清单"} rows={2} style={{width:"100%"}} disabled={busy} value={list} onChange={e=>{write(e.target.value);set(undefined)}}/>
     <button className="btn" disabled={busy||!list.trim()} onClick={()=>run("preview")}>预览{title}</button></>}
   {r&&<><h3>{r.done?"已回读"+title:title+"预览"}</h3>
    <p>档案 {r.active} · 有任教复核记录 {r.formal} · 同邮箱 {r.remaining} 组 / {r.remaining+r.extra} 份 · 缺邮箱 {r.invalid}</p>
    <p>未处理项 {JSON.stringify(r.held)}</p>
    <details open={!r.done}><summary>{title}清单 {r.events.length}</summary>
     {r.events.map((e,i)=><p key={i}>{e.n} {e.kind} {e.school} {e.name} {e.alias} {e.old||"空缺"} → {e.next} {individual&&e.url&&<a href={e.url} target="_blank" rel="noreferrer">查看署名依据</a>}</p>)}</details>
    {r.token&&r.events.length>0&&<button className="btn" disabled={busy} onClick={()=>run("commit")}>按预览执行{title}</button>}</>}
 </div>
}
function SharedReview(){
 const [list,write]=useState(""),[r,set]=useState<SharedResult>(),[busy,lock]=useState(false),[error,fail]=useState("");
 async function run(mode:"read"|"preview"|"commit"){
   if(busy||mode==="commit"&&!r?.token)return;
   lock(true);fail("");
   try{
     set(mode==="read"?await getDirectory<SharedResult>("reviewShared"):await postDirectory("reviewShared",{list,commit:mode==="commit"?r?.token:undefined}));
   }catch(e){fail((e as Error).message);set(undefined)}finally{lock(false)}
 }
 return <div className="panel" style={{padding:18,marginBottom:14,overflowWrap:"anywhere"}}>
   <b>多人共用邮箱复核　</b><button className="btn" disabled={busy} onClick={()=>run("read")}>回读共用邮箱复核</button>
   {error&&<p role="alert">{error}</p>}
   {busy&&<p role="status">正在逐人核对姓名、地址与来源…</p>}
   {!r?.done&&<><textarea aria-label="共用邮箱核查清单" rows={2} style={{width:"100%"}} disabled={busy} value={list} onChange={e=>{write(e.target.value);set(undefined)}}/>
     <button className="btn" disabled={busy||!list.trim()} onClick={()=>run("preview")}>预览共用邮箱复核</button></>}
   {r&&<><h3>{r.done?"已回读共用邮箱复核":"共用邮箱复核预览"}</h3>
    <p>档案 {r.active} · 正式 {r.formal} · 归档 {r.archived} · 同邮箱 {r.remaining} 组 / {r.remaining+r.extra} 份 · 转出正式 {r.withdrawn} · 缺邮箱 {r.invalid} · 来源迁移 {r.moved}</p>
    <p>未处理项 {JSON.stringify(r.held)}</p>
    <details open={!r.done}><summary>共用邮箱处理清单 {r.events.length}</summary>
     {r.events.map((e,i)=><p key={i}>{e.n} {e.kind} {e.school} {e.name} {e.alias} {e.old||"空缺"} → {e.next}</p>)}</details>
    {r.token&&<button className="btn" disabled={busy} onClick={()=>run("commit")}>按预览执行共用邮箱复核</button>}</>}
 </div>
}
function RosterReview(){
 const [list,write]=useState(""),[r,set]=useState<RosterResult>(),[busy,lock]=useState(false),[error,fail]=useState("");
 async function run(mode:"read"|"preview"|"commit"){
   if(busy||mode==="commit"&&!r?.token)return;
   lock(true);fail("");
   try{
     set(mode==="read"?await getDirectory<RosterResult>("reviewRoster"):await postDirectory("reviewRoster",{list,commit:mode==="commit"?r?.token:undefined}));
   }catch(e){fail((e as Error).message);set(undefined)}finally{lock(false)}
 }
 return <div className="panel" style={{padding:18,marginBottom:14,overflowWrap:"anywhere"}}>
   <b>同邮箱错位与缺失地址　</b><button className="btn" disabled={busy} onClick={()=>run("read")}>回读邮箱补录</button>
   {error&&<p role="alert">{error}</p>}
   {busy&&<p role="status">正在逐人核对姓名、地址与来源…</p>}
   {!r?.done&&<><textarea aria-label="已查证地址" rows={2} style={{width:"100%"}} disabled={busy} value={list} onChange={e=>{write(e.target.value);set(undefined)}}/>
     <button className="btn" disabled={busy||!list.trim()} onClick={()=>run("preview")}>预览邮箱补录</button></>}
   {r&&<><h3>{r.done?"已回读邮箱补录":"邮箱补录预览"}</h3>
    <p>档案 {r.active} · 正式 {r.formal} · 归档 {r.archived} · 同邮箱 {r.remaining} 组 / {r.remaining+r.extra} 份 · 补录 {r.filled} · 缺邮箱 {r.invalid} · 来源迁移 {r.moved}</p>
    <p>保护或冲突 {JSON.stringify(r.held)}</p>
    <p>仍待补录及校内同名线索 {JSON.stringify(r.hints)}</p>
    <details open={!r.done}><summary>地址处理清单 {r.events.length}</summary>
     {r.events.map((e,i)=><p key={i}>{e.n} {e.kind} {e.school} {e.name} {e.alias} {e.old||"空缺"} → {e.next}</p>)}</details>
    {r.token&&<button className="btn" disabled={busy} onClick={()=>run("commit")}>按预览执行邮箱补录和归并</button>}</>}
 </div>
}
function Identities(){
 const [list,write]=useState(""),[r,set]=useState<IdentityResult>(),[busy,lock]=useState(false),[error,fail]=useState("");
 async function run(mode:"read"|"preview"|"commit"){
   if(busy||mode==="commit"&&!r?.token)return;
   lock(true);fail("");
   try{
     set(mode==="read"?await getDirectory<IdentityResult>("reviewCells"):await postDirectory("reviewCells",{list,commit:mode==="commit"?r?.token:undefined}));
   }catch(e){fail((e as Error).message);set(undefined)}finally{lock(false)}
 }
 return <div className="panel" style={{padding:18,marginBottom:14,overflowWrap:"anywhere"}}>
   <b>原表与跨校身份复核　</b><button className="btn" disabled={busy} onClick={()=>run("read")}>回读身份复核</button>
   {error&&<p role="alert">{error}</p>}
   {busy&&<p role="status">正在核对来源及档案关联…</p>}
   {!r?.done&&<><textarea aria-label="校方核对清单" rows={2} style={{width:"100%"}} disabled={busy} value={list} onChange={e=>{write(e.target.value);set(undefined)}}/>
     <button className="btn" disabled={busy||!list.trim()} onClick={()=>run("preview")}>预览身份复核</button></>}
   {r&&<><h3>{r.done?"已回读身份复核":"身份复核预览"}</h3>
    <p>档案 {r.active} · 正式 {r.formal} · 归档 {r.archived} · 同邮箱 {r.remaining} 组 / {r.remaining+r.extra} 份 · 缺邮箱 {r.invalid} · 异常姓名 {r.bad} · 来源迁移 {r.moved} · 收藏 {r.lists}</p>
    <p>已保护 {JSON.stringify(r.held)}</p>
    <details open={!r.done}><summary>原表待查 {r.unresolved.length}</summary>{r.unresolved.map((x,i)=><p key={i}>{JSON.stringify(x)}</p>)}</details>
    <details open={!r.done}><summary>处理清单 {r.events.length}</summary>{r.events.map((e,i)=><p key={i}>{e.n} {e.kind} {e.school} {e.name} {e.alias} {e.old} → {e.next||"待核实"} {e.url&&<a href={e.url} target="_blank" rel="noreferrer">来源</a>}</p>)}</details>
    {r.token&&<button className="btn" disabled={busy} onClick={()=>run("commit")}>按预览执行身份复核并回读</button>}</>}
 </div>
}
function Variants(){
 const [list,write]=useState(""),[r,set]=useState<VariantReport>(),[busy,lock]=useState(false),[error,fail]=useState("");
 async function run(mode:"read"|"preview"|"commit"){
   if(busy||mode==="commit"&&!r?.token)return;
   lock(true);fail("");
   try{
     const v=mode==="read"?await getDirectory<VariantReport>("reviewVariants"):await postDirectory("reviewVariants",{list,commit:mode==="commit"?r?.token:undefined});
     set(v);
   }catch(e){fail((e as Error).message);set(undefined)}finally{lock(false)}
 }
 return <div className="panel" style={{padding:18,marginBottom:14,overflowWrap:"anywhere"}}>
   <b>同校姓名变体　</b><button className="btn" disabled={busy} onClick={()=>run("read")}>回读姓名归并</button>
   {error&&<p role="alert">{error}</p>}
   {busy&&<p role="status">正在验证来源与联系状态…</p>}
   {!r?.done&&<details><summary>导入已复核的同校姓名对照</summary>
     <textarea aria-label="姓名对照数据" rows={3} style={{width:"100%"}} disabled={busy} value={list} onChange={e=>{write(e.target.value);set(undefined)}}/>
     <button className="btn" disabled={busy||!list.trim()} onClick={()=>run("preview")}>预览姓名归并</button>
   </details>}
   {r&&<>
     <h3>{r.done?"姓名归并已回读":"姓名归并预览 · 尚未写入"}</h3>
     <p>处理 {r.groups} 组，归档 {r.archived} 份，档案 {r.before} → {r.active}，其中正式 {r.formal} 份（减少 {r.formalRemoved} 份）。消除 {r.whole} 组邮箱冲突，剩余 {r.remaining} 组，涉及 {r.remaining+r.extra} 份。</p>
     <p>迁移来源 {r.sources} 条，学生收藏调整 {r.choices} 条，历史指向调整 {r.redirects} 条。因数据保护跳过 {r.held.length} 组 {r.held.join("、")}</p>
     <details open={!r.done}><summary>查看逐组对照 · 仅归并列出的姓名</summary>
       {r.items.map(x=><div key={x.n}>{x.n} · {x.names.join(" / ")} → <strong>{x.name}</strong>{x.kept?"　保留其他 "+x.kept+" 份":""}</div>)}
     </details>
     {r.token&&<button className="btn primary" disabled={busy} onClick={()=>run("commit")}>按预览归并同校姓名并保留来源</button>}
   </>}
 </div>;
}
type MailGroup={mail:string;type:string;flags:string[];people:{school:string;name:string;faculty:string;formal:boolean;link:string}[]};
type MailResult={token?:string;done?:boolean;verified?:number;corrections:{number:number;name:string;owner:string;from:string;to:string;url:string;conflict:boolean;matches:string[]}[];
 audit:{stats:{groups:number;active:number;formal:number;invalid:number};counts:Record<string,{groups:number;profiles:number}>;signals:Record<string,number>;groups:MailGroup[]}};
function Mailboxes(){
 const [list,write]=useState(""),[report,set]=useState<MailResult>(),[busy,lock]=useState(false),[error,fail]=useState(""),[kind,choose]=useState(""),[q,search]=useState("");
 async function run(mode:"read"|"preview"|"commit"){
   if(busy||mode==="commit"&&!report?.token)return;
   lock(true);fail("");
   try{
     const data=mode==="read"?await getDirectory<MailResult>("mailboxReview"):await postDirectory("mailboxReview",{list,commit:mode==="commit"?report?.token:undefined});
     set(data);choose("");search("");
   }catch(e){fail((e as Error).message);set(undefined)}finally{lock(false)}
 }
 const a=report?.audit,groups=a?.groups.filter(g=>(!kind||kind===g.type)&&(!q||[g.mail,...g.flags,...g.people.flatMap(x=>[x.name,x.school,x.faculty])].join("").toLowerCase().replace(/\s/g,"").includes(q.toLowerCase().replace(/\s/g,""))))||[];
 return <section className="panel" style={{padding:18,marginBottom:14,overflowWrap:"anywhere"}}>
   <b>全库同邮箱核查　</b><button className="btn" disabled={busy} onClick={()=>run("read")}>读取同邮箱分组</button>
   {busy&&<p role="status">正在核对全库来源…</p>}
   {error&&<p role="alert">{error}</p>}
   {!report?.done&&<details><summary>核对第 28–32 组邮箱</summary>
     <p>每行填写查实的邮箱及校方链接，用空格分开。没有可用邮箱时用短横线占位，保留原始表格。</p>
     <textarea aria-label="已查实邮箱及来源" rows={5} style={{width:"100%"}} disabled={busy} value={list} onChange={e=>{write(e.target.value);set(undefined)}}/>
     <button className="btn" disabled={busy||!list.trim()} onClick={()=>run("preview")}>预览邮箱纠正</button>
   </details>}
   {report&&a&&<>
     <h3>{report.done?"已回读 "+report.verified+" 条邮箱纠正记录":report.token?"邮箱纠正预览 · 尚未写入":"线上档案"}</h3>
     {report.corrections.map(c=><p key={c.number}>{c.number} · {c.name}　原邮箱 {c.from} 属于 {c.owner}　→　<strong>{c.conflict?"冲突，跳过":c.to||"撤下错配邮箱，待核实"}</strong>　<a target="_blank" rel="noreferrer" href={c.url}>依据</a>
       {c.matches.length>0&&"　已有档案 "+c.matches.join("、")}</p>)}
     {report.token&&<button className="btn primary" disabled={busy} onClick={()=>run("commit")}>写入预览中的邮箱变更，保留全部档案</button>}
     <p>在库 {a.stats.active} 份 · 正式 {a.stats.formal} 份 · 缺少有效邮箱 {a.stats.invalid} 份 · 同邮箱 {a.stats.groups} 组，涉及 {a.groups.reduce((n,g)=>n+g.people.length,0)} 份档案</p>
     <p>按每组最先匹配的线索归类，仅供核查。教务、团队等分类依据地址格式或原表字样，不会自动合并。</p>
     <div style={{display:"flex",gap:6,flexWrap:"wrap"}}><button className="btn" onClick={()=>choose("")}>全部分组</button>
       {Object.entries(a.counts).map(([k,v])=><button className="btn" aria-pressed={kind===k} key={k} onClick={()=>choose(k)}>{k} {v.groups}组 / {v.profiles}份</button>)}
     </div>
     <p>可重叠线索　{Object.entries(a.signals).map(([k,v])=>k+" "+v+" 组").join(" · ")}</p>
     <input aria-label="筛选邮箱分组" placeholder="姓名、学校、邮箱或线索" value={q} onChange={e=>search(e.target.value)}/>
     <details key={kind+q} open={!!kind||!!q}><summary>查看{kind||"全部"}明细（{groups.length} 组）</summary>
       {groups.map(g=><article key={g.mail} style={{borderTop:"1px solid #ddd",padding:"10px 0"}}>
         <b>{g.mail}</b>　{g.type}　{g.flags.join(" · ")}
         {g.people.map((p,i)=><div key={i}>{p.name} · {p.school} · {p.faculty||"研究科未知"} · {p.formal?"正式":"待核实"}
           {p.link&&/^https?:\/\//i.test(p.link)&&<a target="_blank" rel="noreferrer" href={p.link}> 校方核查页</a>}</div>)}
       </article>)}
     </details>
   </>}
 </section>;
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
       <b>第 {h.number} 组 · 原表 {h.mail} · 归属 {h.owner}</b>　{h.sameSheet?"原表同页":"原表未见同页"} · 可关联发信 {h.sent} 封，回信 {h.replies} 封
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
   {data&&<><FormalDedup/><ContactReview individual overlap/><ContactReview individual/><ContactReview/><SharedReview/><RosterReview/><Identities/><Variants/><Mailboxes/><Resolution/><div className="panel pr-review">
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
