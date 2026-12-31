import {digest,compact} from "./professor-ai.mjs";
import {address,personKey,institution,inspect,groupBox} from "./professor-address.mjs";
import {auditMailboxes} from "./professor-mailbox-review.mjs";
import {change,directory,snapshot,requireValue as check} from "./professor-store.mjs";
import {sortCatalog} from "./professor-pages.mjs";
import {official} from "./professor-publication.mjs";

const batch="roster-address-20270101-v1", prior="identity-review-20270101-v1";
const expected="5376dd0a247b3a0759cdce87b1038ead1238f49bd0d8b892eb2849f25c09b836";
const guard=(ok,msg)=>check(ok,msg,409);
const status=["可联系","待核实","暂停联系","停止联系"];
const label=r=>r.profile.name;
const key=r=>personKey(label(r));
const same=(a,b)=>institution(a.profile)===institution(b.profile)&&key(a)&&key(a)===key(b);
const oldGap=p=>p.identityReview?.batch===prior&&p.identityReview.kind==="隔离错位邮箱"&&p.edits?.email==="";
export function planRoster(state,store,entries){
  const all=directory(state,store);
  const {stats,duplicates}=inspect(state,store);
  duplicates.sort((a,b)=>address(a.rows[0].profile.email).localeCompare(address(b.rows[0].profile.email)));
  const gaps=all.filter(r=>!address(r.profile.email));
  const work={...state,people:new Map(state.people),sources:new Map(state.sources),choices:new Map(state.choices)};
  const events=[],held=[],redirect=new Map(),used=new Set(),claimed=new Set(),hints=[];
  const set=(id,v)=>work.people.set(id,{...work.people.get(id),...v});
  const picked=new Set([...state.choices.values()].flatMap(c=>c.ids));
  const protectedRow=(r,target=false)=>{
    const p=r.profile,a=state.people.get(p.id),gap=oldGap(a);
    const permitted=gap?["email","status"]:target&&a.variantReview?["name","school"]:[];
    return used.has(p.id)||a.manual||a.mailEvents?.length||a.mailIdentity||a.mailFields||a.verified||a.reviewDate||
      a.addressCorrection||a.rosterReview||a.identityReview&&!gap||a.variantReview&&!target||
      Object.keys(a.edits||{}).some(k=>!permitted.includes(k))||
      !r.sources.length||r.sources.some(s=>!s.historical||s.removed||s.unavailable||s.invalidEmail||
        address(s.email)!==address(gap?a.identityReview.old:p.email))||
      p.contacts||p.replies||!status.includes(p.status)||p.status==="暂停联系"||picked.has(p.id);
  };
  // Separately match three quarantined rows to an already-held institutional
  // address. This never assigns a new address or treats it as deliverable.
  const faculty=v=>compact(v).replaceAll("际","際").replaceAll("会","會").replaceAll("学","學")
    .replace(/大學院|[・·、.\-/／]/gu,"").replace(/(?:研究院|學府|研究科)+$/u,"");
  const internal=[];
  for(const r of gaps){
    const rec=state.people.get(r.profile.id);
    if(!oldGap(rec)||![142,143,147].includes(rec.identityReview.n))continue;
    const matches=all.filter(x=>x!==r&&same(x,r)&&compact(label(x))===compact(label(r)));
    const owner=matches[0];
    const mail=address(owner?.profile.email);
    if(matches.length!==1||!mail.endsWith("@ynu.ac.jp")||groupBox(mail)||
       all.filter(x=>address(x.profile.email)===mail).length!==1||
       !r.sources.some(a=>faculty(a.faculty)&&owner.sources.some(b=>faculty(b.faculty)===faculty(a.faculty)))||
       official(rec))continue;
    internal.push([-rec.identityReview.n,0,mail,true]);
  }
  for(const [n,index,mail,existing] of [...entries,...internal]){
    guard(mail&&address(mail)===mail&&!groupBox(mail)&&!claimed.has(mail),"补录地址重复或格式异常 "+n);
    claimed.add(mail);
    let r;
    if(n<0){
      const rows=gaps.filter(x=>{
        const rec=state.people.get(x.profile.id);
        if(!oldGap(rec))return false;
        const num=rec.identityReview.n;
        return (num===174&&/外国語/.test(x.profile.school)?175:num)===-n;
      });
      guard(rows.length===1,"待补记录变化 "+n);
      r=rows[0];
    }else{
      const g=duplicates[n-1];
      guard(g?.rows.length===2&&["different","multiAddress"].includes(g.reason),"原分组已变化 "+n);
      r=g.rows[index];
    }
    const p=r.profile;
    guard(key(r)&&address(p.email)!==mail,"待核姓名或地址异常 "+n);
    const corrected=n===-211?label(r).replace(/去$/u,""):label(r);
    const owners=all.filter(x=>address(x.profile.email)===mail);
    const exact=owners.filter(x=>same(x,{profile:{...p,name:corrected}}));
    const hold=reason=>held.push([n,label(r),reason,owners.map(x=>[label(x),x.profile.school])]);
    if(protectedRow(r)){hold("已有人工修改或联系关联");continue}
    if(owners.length&&exact.length!==1){hold("目标邮箱另有归属");continue}
    const other=exact[0];
    if(existing&&!other){hold("既有档案无法确认");continue}
    if(other&&protectedRow(other,true)){hold("主档受保护");continue}
    // Retain verified records and prior review anchors. Never move an unrelated holder.
    const swap=other&&official(state.people.get(p.id))&&!official(state.people.get(other.profile.id));
    if(swap&&state.people.get(other.profile.id).variantReview){hold("保留既有复核主档");continue}
    const current=other&&!swap?other:r, archived=other&&(swap?other:r);
    const a=current.profile,from=archived?.profile.id||"",id=a.id;
    const person=state.people.get(id);
    const mergedStatus=status[Math.max(1,status.indexOf(a.status),status.indexOf(archived?.profile.status))];
    const edits={...person.edits,email:mail,status:mergedStatus};
    if(archived){
      for(const k of ["school","name","faculty","title","reference","lab","major","labName","field","keywords"])
        if(a[k])edits[k]=a[k];
      redirect.set(from,id);
      set(from,{merged:id,addressArchive:true,rosterArchive:{batch,n,mail,id}});
      used.add(from);
    }
    if(archived&&/^(.+?大学)\1+$/u.test(compact(a.school))&&compact(a.school)===compact(archived.profile.school).repeat(3))
      edits.school=archived.profile.school;
    if(n===-211)edits.name=corrected;
    const e={n,id,from,source:p.id,name:edits.name||a.name,school:edits.school??a.school,old:p.email,next:mail,status:mergedStatus,
      kind:existing?"沿用原档归并":n<0?(from?"补录并归并":"补录"):(from?"纠正并归并":"纠正"),alias:from?archived.profile.name:""};
    set(id,{edits,rosterReview:{...e,batch}});
    used.add(id);events.push(e);
  }
  let moved=0,links=0;
  for(const [id,p] of state.people)if(redirect.has(p.merged)){set(id,{merged:redirect.get(p.merged)});links++}
  for(const [id,s] of state.sources)if(redirect.has(s.professor)){
    work.sources.set(id,{...s,professor:redirect.get(s.professor)});moved+=1+(s.copies?.length||0);
  }
  const after=inspect(work,store).stats;
  const filled=events.filter(e=>e.n<0).length;
  const archived=redirect.size,formalLost=[...redirect.keys()].filter(id=>official(state.people.get(id))).length;
  guard(after.active===stats.active-archived&&after.invalid===stats.invalid-filled&&after.formal===stats.formal-formalLost&&
    after.groups<=stats.groups&&after.extra<=stats.extra,"总数校验失败");
  for(const r of gaps)if(!used.has(r.profile.id)){
    const matches=all.filter(x=>x.profile.email&&same(x,r));
    hints.push([label(r),r.profile.school,matches.map(x=>[x.profile.faculty,x.profile.email])]);
  }
  const report={events,held,hints,filled,retained:events.filter(e=>e.kind==="沿用原档归并").length,moved,links,archived,formalLost,active:after.active,formal:after.formal,
    remaining:after.groups,invalid:after.invalid,extra:after.extra};
  verifyRoster(work,store,report);
  return {work,report};
}
export function verifyRoster(state,store,report){
  const active=id=>state.people.has(id)&&!state.people.get(id).merged;
  guard([...state.sources.values()].every(s=>active(s.professor))&&[...state.choices.values()].every(c=>c.ids.every(active))&&
    [...state.people.values()].every(p=>!p.merged||active(p.merged)),"关联异常");
  const all=new Map(directory(state,store).map(r=>[r.profile.id,r.profile]));
  for(const e of report.events){
    const p=all.get(e.id);
    guard(p&&p.name===e.name&&p.school===e.school&&address(p.email)===e.next&&status.indexOf(p.status)>=status.indexOf(e.status)&&
      state.people.get(e.id).rosterReview?.batch===batch&&(!e.from||state.people.get(e.from)?.merged===e.id),"回读异常 "+e.n);
  }
}
export async function rosterRequest(db,store,actor,input,get){
  check(actor?.role==="admin"&&actor.id,"仅限管理员",403);
  const state=sortCatalog(await snapshot(db));
  const saved=await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(batch).first();
  const result=(report,token)=>({...report,done:!token,token,events:report.events.map(({id,from,source,...e})=>e)});
  if(saved){
    const report=JSON.parse(saved.data);
    verifyRoster(state,store,report);
    return result(report);
  }
  guard(!get,"尚无本批复核记录");
  const previous=await db.prepare("SELECT seq FROM professor_events WHERE batch=?").bind(prior).first();
  guard(previous?.seq===state.seq,"档案已变化，请重新比对当前分组");
  const list=String(input.list||"").trim().replace(/\s+/g," ");
  guard(digest(list)===expected,"名单与已查证的地址不符");
  const entries=list.split(" ").map(x=>{const [k,m]=x.split("=");return [Number(k.slice(0,-1)),Number(k.endsWith("b")),m]});
  const audit=auditMailboxes(state,store);
  guard(audit.stats.active===22373&&audit.stats.invalid===26&&audit.stats.groups===223&&
    entries.every(([n])=>n<0||audit.groups[n-1]?.type==="姓名不同"),"本次核查范围已变化");
  const {work,report}=planRoster(state,store,entries);
  const token=digest([state.seq,report]);
  if(!input.commit)return result(report,token);
  guard(report.events.length&&token===input.commit,"预览已变化");
  const marker=db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?)").bind(batch,Date.now(),JSON.stringify(report));
  await change(db,{...state},{actor:actor.id,batch,action:"复核同邮箱错位与缺失地址",reason:"逐人核对公开联系资料，保留原表和历史限制",extra:[marker]},d=>Object.assign(d,work));
  const actual=sortCatalog(await snapshot(db));
  verifyRoster(actual,store,report);
  const {stats}=inspect(actual,store);
  guard(stats.active===report.active&&stats.formal===report.formal&&stats.groups===report.remaining&&stats.invalid===report.invalid,"回读总数异常");
  return result(report);
}
