import {compact,digest} from "./professor-ai.mjs";
import {address,institution,inspect,groupBox} from "./professor-address.mjs";
import {auditMailboxes} from "./professor-mailbox-review.mjs";
import {change,directory,snapshot,requireValue as check} from "./professor-store.mjs";
import {sortCatalog} from "./professor-pages.mjs";
import {official} from "./professor-publication.mjs";

const batch="shared-review-20270101-v1",prior="roster-address-20270101-v1";
const expected="b96fa1244549083489b94ed19037e6a9e7b736e3885430c9496f69e1f59e5a83";
const cohort="11cc20824c5f6b6f7acc7d96c172870525964d311414c022f03fa048904f1ac3";
const guard=(ok,msg)=>check(ok,msg,409);
const statuses=["可联系","待核实","暂停联系","停止联系"];
const box=r=>address(r.profile.email);
const name=r=>compact(r.profile.name);
const id=r=>r.profile.id;
const sameSchool=(r,s)=>institution(r.profile)&&institution(r.profile)===institution(s.profile);

// Resolve the approved names inside the original mailbox groups before editing.
// No fuzzy joins or unreviewed expansion to other departments.
export function planShared(state,store,mails,items){
  const rows=directory(state,store),byMail=new Map();
  for(const r of rows){
    if(!byMail.has(box(r)))byMail.set(box(r),[]);
    byMail.get(box(r)).push(r);
  }
  const group=n=>byMail.get(mails[n-1])||[];
  function select(n,who){
    const matches=group(n).filter(r=>name(r)===compact(who));
    guard(matches.length===1,"姓名定位有变化，组 "+n);
    return matches[0];
  }
  const work={...state,people:new Map(state.people),sources:new Map(state.sources)};
  const picked=new Set([...state.choices.values()].flatMap(c=>c.ids));
  const protectedRow=r=>{
    const p=r.profile,a=state.people.get(p.id);
    return a.manual||a.verified||a.reviewDate||a.mailFields||a.mailIdentity||a.mailEvents?.length||
      a.addressCorrection||a.variantReview||a.identityReview||a.rosterReview||a.sharedReview||
      Object.keys(a.edits||{}).length||p.contacts||p.replies||!statuses.includes(p.status)||
      p.status==="暂停联系"||picked.has(p.id)||!r.sources.length||
      r.sources.some(s=>!s.historical||s.removed||s.unavailable||s.invalidEmail||address(s.email)!==box(r));
  };
  const tasks=new Map(),redirect=new Map(),held=[],targets=new Set();
  function reserve(r,n){
    if(!tasks.has(id(r)))tasks.set(id(r),{r,n,from:null,mail:box(r),flag:false,kind:[]});
    return tasks.get(id(r));
  }
  const formal=r=>official(state.people.get(id(r)));
  function join(n,a,b,kind,next=box(a)){
    guard(id(a)!==id(b)&&sameSchool(a,b),"身份或学校不符 "+n);
    if(protectedRow(a)||protectedRow(b)||formal(b)){
      held.push([n,a.profile.name,"人工修改、联系记录或正式主档保护"]);return;
    }
    guard(!redirect.has(id(a))&&!redirect.has(id(b))&&!tasks.has(id(b)),"重复归档");
    const t=reserve(a,n);
    guard(!t.from&&!t.flag,"归并目标重叠");
    t.from=b;t.mail=next;t.kind.push(kind);redirect.set(id(b),id(a));
  }
  for(const [n,who,value,alias] of items){
    if(who==="*")continue;
    const r=select(n,who);
    if(typeof value==="number"){
      const other=select(value,alias||who);
      guard(alias?box(r)===box(other):name(r)===name(other),"跨组姓名不一致");
      join(n,r,other,alias?"跨文字归并":"跨组归并");
      continue;
    }
    if(protectedRow(r)){held.push([n,who,"档案保护"]);continue}
    if(!value){
      const t=reserve(r,n);
      guard(!t.kind.length,"标记冲突");
      t.flag=true;t.kind.push("非单人姓名转待核");continue;
    }
    guard(value===address(value)&&!groupBox(value)&&!targets.has(value),"个人邮箱冲突");
    targets.add(value);
    const owners=byMail.get(value)||[];
    if(!owners.length){
      const t=reserve(r,n);t.mail=value;t.kind.push("核正个人邮箱");continue;
    }
    const o=owners[0];
    if(owners.length!==1||!sameSchool(r,o)||name(o)!==name(r)){
      held.push([n,who,"目标邮箱另有归属"]);continue;
    }
    const keep=formal(r)&&!formal(o);
    join(n,keep?r:o,keep?o:r,"个人邮箱归并",value);
  }
  for(const [n,who,value] of items){
    if(who!=="*")continue;
    const list=group(n);
    guard(list.length>=3&&value&&value===address(value)&&!targets.has(value),"窗口不符 "+n);
    targets.add(value);
    if(byMail.has(value)||list.some(protectedRow)){
      held.push([n,"整组","目标占用或档案保护"]);continue;
    }
    for(const r of list){
      guard(!redirect.has(id(r)),"窗口来源重叠");
      const t=reserve(r,n);
      guard(t.mail===box(r)&&!t.flag,"窗口重复");
      t.mail=value;t.kind.push("更新共用地址");
    }
  }
  const events=[];
  let moved=0,withdrawn=0;
  for(const {r,n,from,mail,flag,kind} of tasks.values()){
    const p=r.profile,a=state.people.get(p.id);
    const status=statuses[Math.max(1,statuses.indexOf(p.status),statuses.indexOf(from?.profile.status))];
    const edits={...a.edits,status};
    if(from||mail!==box(r))edits.email=mail;
    if(from){
      for(const k of ["name","school","faculty","title","lab","field","major","reference","keywords","labName"])
        edits[k]=p[k]||"";
      work.people.set(id(from),{...state.people.get(id(from)),merged:p.id,addressArchive:true,sharedArchive:batch});
    }
    if(flag&&formal(r))withdrawn++;
    const e={n,id:p.id,from:from?id(from):"",name:p.name,school:p.school,old:box(r),next:mail,
      alias:from?.profile.name||"",alternate:from?box(from):"",kind:kind.join("、"),status,flag};
    work.people.set(p.id,{...a,edits,...(flag&&{academicReview:null}),
      sharedReview:{...e,batch,...(flag&&{priorReview:a.academicReview||null})}});
    events.push(e);
  }
  for(const [key,s] of state.sources)if(redirect.has(s.professor)){
    work.sources.set(key,{...s,professor:redirect.get(s.professor)});moved+=1+(s.copies?.length||0);
  }
  for(const [key,a] of state.people)if(redirect.has(a.merged))
    work.people.set(key,{...a,merged:redirect.get(a.merged)});
  const after=inspect(work,store).stats;
  guard(after.active===rows.length-redirect.size&&after.formal===rows.filter(formal).length-withdrawn&&
    after.invalid===rows.filter(r=>!box(r)).length,"人数或邮箱校验失败");
  const report={events,held,archived:redirect.size,moved,withdrawn,active:after.active,formal:after.formal,
    remaining:after.groups,extra:after.extra,invalid:after.invalid};
  verifyShared(work,store,report);
  return {work,report};
}
export function verifyShared(state,store,report){
  const byId=new Map(directory(state,store).map(r=>[id(r),r]));
  guard([...state.sources.values()].every(s=>byId.has(s.professor))&&
    [...state.people.values()].every(p=>!p.merged||byId.has(p.merged))&&
    [...state.choices.values()].every(c=>c.ids.every(k=>byId.has(k))),"来源、收藏或归档关联异常");
  for(const e of report.events){
    const r=byId.get(e.id),a=state.people.get(e.id);
    guard(r&&a.sharedReview?.batch===batch&&r.profile.name===e.name&&r.profile.school===e.school&&
      (box(r)===e.next||(a.facultyContact?.batch==="faculty-contact-refresh-20270101-v1"&&
        a.facultyContact.old===e.next&&a.facultyContact.next===box(r)))&&statuses.indexOf(r.profile.status)>=statuses.indexOf(e.status)&&
      (!e.flag||!official(a))&&(!e.from||state.people.get(e.from)?.merged===e.id),"回读异常 "+e.n);
  }
}
export async function sharedRequest(db,store,actor,input,get){
  check(actor?.role==="admin"&&actor.id,"仅限管理员",403);
  const state=sortCatalog(await snapshot(db));
  const saved=await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(batch).first();
  const result=(report,token)=>({...report,done:!token,token,events:report.events.map(({id,from,...e})=>e)});
  if(saved){
    const report=JSON.parse(saved.data);verifyShared(state,store,report);return result(report);
  }
  guard(!get,"尚无复核结果");
  const previous=await db.prepare("SELECT seq FROM professor_events WHERE batch=?").bind(prior).first();
  guard(previous?.seq===state.seq,"原库已变化，需重新核对");
  const items=JSON.parse(input.list||"[]");
  guard(digest(items)===expected,"核对清单不符");
  const groups=auditMailboxes(state,store).groups.filter(g=>g.type==="多人共用待查");
  guard(digest(groups.map(g=>[g.mail,String(g.people.length)]))===cohort,"多人共用分组已变化");
  const {work,report}=planShared(state,store,groups.map(g=>g.mail),items);
  const token=digest([state.seq,report]);
  if(!input.commit)return result(report,token);
  guard(report.events.length&&input.commit===token,"预览已变化");
  const marker=db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?)").bind(batch,Date.now(),JSON.stringify(report));
  await change(db,{...state},{actor:actor.id,batch,action:"复核多人共用邮箱",reason:"核对院系地址和跨组身份，保留历史来源",extra:[marker]},d=>Object.assign(d,work));
  const actual=sortCatalog(await snapshot(db));verifyShared(actual,store,report);
  const {stats}=inspect(actual,store);
  guard(stats.active===report.active&&stats.formal===report.formal&&stats.groups===report.remaining&&
    stats.invalid===report.invalid&&stats.extra===report.extra,"总数回读异常");
  return result(report);
}
