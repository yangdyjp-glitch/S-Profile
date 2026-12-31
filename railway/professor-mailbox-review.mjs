import {compact,digest} from "./professor-ai.mjs";
import {address,groupBox,inspect,institution,personKey} from "./professor-address.mjs";
import {official} from "./professor-publication.mjs";
import {change,directory,snapshot,requireValue as check} from "./professor-store.mjs";
import {sortCatalog} from "./professor-pages.mjs";
import {campus,webDomain} from "./university-cohort.mjs";

const base="pair-review:20261231:37:v1",batch=base+":mail5";
const read=async(db,key)=>JSON.parse((await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(key).first())?.data||"null");
const office=/(?:^|[-_.])(?:kyou?mu|jimu|gakusei|gakumu|admiss\w*|office|secretar\w*|nyu[us]\w*|soum[u]?|apply|inquir\w*|support|info|contact|admin|desk|koho|uket[s]uke)(?:[-_.+]|$)/i;
const role=/事務局|事務室|事务局|教務|教务|学務|入試係|招生办|秘书|秘書|代发|代表窓口|共用邮箱|共有メール/u;
const lab=/(?:^|[-_.])(?:labs?|laboratory|kenkyu|group|team|seminar|zemi|k[o]uza)(?:[-_.+]|$)|lab$/i;
const alias=s=>String(s||"").normalize("NFKC").replace(/[\s·・,，.]/gu,"").toLowerCase();
function sameSheet(rows){
  const bySheet=new Map();
  for(const {sources,profile} of rows)for(const s of sources){
    if(s.removed||s.unavailable)continue;
    for(const [,f,h] of [[s.id,s.file,s.sheet],...(s.copies||[])]){
      const k=JSON.stringify([f,h]);
      if(bySheet.has(k)&&bySheet.get(k)!==profile.id)return true;
      bySheet.set(k,profile.id);
    }
  }
  return false;
}
function evidence(rows,state){
  const refs=new Map(),names=new Map(),flags=new Set();
  for(const {profile:p,sources} of rows){
    const list=sources.filter(s=>!s.removed&&!s.unavailable);
    for(const s of [p,...list]){
      if(role.test([s.name,s.title,s.note].join(" ")))flags.add("教务或代发字样");
      const n=alias(s.name);
      if(n&&n.length>1&&personKey(s.name)){
        if(names.has(n)&&names.get(n)!==p.id)flags.add("来源姓名重合");
        names.set(n,p.id);
      }
    }
    for(const url of [state.people.get(p.id)?.academicReview?.url,...list.flatMap(s=>[s.reference,s.reviewUrl,s.lab])]){
      if(!url)continue;
      const id=String(url).match(/(?:nrid\.nii\.ac\.jp\/(?:ja|en)\/nrid\/10000|kaken\.nii\.ac\.jp\/(?:ja|en)\/search\/\?qm=)(\d{8})\b/i)?.[1];
      if(id){
        if(refs.has(id)&&refs.get(id)!==p.id)flags.add("科研编号重合");
        refs.set(id,p.id);
      }
    }
  }
  if(refs.size>1)flags.add("多个科研编号");
  if(sameSheet(rows))flags.add("原表同页");
  const links=new Set(rows.map(({profile:p})=>state.people.get(p.id)?.academicReview?.url).filter(Boolean));
  if(links.size>1)flags.add("多个校方页面");
  if(rows.length>=3)flags.add("三人及以上");
  const domain=campus(rows[0].profile.email);
  if(domain&&rows.some(({profile:p})=>{
    const d=webDomain(state.people.get(p.id)?.academicReview?.url);
    return d&&d!==domain&&![d,domain].every(x=>["isct.ac.jp","titech.ac.jp"].includes(x));
  }))flags.add("邮箱与校方域名不同");
  return [...flags];
}
export function auditMailboxes(state,store){
  const {stats,duplicates}=inspect(state,store);
  const counts={},signals={};
  const groups=duplicates.map(({rows,reason})=>{
    const mail=address(rows[0].profile.email),local=mail.split("@")[0];
    const flags=evidence(rows,state);
    const type=office.test(local)||flags.includes("教务或代发字样")?"教务或对外窗口":
      lab.test(local)?"研究室或团队":groupBox(mail)?"其他职能邮箱":
      reason==="school"?"学校冲突":flags.includes("科研编号重合")||flags.includes("来源姓名重合")?"身份线索重合":
      flags.includes("邮箱与校方域名不同")?"域名冲突":rows.length>=3?"多人共用待查":
      reason==="crossScript"?"跨文字姓名":reason==="unknown"?"姓名不完整":"姓名不同";
    const t=counts[type]??={groups:0,profiles:0};t.groups++;t.profiles+=rows.length;
    for(const flag of flags)signals[flag]=(signals[flag]||0)+1;
    const people=rows.map(({profile:p})=>({school:p.school,name:p.name,faculty:p.faculty,
      formal:official(state.people.get(p.id)),link:state.people.get(p.id)?.academicReview?.url||""}));
    return {mail,flags,type,people};
  }).sort((a,b)=>a.mail.localeCompare(b.mail));
  return {stats,counts,signals,groups};
}
export function propose(state,store,pairs,names,values){
  const current=directory(state,store).map(x=>x.profile),byId=new Map(current.map(p=>[p.id,p]));
  const mailEvents=store.professorEvidence();
  const corrections=[];
  const people=new Map(state.people);
  for(let j=0;j<5;j++){
    const i=j+27,pair=pairs[i],original=address(pair.email);
    const [raw,url]=values[j],next=raw==="-"?"":address(raw);
    const guard=(ok,msg)=>check(ok,"第 "+(i+1)+" 组 · "+msg,409);
    guard(original&&pair.ids.length===2&&pair.ids.every((id,k)=>{
      const p=byId.get(id);
      return p&&address(p.email)===original&&compact(p.name)===compact(pair.cards[k].name)&&compact(p.school)===compact(pair.cards[k].school);
    }),"姓名、学校或邮箱已变化");
    const owners=pair.ids.filter(id=>compact(byId.get(id).name)===compact(names[i]));
    guard(owners.length===1&&((!!next&&j<4)||(!next&&j===4)),"邮箱归属有变化");
    const id=pair.ids.find(id=>id!==owners[0]),p=byId.get(id),person=state.people.get(id);
    guard(!person.manual&&!person.verified&&!person.mailIdentity&&!person.mailFields&&!person.mailEvents?.length&&
      !person.addressCorrection&&!Object.keys(person.edits||{}).length,"存在独立修改");
    guard(!mailEvents.some(m=>address(m.address||m.email)===original)&&
      ![...state.choices.values()].some(c=>c.ids.includes(id)),"已有关联邮件或待发记录");
    const sources=[...state.sources.values()].filter(s=>s.professor===id);
    guard(sources.length&&sources.every(s=>s.historical&&!s.removed&&!state.files.get(s.file)?.issue&&address(s.email)===original),"原表来源变化");
    const ownersOfNew=next?current.filter(x=>address(x.email)===next):[];
    const same=ownersOfNew.length===1&&institution(ownersOfNew[0])===institution(p)&&personKey(p.name)&&personKey(ownersOfNew[0].name)===personKey(p.name);
    const conflict=ownersOfNew.length>0&&!same;
    const edits={email:next};
    if(!next&&!["暂停联系","停止联系"].includes(p.status))edits.status="待核实";
    corrections.push({number:i+1,id,name:p.name,from:p.email,to:next,owner:byId.get(owners[0]).name,url,conflict,
      matches:ownersOfNew.map(x=>[x.school,x.name].join(" "))});
    if(!conflict)people.set(id,{...person,edits,addressCorrection:{batch,number:i+1,original:p.email,url,at:Date.now(),value:next}});
  }
  return {corrections,people};
}
const priority=["可联系","待核实","暂停联系","停止联系"];
function verify(before,after,store,corrections){
  const a=new Map(directory(before,store).map(x=>[x.profile.id,x.profile]));
  const b=new Map(directory(after,store).map(x=>[x.profile.id,x.profile]));
  const ids=new Set(corrections.filter(c=>!c.conflict).map(c=>c.id));
  check(a.size===b.size&&ids.size===corrections.filter(c=>!c.conflict).length,"档案数异常",409);
  for(const [id,p] of a){
    const q=b.get(id);
    if(!ids.has(id)){check(q&&q.email===p.email,"其他档案变化",409);continue}
    const c=corrections.find(r=>r.id===id);
    check(q&&q.name===p.name&&q.school===p.school&&q.email===c.to&&priority.indexOf(q.status)>=priority.indexOf(p.status)&&
      q.contacts===p.contacts&&q.replies===p.replies,"邮箱或联系状态异常",409);
  }
}
export async function mailboxRequest(db,store,actor,input,get){
  check(actor?.role==="admin"&&actor.id,"需要管理员权限",403);
  const state=sortCatalog(await snapshot(db));
  const saved=await read(db,batch);
  if(get||saved){
    const corrections=saved?.corrections||[];
    const verified=corrections.filter(c=>!c.conflict&&state.people.get(c.id)?.addressCorrection?.batch===batch&&state.people.get(c.id)?.edits?.email===c.to).length;
    return {done:!!saved,verified,corrections,audit:auditMailboxes(state,store)};
  }
  const values=String(input.list||"").trim().split(/\r?\n/).map(s=>s.trim().split(/\s+/));
  check(digest(values)==="2448b29a18fa2a7692b832da6dc651eb089fcc3f9f1fd60965433bf2472e4a8c","地址或来源与本次核查名单不符");
  const snapshot37=await read(db,base),receipt=await read(db,base+":resolved32");
  check(snapshot37&&receipt,"请先完成原批次回读",409);
  const {corrections,people}=propose(state,store,snapshot37.pairs,receipt.counts.names,values);
  const work={...state,people};
  verify(state,work,store,corrections);
  const token=digest([state.seq,corrections]);
  if(!input.commit)return {corrections,token,audit:auditMailboxes(work,store)};
  check(token===input.commit&&corrections.some(c=>!c.conflict),"资料已变化，请重新预览",409);
  const marker=db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?)").bind(batch,Date.now(),JSON.stringify({corrections}));
  await change(db,{...state},{actor:actor.id,action:"教授邮箱归属纠正",reason:"校方公示与原表方向交叉核实，保留全部原始来源",batch,extra:[marker]},s=>{s.people=people});
  const after=sortCatalog(await snapshot(db));
  verify(state,after,store,corrections);
  return {done:true,verified:corrections.filter(c=>!c.conflict).length,corrections,audit:auditMailboxes(after,store)};
}
