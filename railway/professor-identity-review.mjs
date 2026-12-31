import {compact,digest} from "./professor-ai.mjs";
import {inspect,address,personKey,institution,groupBox} from "./professor-address.mjs";
import {change,directory,requireValue as check,snapshot} from "./professor-store.mjs";
import {official} from "./professor-publication.mjs";
import {sortCatalog} from "./professor-pages.mjs";
import {cellEvidence} from "./professor-cell-review.mjs";

const batch="identity-review-20270101-v1";
const priorities=["可联系","待核实","暂停联系","停止联系"];
const bad=n=>/\[object\s+Object\]/i.test(n);
const guard=(ok,why)=>check(ok,why,409);
const scope="ea9019850dd2f1b31eeb18c0080530e1419662741073b0f1364490e974407812";
const evidenceHash="d6e348f1a0b4229ce11aa8c4ccd2a43eea7bc81018eaf8bde1d61d61b8236305";
const update=(map,id,fields)=>map.set(id,{...map.get(id),...fields});
export function planReview(state,store,cells,values,extras=[]){
  const all=directory(state,store), byId=new Map(all.map(r=>[r.profile.id,r]));
  const {stats,duplicates}=inspect(state,store);
  duplicates.sort((a,b)=>address(a.rows[0].profile.email).localeCompare(address(b.rows[0].profile.email)));
  const fingerprint=digest(duplicates.map(g=>g.rows.map(({profile:p})=>[p.id,p.name,p.school,address(p.email)])));
  guard(cells&&cells.seq===state.seq&&fingerprint===cells.fingerprint,"原始文件核对中或档案已变化");
  const group=n=>duplicates[n-1].rows;
  const people=new Map(state.people),sources=new Map(state.sources),choices=new Map(state.choices);
  const work={...state,people,sources,choices};
  const redirect=new Map(), changed=new Set(),events=[],unresolved=[],held=[];
  const edits=new Map(values.map(([n,email,url,name])=>[n,{email,url,name}]));
  const safe=(r,keep=false)=>{
    const p=r.profile,m=state.people.get(p.id);
    return !m.manual&&!m.verified&&!m.reviewDate&&!m.mailIdentity&&!m.mailEvents?.length&&!m.mailFields&&!m.addressCorrection&&
      (!Object.keys(m.edits||{}).length||keep&&m.variantReview&&Object.keys(m.edits).every(k=>["name","school"].includes(k)))&&
      !p.contacts&&!p.replies&&priorities.includes(p.status)&&!changed.has(p.id)&&
      r.sources.length&&r.sources.every(s=>s.historical&&!s.removed&&!s.unavailable&&!s.invalidEmail&&address(s.email)===address(p.email));
  };
  const available=(email,ids)=>!email||address(email)===email&&!groupBox(email)&&
    !all.some(r=>!ids.includes(r.profile.id)&&address(r.profile.email)===email&&
      !redirect.has(r.profile.id)&&!events.some(e=>e.id===r.profile.id&&e.next!==email))&&
    !events.some(e=>e.next===email);
  const reserve=(r,next)=>next===address(r.profile.email)||![...state.choices.values()].some(c=>c.ids.includes(r.profile.id));
  const write=(r,other,kind,n,patch={},url="",confirmedOwner=false)=>{
    const p=r.profile,q=other?.profile,id=p.id,ids=q?[id,q.id]:[id];
    const next=patch.email??address(p.email);
    const key=n||p.name;
    if(!safe(r,true)||(q&&!safe(other))||!reserve(r,next)||(q&&!reserve(other,next))||
        (next!==address(p.email)&&!confirmedOwner&&!available(next,ids))||
        (q&&official(people.get(q.id))&&!official(people.get(id)))||
        (q&&[p,q].some(a=>a.status==="暂停联系"))){
      held.push([key,p.name,kind,!safe(r,true)?"主档保护":q&&!safe(other)?"关联保护":!available(next,ids)?"目标占用":"状态保护",
        next?all.filter(a=>address(a.profile.email)===next).map(a=>[a.profile.name,a.profile.school]):[]]);return false;
    }
    const fields={...people.get(id).edits,...patch};
    if(q){
      fields.name??=p.name;
      fields.school??=p.school;
      fields.email??=p.email;
      fields.faculty??=p.faculty;
      for(const k of ["title","reference","lab","major","field","keywords","labName"])
        if(p[k]||kind==="跨校核对"||kind==="邮箱错位归并")fields[k]=p[k]||"";
      redirect.set(q.id,id);
      update(people,q.id,{merged:id,addressArchive:true,...(kind==="原表归并"&&{cellArchive:true})});
    }
    const level=Math.max(priorities.indexOf(p.status),q?priorities.indexOf(q.status):0,!next||next!==address(p.email)?1:0);
    fields.status=priorities[level];
    const event={kind,n,id,from:q?.id||"",before:p.name,alias:q?.name||"",name:fields.name??p.name,school:fields.school??p.school,
      old:p.email,next,url,status:fields.status};
    update(people,id,{edits:fields,identityReview:{batch,...event}});
    for(const k of ids)changed.add(k);
    events.push(event);return true;
  };
  for(const r of all.filter(x=>bad(x.profile.name))){
    const p=r.profile,v=cells.repairs.get(p.id),labels=cells.notes.get(p.id)||[];
    const n=duplicates.findIndex(g=>g.rows.some(x=>x.profile.id===p.id))+1;
    const peer=n&&group(n).length===2?group(n).find(x=>x.profile.id!==p.id):null;
    const matches=peer&&institution(p)===institution(peer.profile)&&!groupBox(address(p.email));
    const link=matches&&["reference","lab"].some(k=>r.sources.some(a=>/^https?:\/\//i.test(a[k])&&peer.sources.some(b=>b[k]===a[k])));
    const trimKana=s=>compact(s).replace(/\([ァ-ヿー]+\)$/u,"");
    const accepted=matches&&link&&[119,139,208].includes(n)&&labels.length&&
      labels.every(x=>x&&!bad(x)&&(trimKana(x)===trimKana(peer.profile.name)||
        (n===208&&peer.sources.some(row=>row.reference===p.reference||row.lab===p.reference)&&/\/researcher\/\d+$/.test(p.reference))));
    if(matches&&((v?.target===peer.profile.id&&personKey(v.name)===personKey(peer.profile.name))||accepted)){
      write(peer,r,"原表归并",n);continue;
    }
    if(v?.name&&personKey(v.name)){
      write(r,null,"恢复姓名",n,{name:v.name});
      if(!n)continue;
    }
    unresolved.push({n,labels,name:peer?.profile.name||"",school:p.school,faculty:p.faculty,email:p.email,
      reference:p.reference||p.lab||"",link:Boolean(link),raw:v?.name||""});
  }
  const correct=(r,n,v)=>{
    const p=r.profile, next=v.email;
    const owners=all.filter(a=>address(a.profile.email)===next);
    // An address can be displaced on several rows in the same roster. Require
    // the institution and name of exactly one current owner to agree with the
    // reviewed university directory. Never redirect the remaining holders.
    const selected=owners.filter(a=>personKey(a.profile.name)&&institution(a.profile)===institution(p)&&
      [personKey(v.name||p.name),personKey(p.name)].includes(personKey(a.profile.name)));
    const target=selected.length===1&&selected[0];
    if(target&&institution(target.profile)===institution(p)&&personKey(v.name||p.name)&&
      [personKey(v.name||p.name),personKey(p.name)].includes(personKey(target.profile.name))&&personKey(target.profile.name)){
      const swap=official(people.get(p.id))&&!official(people.get(target.profile.id));
      return write(swap?r:target,swap?target:r,"邮箱错位归并",n,{email:next,name:v.name||target.profile.name},v.url,true);
    }
    return write(r,null,"校方邮箱",n,{email:next,...(v.name&&{name:v.name})},v.url);
  };
  if(values.length){
    // Group positions only have meaning for the exact ordered snapshot locked by the request handler.
    for(const [n,index] of [[5,1],[9,1],[10,1],[43,0],[67,0],[108,0],[121,0],[157,1],[173,0],[235,0],[294,1],[297,0]]){
      const rows=group(n),a=rows[index],b=rows[1-index];
      const p=a.profile,q=b.profile;
      guard(rows.length===2&&personKey(p.name)&&personKey(p.name)===personKey(q.name)&&!groupBox(address(p.email)),"跨校名单不符");
      const swap=official(people.get(q.id))&&!official(people.get(p.id));
      const patch={school:p.school,faculty:p.faculty,name:p.name};
      if(swap)for(const k of ["title","reference","lab","major","field","keywords","labName"])patch[k]=p[k]||"";
      const v=edits.get(n);
      if(v)patch.email=v.email;
      write(swap?b:a,swap?a:b,"跨校核对",n,patch,v?.url);
    }
    const topic=group(250);
    guard(/研究$/.test(topic[1].profile.name)&&institution(topic[0].profile)===institution(topic[1].profile),"课题名称不符");
    write(topic[0],topic[1],"课题误录",250);
    const a=group(141)[1],b=group(17)[1];
    guard(personKey(a.profile.name)===personKey(b.profile.name)&&institution(a.profile)===institution(b.profile),"邮箱归属变化");

    for(const [n,i] of [[17,0],[171,0],[185,0],[214,1],[65,0],[1,0],[21,0],[153,0],[288,0],[240,0],[309,0],[125,0]]){
      const v=edits.get(n);
      correct(group(n)[i],n,v);
    }
    if(changed.has(group(17)[0].profile.id))
      write(a,b,"邮箱错位归并",141,{email:address(b.profile.email)},edits.get(17).url.replace("#page=2","#page=1"));
    else held.push([141,"关联复核"]);
    for(const n of [3,38,54,71,81,83,89,107,142,143,147,150,151,174,188,197,200,211,215,222,224,225,254,257,259,273,276,295,305]){
      const rows=group(n),owner=rows.filter(r=>/大阪市立/.test(r.profile.school));
      guard(owner.length===1&&address(owner[0].profile.email).endsWith("@sci.osaka-cu.ac.jp"),"学院邮箱范围不符");
      for(const r of rows)if(r!==owner[0]){
        guard(/横滨国立大学|東京外国語大学/.test(r.profile.school)&&personKey(r.profile.name)!==personKey(owner[0].profile.name),"学校范围不符");
        if(official(people.get(r.profile.id)))held.push([n,r.profile.name,"正式档案"]);
        else if(edits.has(n)&&r.profile.school==="横滨国立大学")correct(r,n,edits.get(n));
        else write(r,null,"隔离错位邮箱",n,{email:""});
      }
    }
  }
  let moved=0,lists=0;
  for(const [id,p] of people)if(redirect.has(p.merged))update(people,id,{merged:redirect.get(p.merged)});
  for(const [id,s] of sources)if(redirect.has(s.professor)){
    update(sources,id,{professor:redirect.get(s.professor)});moved+=1+(s.copies?.length||0);
  }
  for(const [id,c] of choices)if(c.ids.some(id=>redirect.has(id))){
    update(choices,id,{ids:[...new Set(c.ids.map(id=>redirect.get(id)||id))]});lists++;
  }
  const after=inspect(work,store).stats;
  const archived=redirect.size;
  const formalLost=[...redirect.keys()].filter(id=>official(state.people.get(id))).length;
  guard(stats.active-after.active===archived&&stats.formal-after.formal===formalLost&&
    after.invalid===stats.invalid+events.filter(e=>!e.next&&address(e.old)).length,"总数异常");
  const summary={events,unresolved,held,moved,lists,archived,formalLost,active:after.active,formal:after.formal,
    remaining:after.groups,invalid:after.invalid,extra:after.extra};
  verifyReview(work,store,summary);
  return {work,summary};
}
export function verifyReview(state,store,s){
  const valid=id=>state.people.has(id)&&!state.people.get(id).merged;
  guard([...state.people.values()].every(p=>!p.merged||valid(p.merged))&&
    [...state.sources.values()].every(r=>valid(r.professor))&&[...state.choices.values()].every(c=>c.ids.every(valid)),"来源或收藏关联无效");
  const all=directory(state,store),rows=new Map(all.map(r=>[r.profile.id,r.profile]));
  for(const e of s.events){
    const person=state.people.get(e.id);
    const p=rows.get(e.id);
    // A later, journaled gap fill can retain this record or move it to an existing owner.
    if(!e.next&&e.kind==="隔离错位邮箱"&&person?.identityReview?.batch===batch){
      const keeper=state.people.get(person.merged||e.id);
      const later=keeper?.rosterReview;
      if(later?.batch==="roster-address-20270101-v1"&&later.source===e.id&&later.n<0&&
        later.next&&address(rows.get(keeper.id)?.email)===later.next&&(!person.merged||later.from===e.id))continue;
    }
    guard(p&&p.name===e.name&&p.school===e.school&&address(p.email)===e.next&&priorities.indexOf(p.status)>=priorities.indexOf(e.status)&&
      state.people.get(e.id).identityReview?.batch===batch&&(!e.from||state.people.get(e.from)?.merged===e.id),"回读失败 "+e.n);
  }
  return all.filter(r=>bad(r.profile.name)).length;
}
export async function reviewRequest(db,store,actor,input,get){
  check(actor?.role==="admin"&&actor.id,"需要管理员权限",403);
  const state=sortCatalog(await snapshot(db));
  const prior=await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(batch).first();
  if(prior){
    const report=JSON.parse(prior.data);
    return {...report,done:true,bad:verifyReview(state,store,report)};
  }
  guard(!get,"尚未执行本批次");
  const cells=cellEvidence();
  guard(state.seq===859&&cells?.fingerprint===scope,"请等待原表复核完成，或重新核查变更");
  let values,extras;
  try{[values,extras]=JSON.parse(input.list)}catch{}
  guard(digest(values||[])===evidenceHash&&Array.isArray(extras)&&extras.every(n=>Number.isInteger(n)&&n>0&&n<=310),"与已核实的名单或来源不符");
  const {work,summary}=planReview(state,store,cells,values,extras);
  const token=digest([state.seq,summary,values,extras]);
  if(!input.commit)return {...summary,bad:verifyReview(work,store,summary),token};
  guard(input.commit===token&&summary.events.length>0,"预览已变化");
  const marker=db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?)").bind(batch,Date.now(),JSON.stringify(summary));
  await change(db,{...state},{actor:actor.id,batch,extra:[marker],action:"教授身份复核",
    reason:"原表姓名、校方履历及邮箱归属复核，保留历史来源与联系状态"},draft=>Object.assign(draft,work));
  const saved=sortCatalog(await snapshot(db)),stats=inspect(saved,store).stats;
  guard(stats.active===summary.active&&stats.groups===summary.remaining&&stats.formal===summary.formal&&stats.invalid===summary.invalid,"回读数量异常");
  return {...summary,done:true,bad:verifyReview(saved,store,summary)};
}
