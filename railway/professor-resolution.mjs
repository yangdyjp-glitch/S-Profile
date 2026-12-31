import { compact, digest } from "./professor-ai.mjs";
import { address, inspect } from "./professor-address.mjs";
import { official } from "./professor-publication.mjs";
import { displayName } from "./professor-display-name.mjs";
import { sortCatalog } from "./professor-pages.mjs";
import { directory, snapshot, requireValue as check } from "./professor-store.mjs";
import { commitPlan } from "./professor-consolidate.mjs";

const review="pair-review:20261231:37:v1", batch=review+":resolved32";
const read=(db,key)=>db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(key).first();
const held=i=>i>=27&&i<=31;
const rank=["可联系","待核实","暂停联系","停止联系"];
const protectedPerson=p=>p.manual||p.mailFields||p.mailIdentity||p.mailEvents?.length||p.addressCorrection||
  p.verified||p.reviewDate||Object.keys(p.edits||{}).length;
const equal=(a,b)=>compact(a)===compact(b);
const activeCount=s=>[...s.people.values()].filter(p=>!p.merged).length;
const view=(s,ids,store)=>new Map(directory(sortCatalog({...s,
  people:new Map([...s.people].filter(([id])=>ids.has(id))),
  sources:new Map([...s.sources].filter(([,v])=>ids.has(v.professor)))
}),store).map(r=>[r.profile.id,r]));

export function buildResolution(state,store,pairs,names,answers){
  const ids=new Set(pairs.flatMap(p=>p.ids));
  check(pairs.length===37&&ids.size===74&&names.length===37,"快照范围不一致");
  const before=view(state,ids,store);
  const work={...state,people:new Map(state.people),sources:new Map(state.sources),choices:new Map(state.choices)};
  const redirect=new Map(), winners=new Map(), heldRows=[];
  const counts={groups:0,archived:0,whole:0,formalRemoved:0,sources:0,choices:0,redirects:0};
  const stats=inspect(state,store).stats;
  const evidence=store.professorEvidence();
  const emails=new Map();
  for(const s of state.sources.values()){
    const key=address(s.email);
    if(!emails.has(key))emails.set(key,new Set());
    emails.get(key).add(s.professor);
  }
  for(const [i,pair] of pairs.entries()){
    const mail=address(pair.email),name=names[i],rows=pair.ids.map(id=>before.get(id));
    const guard=(ok,msg)=>check(ok,"第 "+(i+1)+" 组 · "+msg,409);
    guard(mail&&rows.every((r,j)=>r&&address(r.profile.email)===mail&&equal(r.profile.name,pair.cards[j].name)&&
      equal(r.profile.school,pair.cards[j].school)),"档案已变化");
    if(held(i)){
      const found=evidence.filter(m=>address(m.address||m.email)===mail);
      heldRows.push({number:i+1,owner:name,mail:pair.email,sameSheet:pair.together,
        sent:found.filter(m=>m.kind==="sent").length,replies:found.filter(m=>m.kind==="reply").length,
        cards:rows.map(({profile:p,sources})=>({name:p.name,events:state.people.get(p.id).mailEvents?.length||0,
          matches:found.filter(m=>equal(m.name,p.name)).length,
          records:[...new Set(sources.filter(s=>!s.removed).map(s=>[s.name,s.faculty,s.major,s.title,s.labName,s.field,
            s.keywords,s.lab,s.reference,s.last,s.contacted?"有联系标记":"",s.replied?"有回复标记":""].filter(Boolean).join(" · ").slice(0,460)))].slice(0,14)}))});
      continue;
    }
    guard(answers[pair.key]==="same","缺少本账号的同人确认");
    guard(emails.get(mail)?.size===2&&rows.every(r=>r.sources.length&&r.sources.every(s=>s.historical&&
      !s.removed&&!s.unavailable&&!s.invalidEmail&&address(s.email)===mail)),"来源或邮箱存在冲突");
    const pref=i===2?1:i===25?0:i===19?1:pair.cards.findIndex(c=>equal(c.name,name));
    guard(pref>=0,"姓名对应关系异常");
    const candidates=rows.map(({profile:p},j)=>{
      const person=state.people.get(p.id);
      return {p,person,score:8*Number(!!protectedPerson(person))+4*Number(official(person))+Number(j===pref)};
    }).sort((a,b)=>b.score-a.score);
    const [{p,person},{person:other,p:q}]=candidates;
    guard(!protectedPerson(other)&&!person.edits?.name&&(!official(other)||official(person)),"存在需保护的独立修改");
    const strongest=rank.indexOf(q.status)>rank.indexOf(p.status)?q:p;
    guard([p,q].every(x=>rank.includes(x.status)),"联系限制异常");
    const winner={...person,edits:{...person.edits,name},pairResolution:{batch,number:i+1,original:pair.cards.map(c=>c.name)}};
    if(strongest.status!==p.status)winner.edits.status=strongest.status;
    if(strongest.status==="暂停联系"){
      const dates=[p,q].filter(x=>x.status==="暂停联系").map(x=>x.until||"");
      winner.edits.until=dates.includes("")?"":dates.sort().at(-1);
    }
    work.people.set(p.id,winner);
    work.people.set(q.id,{...other,merged:p.id,addressArchive:true});
    redirect.set(q.id,p.id);
    winners.set(p.id,{name,mail,status:strongest.status});
    if(official(other))counts.formalRemoved++;
  }
  counts.groups=counts.archived=counts.whole=redirect.size;
  for(const [id,p] of state.people)if(redirect.has(p.merged)){
    work.people.set(id,{...p,merged:redirect.get(p.merged)});counts.redirects++;
  }
  for(const [id,s] of state.sources)if(redirect.has(s.professor)){
    work.sources.set(id,{...s,professor:redirect.get(s.professor)});counts.sources+=1+(s.copies?.length||0);
  }
  for(const [id,c] of state.choices)if(c.ids.some(v=>redirect.has(v))){
    work.choices.set(id,{...c,ids:[...new Set(c.ids.map(v=>redirect.get(v)||v))]});counts.choices++;
  }
  const after=inspect(work,store).stats;
  check(counts.archived===32&&stats.active-after.active===32&&stats.groups-after.groups===32&&stats.extra-after.extra===32&&
    stats.formal-after.formal===counts.formalRemoved,"合并数量异常",409);
  verify(work,store,pairs,names);
  const updated=view(work,ids,store);
  for(const [id,w] of winners){
    const p=updated.get(id).profile;
    check(address(p.email)===w.mail&&rank.indexOf(p.status)>=rank.indexOf(w.status),"联系状态异常",409);
  }
  return {work,counts,after,stats,redirect,heldRows};
}
function verify(state,store,pairs,names){
  const rows=view(state,new Set(pairs.flatMap(p=>p.ids)),store);
  for(const [i,p] of pairs.entries()){
    const active=p.ids.map(id=>rows.get(id)).filter(Boolean);
    check(active.length===(held(i)?2:1)&&active.every(({profile:r})=>{
      const correction=state.people.get(r.id)?.addressCorrection;
      if(held(i)&&correction?.batch===review+":mail5"&&correction.number===i+1)
        return address(correction.original)===address(p.email)&&r.email===correction.value;
      return address(r.email)===address(p.email);
    }),"邮箱或档案数量异常",409);
    if(!held(i)){
      const {profile,sources}=active[0];
      check(profile.name===names[i]&&equal(displayName(profile.name,sources).value,names[i])&&
        p.ids.every(id=>id===profile.id||state.people.get(id)?.merged===profile.id),"姓名或归并指向异常",409);
    }
  }
  const valid=id=>state.people.has(id)&&!state.people.get(id).merged;
  check([...state.sources.values()].every(s=>valid(s.professor))&&[...state.choices.values()].every(c=>c.ids.every(valid))&&
    [...state.people.values()].every(p=>!p.merged||valid(p.merged)),"来源、旧档案或学生关联异常",409);
}

