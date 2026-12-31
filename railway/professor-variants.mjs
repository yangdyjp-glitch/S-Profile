import { compact,digest } from "./professor-ai.mjs";
import { address,inspect,institution } from "./professor-address.mjs";
import { displayName } from "./professor-display-name.mjs";
import { official } from "./professor-publication.mjs";
import { sortCatalog } from "./professor-pages.mjs";
import { commitPlan } from "./professor-consolidate.mjs";
import { snapshot,directory,requireValue as check } from "./professor-store.mjs";

const batch="mailbox-variants-20270101-v1";
const severity=["可联系","待核实","暂停联系","停止联系"];
const clean=s=>compact(s).replace(/[\u200b\ufeff]/gu,"");
const namesKey=names=>JSON.stringify(names.map(clean).sort());
const set=(s,id,changes)=>s.people.set(id,{...s.people.get(id),...changes});
const splitGroups=new Set([14,17,30,37,74,147,169,222,253,285,340,342]);
export function planVariants(state,store,entries){
  const work={...state,people:new Map(state.people),sources:new Map(state.sources),choices:new Map(state.choices)};
  const {stats,duplicates}=inspect(state,store);
  duplicates.sort((a,b)=>address(a.rows[0].profile.email).localeCompare(address(b.rows[0].profile.email)));
  const counts={groups:0,archived:0,whole:0,formalRemoved:0,sources:0,choices:0,redirects:0,before:stats.active,items:[],held:[]};
  const redirect=new Map(),targets=new Set();
  for(const [n,name,mail,names] of entries){
    const {rows,reason}=duplicates[n-1]||{};
    const guard=(ok,msg)=>check(ok,"第 "+n+" 组 · "+msg,409);
    guard(rows&&rows.every(r=>address(r.profile.email)===mail)&&reason!=="school","分组已变化");
    const keys=new Set(names.map(clean));
    const selected=rows.filter(r=>keys.has(clean(r.profile.name)));
    guard(namesKey(selected.map(r=>r.profile.name))===namesKey(names)&&selected.length>=2&&
      splitGroups.has(n)===(selected.length<rows.length),"档案姓名已变化");
    guard(displayName(name).value&&clean(displayName(name).value)===clean(name),"姓名格式需复核");
    guard(new Set(selected.map(r=>institution(r.profile))).size===1,"学校不一致");
    if(selected.some(({profile:p,sources})=>{
      const record=state.people.get(p.id);
      const fixed=record.addressCorrection?.batch==="pair-review:20261231:37:v1:mail5"&&record.addressCorrection.value===mail;
      return record.manual||record.verified||record.reviewDate||record.mailEvents?.length||record.mailIdentity||record.mailFields||
        (record.addressCorrection&&!fixed)||Object.keys(record.edits||{}).some(k=>!(fixed&&k==="email"))||
        !sources.length||sources.some(s=>!s.historical||s.unavailable||s.removed||s.invalidEmail||
          address(s.email)!==(fixed?address(record.addressCorrection.original):mail))||!severity.includes(p.status);
    })){counts.held.push(n);continue}
    const score=({profile:p})=>{
      const person=state.people.get(p.id);
      return 1000*Number(!!person.addressCorrection)+100*Number(official(person))+10*Number(clean(name)===clean(p.name))+
        Number(p.name===name)+Math.min(0.9,p.sourceCount/1000);
    };
    selected.sort((a,b)=>score(b)-score(a)||a.profile.id.localeCompare(b.profile.id));
    const p=selected[0].profile,id=p.id;
    const maximum=selected.map(x=>x.profile).sort((a,b)=>severity.indexOf(b.status)-severity.indexOf(a.status))[0];
    const edits={...state.people.get(id).edits,name};
    if(maximum.status!==p.status)edits.status=maximum.status;
    if(maximum.status==="暂停联系"){
      const dates=selected.filter(r=>r.profile.status==="暂停联系").map(r=>r.profile.until||"");
      edits.until=dates.includes("")?"":dates.sort().at(-1);
    }
    // Keep the original school spelling of the preferred record even when a broken import sorts first.
    if(p.school&&selected.some(r=>r.profile.school!==p.school))edits.school=p.school;
    guard(!targets.has(id)&&!redirect.has(id),"重复主档");
    targets.add(id);
    set(work,id,{edits,variantReview:{batch,number:n,aliases:names}});
    const archived=[];
    for(const {profile:q} of selected.slice(1)){
      guard(!targets.has(q.id)&&!redirect.has(q.id),"重复来源");
      if(official(state.people.get(q.id))){
        guard(official(state.people.get(id)),"正式资料无法保留");
        counts.formalRemoved++;
      }
      redirect.set(q.id,id);archived.push(q.id);
      set(work,q.id,{merged:id,addressArchive:true});
    }
    if(rows.length===selected.length)counts.whole++;
    counts.items.push({n,id,archived,name,mail,names,status:maximum.status,others:rows.filter(r=>!selected.includes(r)).map(r=>r.profile.id)});
  }
  counts.groups=counts.items.length;
  counts.archived=redirect.size;
  for(const [id,p] of state.people)if(redirect.has(p.merged)){
    set(work,id,{merged:redirect.get(p.merged)});counts.redirects++;
  }
  for(const [id,s] of state.sources)if(redirect.has(s.professor)){
    work.sources.set(id,{...s,professor:redirect.get(s.professor)});counts.sources+=1+(s.copies?.length||0);
  }
  for(const [id,c] of state.choices)if(c.ids.some(k=>redirect.has(k))){
    work.choices.set(id,{...c,ids:[...new Set(c.ids.map(k=>redirect.get(k)||k))]});counts.choices++;
  }
  const after=inspect(work,store).stats;
  check(stats.active-after.active===counts.archived&&stats.extra-after.extra===counts.archived&&stats.groups-after.groups===counts.whole&&
    stats.formal-after.formal===counts.formalRemoved&&stats.invalid===after.invalid,"数量异常",409);
  verifyVariants(work,store,counts);
  return {work,stats,counts,after,redirect};
}

