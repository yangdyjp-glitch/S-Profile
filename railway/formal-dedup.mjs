import {Converter} from "opencc-js";
import {compact,digest} from "./professor-ai.mjs";
import {groupBox,address,cleanName,institution,personKey} from "./professor-address.mjs";
import {directory,change,snapshot,requireValue as check} from "./professor-store.mjs";
import {sortCatalog} from "./professor-pages.mjs";
import {listed} from "./professor-publication.mjs";
import {fields} from "./professor-records.mjs";
import {profileLink} from "./faculty-channel.mjs";
import {displayName} from "./professor-display-name.mjs";

const initial="formal-dedup-20270101-v1";
const kind="formal-dedup-20270101-v2";
const guard=(ok,t)=>check(ok,t,409);
let tw;
const alt=s=>(tw??=Converter({from:"tw",to:"cn"}))(s);
const common=s=>s.replace(/(\p{Script=Han})々/gu,"$1$1").replace(/𠮷/gu,"吉")
  .replace(/[神神]/gu,"神").replace(/德/gu,"徳").replace(/[塚塚]/gu,"塚").replace(/[羽羽]/gu,"羽");
const possible=s=>s.replace(/[齋齊斎斉斋齐]/gu,"齐").replace(/[島嶋嶌岛]/gu,"岛")
  .replace(/[冨富]/gu,"富").replace(/[舘館馆]/gu,"馆").replace(/[竜龍龙]/gu,"龙")
  .replace(/[濵浜濱滨]/gu,"滨").replace(/[榮栄荣]/gu,"荣").replace(/[峰峯]/gu,"峰")
  .replace(/[澤沢泽]/gu,"泽").replace(/[崎埼碕﨑]/gu,"崎").replace(/[桝枡]/gu,"枡")
  .replace(/[ヶケ]/gu,"ケ").replace(/[廣広广]/gu,"广").replace(/[斉齊齐]/gu,"齐");
