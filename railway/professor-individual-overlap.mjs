import {compact,digest} from "./professor-ai.mjs";
import {address,inspect,institution,personKey} from "./professor-address.mjs";
import {fields} from "./professor-records.mjs";
import {official} from "./professor-publication.mjs";
import {change,directory,snapshot,requireValue as check} from "./professor-store.mjs";
import {sortCatalog} from "./professor-pages.mjs";

const prior="faculty-individual-20270101-v1",batch="faculty-individual-overlap-20270101-v1";
const approved="dbe8d356a2f9d8d74b5f1be147ae4c08df629224733271fc3f68e2cc52f8e9f3";
const guard=(ok,msg)=>check(ok,msg,409);
const box=r=>address(r.profile.email);
const id=r=>r.profile.id;
function verify(state,store,report){
  const rows=directory(state,store),ids=new Set(rows.map(id));
  for(const e of report.events){
    const r=rows.filter(x=>box(x)===e.next);
    guard(r.length===1&&id(r[0])===e.id&&r[0].profile.name===e.name&&r[0].profile.school===e.school&&
      state.people.get(e.from)?.merged===e.id&&state.people.get(e.id)?.facultyContact?.batch===batch,"归并结果有变化");
  }
  guard([...state.sources.values()].every(s=>ids.has(s.professor))&&
    [...state.people.values()].every(a=>!a.merged||ids.has(a.merged))&&
    [...state.choices.values()].every(c=>c.ids.every(k=>ids.has(k))),"原表或收藏关联有误");
}

export function planOverlaps(state,store,items,receipt){
  const rows=directory(state,store),byMail=new Map();
  for(const r of rows){
    if(!byMail.has(box(r)))byMail.set(box(r),[]);
    byMail.get(box(r)).push(r);
  }
  const work={...state,people:new Map(state.people),sources:new Map(state.sources)};
  const picked=new Set([...state.choices.values()].flatMap(c=>c.ids));
  const used=new Set(),events=[],held=[],moves=new Map();
  const formal=r=>official(state.people.get(id(r)));
  function protectedRow(r){
    const p=r.profile,a=state.people.get(p.id);
    return a.manual||a.verified||a.reviewDate||a.mailFields||a.mailIdentity||a.mailEvents?.length||
      a.addressCorrection||a.variantReview||a.identityReview||a.rosterReview||a.sharedReview||a.facultyContact||
      Object.keys(a.edits||{}).length||p.contacts||p.replies||picked.has(p.id)||
      !["可联系","待核实"].includes(p.status)||p.emailState==="conflict"||p.identityState==="conflict"||
      !r.sources.length||r.sources.some(s=>!s.historical||s.removed||s.unavailable||s.invalidEmail||address(s.email)!==box(r));
  }
  for(const [n,school,who,old,next,url] of items){
    if(!receipt.held.some(([g,name,reason])=>g===n&&name===who&&reason.startsWith("新邮箱已有归属")))continue;
    const hold=reason=>held.push([n,who,reason]);
    const src=(byMail.get(old)||[]).filter(r=>compact(r.profile.name)===compact(who)&&
      institution(r.profile)===institution({school,email:old}));
    const dest=byMail.get(next)||[];
    if(src.length!==1||dest.length!==1){hold("原档或新邮箱当前归属不唯一");continue}
    const a=src[0],b=dest[0];
    if(!institution(a.profile)||institution(a.profile)!==institution(b.profile)||!personKey(who)||
      personKey(who)!==personKey(b.profile.name)){
      hold("新邮箱的姓名或学校不符");continue;
    }
    if(b.profile.emailType!=="personal"||state.rules?.get(old)?.[0]!=="pending"||used.has(id(a))||used.has(id(b))){
      hold("邮箱类型或重复关联待核");continue;
    }
    if(protectedRow(a)||protectedRow(b)){hold("人工修改、联系、收藏或历史来源保护");continue}
    const [keep,archive]=formal(a)&&!formal(b)?[a,b]:[b,a];
    const p=keep.profile,from=id(archive),record=state.people.get(p.id);
    const edits=Object.fromEntries(fields.map(k=>[k,p[k]||archive.profile[k]||""]));
    edits.email=next;edits.status="待核实";
    const e={id:p.id,n,name:p.name,school:p.school,alias:archive.profile.name,old,next,url,
      from,kind:"同校同名归并",removedFormal:formal(archive)};
    work.people.set(p.id,{...record,edits,facultyContact:{...e,batch}});
    work.people.set(from,{...state.people.get(from),merged:p.id,addressArchive:true,overlapArchive:batch});
    used.add(p.id);used.add(from);moves.set(from,p.id);events.push(e);
  }
  for(const [k,s] of state.sources)if(moves.has(s.professor))
    work.sources.set(k,{...s,professor:moves.get(s.professor)});
  for(const [k,a] of state.people)if(moves.has(a.merged))work.people.set(k,{...a,merged:moves.get(a.merged)});
  const before=inspect(state,store).stats,after=inspect(work,store).stats;
  guard(before.active-after.active===events.length&&before.invalid===after.invalid&&
    before.formal-after.formal===events.filter(e=>e.removedFormal).length&&
    before.groups>=after.groups&&work.sources.size===state.sources.size,"档案或来源总数异常");
  const report={events,held,active:after.active,formal:after.formal,remaining:after.groups,extra:after.extra,invalid:after.invalid};
  verify(work,store,report);
  return {work,report};
}

export async function overlapRequest(db,store,actor,input,get){
  check(actor?.role==="admin"&&actor.id,"仅限管理员",403);
  const state=sortCatalog(await snapshot(db));
  const read=async key=>JSON.parse((await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(key).first())?.data||"null");
  const result=(r,token)=>({...r,token,done:!token,events:r.events.map(({id,from,...e})=>e)});
  const saved=await read(batch);
  if(saved){verify(state,store,saved);return result(saved)}
  guard(!get,"尚无同人归并记录");
  let items;
  try{items=JSON.parse(input.list||"[]")}catch{guard(false,"复核清单格式不符")}
  const receipt=await read(prior);
  guard(receipt&&digest(items)===approved,"请核对上次复核清单");
  const {work,report}=planOverlaps(state,store,items,receipt);
  const token=digest([state.seq,report]);
  if(!input.commit)return result(report,token);
  guard(report.events.length&&input.commit===token,"预览已变化");
  const marker=db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?)").bind(batch,Date.now(),JSON.stringify(report));
  await change(db,{...state},{actor:actor.id,batch,action:"公开署名同人归并",reason:"核对个人邮箱及姓名和学校，保留全部历史来源",extra:[marker]},d=>Object.assign(d,work));
  const after=sortCatalog(await snapshot(db));
  verify(after,store,report);
  const {stats}=inspect(after,store);
  guard(stats.active===report.active&&stats.formal===report.formal&&stats.groups===report.remaining&&stats.extra===report.extra,"归并计数回读异常");
  return result(report);
}