export function verifyVariants(state,store,counts){
  const valid=id=>state.people.has(id)&&!state.people.get(id).merged;
  check([...state.sources.values()].every(s=>valid(s.professor))&&[...state.choices.values()].every(c=>c.ids.every(valid))&&
    [...state.people.values()].every(p=>!p.merged||valid(p.merged)),"关联完整性异常",409);
  const byId=new Map(directory(state,store).map(r=>[r.profile.id,r.profile]));
  for(const {id,archived,others,name,mail,status,n} of counts.items){
    const p=byId.get(id);
    check(p&&p.name===name&&address(p.email)===mail&&severity.indexOf(p.status)>=severity.indexOf(status)&&
      archived.every(k=>state.people.get(k)?.merged===id)&&others.every(k=>valid(k)||(state.people.get(k)?.merged===id&&state.people.get(k)?.cellArchive===true)),"第 "+n+" 组回读不符",409);
  }
}
export async function reviewVariants(db,store,actor,input,get){
  check(actor?.role==="admin"&&actor.id,"需要管理员权限",403);
  const state=sortCatalog(await snapshot(db));
  const saved=await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(batch).first();
  const result=({counts,after},token)=>{
    const {items,...summary}=counts;
    return {...summary,items:items.map(({n,name,names,others})=>({n,name,names,kept:others.length})),
      token,done:!token,active:after.active,remaining:after.groups,extra:after.extra,formal:after.formal};
  };
  if(saved){
    const receipt=JSON.parse(saved.data);
    verifyVariants(state,store,receipt.counts);
    return result(receipt);
  }
  check(!get,"尚未执行姓名归并",409);
  let entries;
  try{entries=JSON.parse(input.list)}catch{}
  check(Array.isArray(entries)&&entries.length===121&&entries.every(e=>Array.isArray(e)&&e.length===4&&Number.isInteger(e[0])&&
    typeof e[1]==="string"&&typeof e[2]==="string"&&Array.isArray(e[3])&&e[3].every(v=>typeof v==="string"))&&
    digest(entries.map(([n,name])=>n+" "+name))==="5d124f6e7a7f57bed7557992a7f73b23ec2f571f2b31f027cedb6a70a8de4d05","名单与本批次不符");
  const seq=await db.prepare("SELECT seq FROM professor_events WHERE batch=?").bind("pair-review:20261231:37:v1:mail5").first();
  check(seq?.seq===state.seq,"档案已更新，请重新复核",409);
  const plan=planVariants(state,store,entries);
  check(plan.stats.groups===419&&plan.stats.active===22559&&plan.stats.extra===1214&&plan.counts.archived>0,"核查范围已变化",409);
  const token=digest([batch,state.seq,entries,plan.counts]);
  if(!input.commit)return result(plan,token);
  check(token===input.commit,"预览已变化",409);
  await commitPlan(db,state,store,batch,plan,actor.id);
  verifyVariants(state,store,plan.counts);
  return result(plan);
}