export async function resolvePairs(db,store,actor,input,get){
  check(actor?.role==="admin"&&actor.id,"需要管理员权限",403);
  const saved=await read(db,review);
  check(saved,"找不到复核快照",409);
  const {pairs}=JSON.parse(saved.data);
  const prior=await read(db,batch);
  if(prior){
    const state=await snapshot(db);
    const receipt=JSON.parse(prior.data);
    verify(state,store,pairs,receipt.counts.names);
    return {done:true,...receipt.counts,active:activeCount(state),remaining:inspect(state,store).stats.groups};
  }
  if(get)return {done:false};
  const names=String(input.list||"").trim().split(/\r?\n/).map(s=>s.trim());
  // One fingerprint binds both original spellings, group order and the reviewed private list.
  check(names.length===37&&digest(pairs.map((p,i)=>[...p.cards.map(c=>compact(c.name)),names[i]]))===
    "4cf2119e763de26b4b7f0c850d43f7bddcb3c0defd5ae1fc08d1c210b4e7cbf7","名单与复核快照不一致，请核对顺序、异体字和空格");
  const key=review+":decisions:"+digest(actor.id);
  const decision=await read(db,key);
  check(decision,"没有复核结果",409);
  const state=await snapshot(db);
  const plan=buildResolution(state,store,pairs,names,JSON.parse(decision.data));
  const {counts,stats,after,heldRows}=plan;
  const token=digest([state.seq,decision.data,names,counts,heldRows]);
  if(!input.commit)return {token,...counts,heldRows,names,before:stats.active,active:after.active,remaining:after.groups};
  check(input.commit===token&&(await read(db,key))?.data===decision.data,"资料已变化，请重新预览",409);
  Object.assign(counts,{heldRows,names,before:stats.active});
  await commitPlan(db,state,store,batch,plan,actor.id);
  verify(state,store,pairs,names);
  return {done:true,...counts,active:after.active,remaining:after.groups};
}