const fold=v=>v.normalize("NFKD").replace(/[\p{M}.'’\-]/gu,"");
function nameKey(v){
  const key=personKey(v);
  if(!key)return "";
  if(/^\p{Script=Latin}/u.test(key))
    return cleanName(v).toLowerCase().split(/[\s,]+/).map(fold).sort().join("");
  return possible(alt(common(key)));
}
function canonical(raw){
  try{
    const u=new URL(raw);
    if(!["http:","https:"].includes(u.protocol)||u.username||u.password)return "";
    u.searchParams.sort();
    return u.host.toLowerCase().replace(/^www\./,"")+decodeURI(u.pathname).replace(/\/(?:index\.(?:s?html?|php))?$/i,"")+u.search;
  }catch{return ""}
}
const distinct=xs=>[...new Set(xs.filter(Boolean))];
const idOf=v=>String(v).match(/(?:nrid\.nii\.ac\.jp\/(?:ja\/|en\/)?nrid\/10000|kaken\.nii\.ac\.jp\/(?:ja\/|en\/)?search\/?\?qm=)(\d{8})\b/i)?.[1];
const Han=/^[\p{Script=Han}々]+$/u;
const similar=(a,b)=>a&&b&&a!==b&&Han.test(a)&&Han.test(b)&&a.length>=3&&
  (a.length===b.length?[...a].filter((c,i)=>c!==b[i]).length===1:
    Math.abs(a.length-b.length)===1&&(a.startsWith(b)||b.startsWith(a)||a.endsWith(b)||b.endsWith(a)));
const account=s=>s.replace(/\.[a-z]\d$/,"").split(/[._-]/).sort().join("");
function entry(row,state,choices){
  const p=row.profile,a=state.people.get(p.id),name=displayName(cleanName(p.name),row.sources).value||cleanName(p.name)||p.name;
  const urls=distinct([p.personalHomepage,p.reference,a.academicReview?.url,a.identityCheck?.url,
    ...row.sources.filter(s=>!s.removed&&!s.unavailable).map(s=>s.reference)]);
  const pages=distinct(urls.map(s=>{try{return canonical(profileLink(s))}catch{return ""}}));
  const ids=distinct(urls.map(idOf)),mail=address(p.publicEmail)||address(p.email),key=nameKey(p.name)||nameKey(name),local=mail.split("@")[0];
  const aliases=distinct([key,...[p.name,...row.sources.filter(s=>!s.removed&&!s.unavailable).map(s=>s.name)]
    .flatMap(v=>[nameKey(v),...Array.from(cleanName(v).matchAll(/\(([^()]{2,45})\)/gu),x=>nameKey(x[1]))])]);
  const reasons=[];
  if(p.publicEmail)reasons.push("公开个人邮箱");
  if(a.manual||a.verified||a.reviewDate||a.mailIdentity||a.mailFields)reasons.push("人工或直连档案");
  if(Object.keys(a.edits||{}).length||a.addressCorrection||a.variantReview||a.identityReview||
    a.rosterReview||a.sharedReview||a.facultyContact||a.formalMerge)reasons.push("既往编辑");
  if(p.contacts||p.replies||a.mailEvents?.length)reasons.push("联系记录");
  if(choices.has(p.id))reasons.push("已收藏");
  if(!["可联系","待核实"].includes(p.status)||p.emailState==="conflict")reasons.push("联系限制或冲突");
  if(!row.sources.length||row.sources.some(s=>!s.historical||s.removed||s.unavailable))reasons.push("非静态来源");
  return {row,p,name,key,school:institution(p),mail,local,aliases,ids,pages,lab:canonical(p.lab),urls,
    personal:(!!p.publicEmail||p.emailType==="personal")&&!!mail,reasons};
}
const overlap=(x,y)=>x.some(v=>y.includes(v));
function card(e){
  const {p}=e;
  return {name:e.name,school:p.school,faculty:p.faculty,title:p.title,email:e.mail,original:p.publicEmail?p.email:"",type:p.publicEmail?"verified":p.emailState,
    ids:e.ids,page:p.personalHomepage||e.urls[0]||"",lab:p.lab,field:String(p.field||p.major||"").slice(0,90),guard:e.reasons};
}
// Reuse the live publication predicate, including ownership of personal pages.
// Group keys only collect evidence. No heuristic alone authorizes a write.
export function auditFormal(state,store){
  const rows=directory(state,store),selected=new Set([...state.choices.values()].flatMap(c=>c.ids));
  const entries=rows.filter(({profile:p})=>listed(state.people.get(p.id),p,state.rules))
    .map(r=>entry(r,state,selected)).sort((a,b)=>a.p.id.localeCompare(b.p.id));
  const index=new Map(),links=new Map(),counts={active:rows.length,formal:entries.length,
    personal:0,other:0,missing:0,mailGroups:0,mailRows:0,personalGroups:0,schoolGroups:0,
    differentMail:0,crossSchool:0,candidates:0,involved:0,protected:0};
  function add(k,value,e){
    if(!value)return;
    const key=k+"|"+value;
    if(!index.has(key))index.set(key,new Set());
    index.get(key).add(e);
  }
  for(const e of entries){
    counts[!e.mail?"missing":e.personal?"personal":"other"]++;
    add("m",e.mail,e);add("m",address(e.p.email),e);add("n",e.key,e);
    for(const v of e.ids)add("i",v,e);
    for(const v of e.pages)add("p",v,e);
    if(!e.school)continue;
    for(const v of e.aliases)add("a",e.school+"|"+v,e);
    if(e.key)add("s",e.school+"|"+e.key,e);
    if(e.lab)add("l",e.school+"|"+e.lab,e);
    if(e.personal&&e.local.length>=4){
      add("u",e.school+"|"+e.local,e);
      const base=account(e.local);
      if(base.length>=5)add("b",e.school+"|"+base,e);
    }
  }
  const mailGroups=[],cross=[];
  for(const [key,set] of index){
    if(set.size<2)continue;
    const k=key[0],list=[...set];
    if(k==="m"){
      counts.mailGroups++;counts.mailRows+=list.length;
      if(list.every(e=>e.personal&&e.mail===key.slice(2)))counts.personalGroups++;
      mailGroups.push({address:key.slice(2),people:list.map(e=>[e.name,e.p.school,e.p.emailState])});
    }
    if(k==="s"){
      counts.schoolGroups++;
      if(new Set(list.map(e=>e.mail)).size>1)counts.differentMail++;
    }
    if(k==="n"&&new Set(list.map(e=>e.school)).size>1){
      counts.crossSchool++;
      cross.push(list.map(e=>[e.name,e.p.school,e.mail,e.ids.join(",")]));
    }
    if(k==="n"||set.size>50||(["p","l"].includes(k)&&set.size>16))continue;
    for(let i=0;i<list.length-1;i++)for(const b of list.slice(i+1)){
      const a=list[i],pair=a.p.id+"|"+b.p.id;
      if(!links.has(pair))links.set(pair,{a,b});
    }
  }
  const candidates=[],involved=new Set();
  for(const {a,b} of links.values()){
    const sameSchool=!!a.school&&a.school===b.school;
    const same=!!a.key&&a.key===b.key,alias=overlap(a.aliases,b.aliases),mail=a.mail&&a.mail===b.mail;
    const id=overlap(a.ids,b.ids),page=overlap(a.pages,b.pages),lab=a.lab&&a.lab===b.lab;
    const user=a.personal&&b.personal&&a.local===b.local;
    const commonID=a.ids.length&&b.ids.length&&!id;
    const near=similar(a.key,b.key);
    const mixed=a.key&&b.key&&Han.test(a.key)!==Han.test(b.key);
    const spelling=sameSchool&&a.personal&&b.personal&&account(a.local)===account(b.local);
    if(!sameSchool&&!id&&!page&&!mail)continue;
    if(!same&&!alias&&!id&&!page&&!user&&!spelling&&!(near||mixed)&&!mail)continue;
    if(!same&&!alias&&!id&&!page&&!user&&!spelling&&mail&&!near&&!mixed)continue;
    const flags=[sameSchool?"同校":"跨校",same?"同名":alias?"别名":near?"近字":mixed?"跨文字":"异名",
      mail?"同址":user?"同账号":spelling?"账号变体":"异址",id&&"同科研编号",page&&"同主页线索",lab&&"同研究室",
      commonID&&"编号冲突"].filter(Boolean);
    const allow=sameSchool&&!commonID&&(same||alias||id||page||
      ((near||mixed)&&(mail||user||lab||spelling)));
    const reason=!allow?"学校、编号或身份冲突":a.reasons.length&&b.reasons.length?"两份均受保护":"";
    const fingerprint=digest([kind,card(a),card(b),a.p.id,b.p.id]).slice(0,16);
    const score=Number(!!id)*100+Number(!!page)*50+Number(!!same)*30+Number(!!mail)*20+Number(!!lab)*10;
    candidates.push({a,b,flags,reason,fingerprint,score});
    involved.add(a.p.id);involved.add(b.p.id);
    if(reason)counts.protected++;
  }
  candidates.sort((x,y)=>y.score-x.score||x.fingerprint.localeCompare(y.fingerprint));
  counts.involved=involved.size;counts.candidates=candidates.length;
  const pairs=candidates.map(({a,b,flags,reason,fingerprint},i)=>({no:i+1,key:fingerprint,flags,reason,a:card(a),b:card(b)}));
  return {entries,candidates,rows,report:{counts,mailGroups,cross,pairs}};
}

function verify(state,store,r,batch=kind){
  const rows=directory(state,store),visible=new Map(),all=new Set();
  for(const {profile:p} of rows){
    all.add(p.id);
    if(listed(state.people.get(p.id),p,state.rules))visible.set(p.id,p);
  }
  for(const {keep,from,mail,priorMail} of r.events){
    const p=visible.get(keep);
    guard(p&&(mail===priorMail||p.emailType==="personal")&&(address(p.publicEmail)||address(p.email))===mail&&state.people.get(from)?.merged===keep&&
      !all.has(from)&&state.people.get(keep).formalMerge?.batch===batch,"主档或邮箱回读失败 "+r.events.find(e=>e.keep===keep)?.name);
  }
  guard([...state.sources.values()].every(s=>all.has(s.professor))&&
    [...state.people.values()].every(a=>!a.merged||all.has(a.merged))&&
    [...state.choices.values()].every(c=>c.ids.every(k=>all.has(k))),"关联回读失败");
  return {formal:visible.size,active:all.size};
}
export function planFormal(state,store,audit,decisions){
  const work={...state,people:new Map(state.people),sources:new Map(state.sources)};
  const redirect=new Map(),targets=new Set(),events=[];
  guard(Array.isArray(decisions)&&decisions.length>0&&decisions.length<=500,"请选择已核对的档案");
  const reserved=new Set(),held=[];
  const picked=new Set([...state.choices.values()].flatMap(c=>c.ids));
  const published=new Set(audit.entries.map(e=>e.p.id));
  for(const {key,side,proof,mail="",name="",labProof=""} of decisions){
    const item=audit.candidates.find(c=>c.fingerprint===key);
    guard(item&&!item.reason&&["A","B"].includes(side),"候选已变化或无法合并，请重新检查");
    const [a,b]=side==="A"?[item.a,item.b]:[item.b,item.a];
    const keep=a.p.id,from=b.p.id,p=a.p;
    guard(!redirect.has(keep)&&!targets.has(from)&&!redirect.has(from),"归并重叠，请保留同一主档");
    guard(!b.reasons.length&&!a.reasons.some(x=>/联系限制|非静态/.test(x)),"仅能归档未受保护的资料");
    guard(!b.personal||a.personal,"请优先保留个人邮箱");
    guard(b.p.emailState!=="verified"||a.p.emailState==="verified","请保留已核实邮箱");
    guard(!proof||/^https:\/\/[^\s<>]{4,1200}$/i.test(proof),"依据链接无效");
    guard(proof||item.flags.includes("同科研编号")||
      (item.flags.includes("同名")&&(item.flags.includes("同主页线索")||item.flags.includes("同账号")||
        (a.personal&&item.flags.includes("同址")))),"请提供核实同人的公开资料");
    const primary=work.people.get(keep),secondary=state.people.get(from);
    // Preserve the visible primary and its binding verbatim. Keep alternate addresses
    // as provenance, never as a second automatic destination.
    const edits={...primary.edits};
    for(const field of fields)if(!Object.hasOwn(edits,field))edits[field]=p[field]??"";
    if(b.p.status==="待核实"&&p.status==="可联系")edits.status="待核实";
    const previous=[...(primary.formalMerge?.items||[])];
    if(mail||name){
      guard(proof&&!a.reasons.length&&!previous.length&&p.emailState!=="verified","更正需提供依据且主档不得受保护");
      if(name){
        guard(!primary.identityCheck&&typeof name==="string"&&name.length<=90&&/^[\p{Script=Latin}\p{Script=Han} .'-]+$/u.test(name)&&nameKey(name),a.name+" 不能更改身份绑定或姓名不合规");
        edits.name=name;
      }
      if(mail){
        guard(address(mail)===mail&&!groupBox(mail)&&/\.ac\.jp$/.test(mail)&&!reserved.has(mail),"更正邮箱格式不符或重复");
        const owners=audit.rows.filter(({profile:x})=>x.id!==from&&[address(x.email),address(x.publicEmail)].includes(mail));
        if(owners.length){
          const other=entry(owners[0],state,picked),id=other.p.id,old=state.people.get(id);
          // Only a collision generated by the same-school name index is resolvable here.
          // A separate institutional proof must also agree with both profiles and the new address.
          const domain=mail.split("@")[1].split(".").slice(-3).join(".");
          const matchesCampus=url=>{try{
            const u=new URL(url);
            return u.protocol==="https:"&&!u.username&&!u.password&&u.hostname.endsWith("."+domain);
          }catch{return false}};
          const duplicateOnly=old.identityCheck?.basis==="同校同名，需区分档案"&&
            other.p.identityBasis===old.identityCheck.basis&&other.p.faculty&&
            compact(p.faculty)===compact(other.p.faculty)&&p.title&&p.title===other.p.title&&
            matchesCampus(proof)&&a.pages.length&&overlap(a.pages,b.pages)&&
            a.urls.some(matchesCampus)&&b.urls.some(matchesCampus)&&proof!==a.p.personalHomepage;
          // Historical imports flag same-name rows with different addresses as ambiguous.
          // Resolve that flag only for a single matching source and a separately reviewed
          // membership page under the lab URL already present on the pending profile.
          const lab=canonical(other.p.lab),member=canonical(labProof);
          const reviewedLab=duplicateOnly&&lab&&labProof.startsWith("https://")&&
            member===lab+"/members"&&labProof!==proof&&other.row.sources.length===1&&
            other.row.sources.every(s=>personKey(s.name)===personKey(p.name)&&institution(s)===a.school);
          if(owners.length!==1||published.has(id)||redirect.has(id)||other.reasons.length||
            other.school!==a.school||!other.personal||(other.p.identityState==="conflict"&&!duplicateOnly)||other.mail!==mail||
            !personKey(p.name)||personKey(p.name)!==personKey(other.p.name)||name||
            other.row.sources.some(s=>s.invalidEmail||(s.ambiguous&&!reviewedLab)||address(s.email)!==mail)||
            (a.ids.length&&other.ids.length&&!overlap(a.ids,other.ids))){
            held.push(a.name+" 更正邮箱已占用，需另核 "+owners.map(r=>r.profile.school+" "+r.profile.name).join("、")+" "+[...other.reasons,other.school!==a.school&&"学校差异",!other.personal&&"非个人邮箱",!duplicateOnly&&other.p.identityState==="conflict"&&"身份依据不足",other.row.sources.some(s=>s.ambiguous)&&!reviewedLab&&"缺少名录佐证",other.row.sources.some(s=>s.invalidEmail||address(s.email)!==mail)&&"来源地址差异"].filter(Boolean).join("、"));
            continue;
          }
          if(duplicateOnly){
            if(!edits.major&&other.p.major)edits.major=other.p.major;
            if(!edits.lab&&other.p.lab)edits.lab=other.p.lab;
            if(!edits.labName&&other.p.labName)edits.labName=other.p.labName;
          }
          previous.push({from:id,alias:other.name,old:mail,proof,labProof:reviewedLab?labProof:"",basis:["同校同名待核实档案","公开邮箱"]});
          work.people.set(id,{...old,merged:keep,addressArchive:true,formalArchive:kind});
          redirect.set(id,keep);
          events.push({keep,from:id,key,side,name:a.name,alias:other.name,school:p.school,mail,priorMail:a.mail,other:mail,proof,labProof:reviewedLab?labProof:"",pending:true});
        }
        reserved.add(mail);
        edits.email=mail;edits.status="待核实";
      }
    }
    const evidence={from,alias:b.name,old:b.mail,priorMail:a.mail,priorName:p.name,proof:proof||"",basis:item.flags};
    work.people.set(keep,{...primary,edits,...(mail&&{facultyContact:{batch:kind,name:edits.name,school:p.school,old:p.email,next:mail,url:proof}}),formalMerge:{batch:kind,items:[...previous,evidence]}});
    work.people.set(from,{...secondary,merged:keep,addressArchive:true,formalArchive:kind});
    redirect.set(from,keep);targets.add(keep);
    events.push({keep,from,key,side,name:name||a.name,alias:b.name,school:p.school,mail:mail||a.mail,priorMail:a.mail,other:b.mail,proof:proof||""});
  }
  guard(!held.length,held.join("；"));
  let moved=0;
  for(const [k,s] of state.sources)if(redirect.has(s.professor)){
    work.sources.set(k,{...s,professor:redirect.get(s.professor)});moved++;
  }
  for(const [k,a] of state.people)if(redirect.has(a.merged))
    work.people.set(k,{...a,merged:redirect.get(a.merged)});
  const before=audit.report.counts;
  const report={events,moved,before};
  const after=verify(work,store,report);
  guard(after.formal===before.formal-events.filter(e=>!e.pending).length&&after.active===before.active-events.length&&
    state.sources.size===work.sources.size,"合并计数不符");
  return {work,report:{...report,after}};
}
export async function formalRequest(db,store,actor,input,get){
  check(actor?.role==="admin"&&actor.id,"仅限管理员",403);
  const state=sortCatalog(await snapshot(db));
  const read=async(batch=kind)=>JSON.parse((await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(batch).first())?.data||"null");
  const result=(r,token)=>({...r,token,done:!token,events:r.events.map(({keep,from,...event})=>event)});
  if(get&&["1","2"].includes(input.receipt)){
    const batch=input.receipt==="1"?initial:kind;
    const saved=await read(batch);
    guard(saved,"尚无本批次归并");
    verify(state,store,saved,batch);
    return result(saved);
  }
  const audit=auditFormal(state,store);
  if(get)return audit.report;
  guard(!await read(),"本批次已经完成，请回读");
  const {work,report}=planFormal(state,store,audit,input.decisions);
  // Recompute all checks on the latest snapshot, pin the reviewed events and their inputs.
  // Unrelated faculty refreshes may advance the global revision during human review.
  const token=digest([report.events,report.moved,[...new Set(report.events.flatMap(e=>[e.from,e.keep]))]
    .map(id=>[state.people.get(id),audit.rows.find(e=>e.profile.id===id)?.sources])]);
  if(!input.commit)return result(report,token);
  guard(input.commit===token,"资料已变化，请重新预览");
  const marker=db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?)").bind(kind,Date.now(),JSON.stringify(report));
  await change(db,{...state},{actor:actor.id,batch:kind,action:"正式教授库同人归并",reason:"核对邮箱、任教机构与身份依据，保留原始档案及来源",extra:[marker]},s=>Object.assign(s,work));
  const saved=await read(),actual=sortCatalog(await snapshot(db));
  guard(digest(saved)===digest(report)&&digest(verify(actual,store,saved))===digest(report.after),"回读计数不符");
  return result(saved);
}
