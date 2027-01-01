import {compact,digest} from "./professor-ai.mjs";
import {address,inspect,institution} from "./professor-address.mjs";
import {change,directory,snapshot,requireValue as check} from "./professor-store.mjs";
import {sortCatalog} from "./professor-pages.mjs";
import {personal} from "./professor-email-type.mjs";

const batch="faculty-contact-refresh-20270101-v1",prior="shared-review-20270101-v1";
const expected="b17f25ac2d00abb9d40c4c3761a447468c12d08c4c5ccd3b42fadb6923ae778e";
const url="https://www.rri.kyoto-u.ac.jp/research/div/rcsns/ht";
const guard=(ok,msg)=>check(ok,msg,409);
const box=r=>address(r.profile.email);
export function planContacts(state,store,previous,items){
  const rows=directory(state,store);
  const first=previous.events.find(e=>e.n===27&&e.kind.includes("核正个人邮箱")&&compact(e.name)===compact(items[0][0]));
  guard(first&&state.people.get(first.id)?.sharedReview?.batch===prior&&first.old,"原复核记录不符");
  const anchor=rows.find(r=>r.profile.id===first.id);
  guard(anchor&&box(anchor)===first.next&&anchor.profile.school===first.school&&institution(anchor.profile),"原校方信息有变");
  const work={...state,people:new Map(state.people)},held=[],events=[];
  const picked=new Set([...state.choices.values()].flatMap(c=>c.ids));
  const targets=new Set();
  for(const [i,[who,next]] of items.entries()){
    guard(address(next)===next&&personal(next,state.rules)&&!targets.has(next),"目标地址冲突");
    targets.add(next);
    const matches=rows.filter(r=>compact(r.profile.name)===compact(who)&&institution(r.profile)===institution(anchor.profile)&&
      (i?box(r)===first.old:r===anchor));
    if(matches.length!==1){held.push([who,"原姓名或邮箱无法唯一定位"]);continue}
    const r=matches[0],p=r.profile,a=state.people.get(p.id);
    if(rows.some(x=>box(x)===next)||[...state.sources.values()].some(s=>s.professor!==p.id&&!s.removed&&address(s.email)===next)){
      held.push([who,"目标邮箱已占用"]);continue;
    }
    if(a.manual||a.verified||a.reviewDate||a.mailFields||a.mailIdentity||a.mailEvents?.length||
       a.addressCorrection||a.variantReview||a.identityReview||a.rosterReview||a.facultyContact||
       (i?a.sharedReview:!a.sharedReview||a.edits?.email!==first.next||a.edits?.status!==first.status)||
       Object.keys(a.edits||{}).some(k=>i||!["email","status"].includes(k))||
       p.contacts||p.replies||!["可联系","待核实"].includes(p.status)||picked.has(p.id)||
       !r.sources.length||r.sources.some(s=>!s.historical||s.removed||s.unavailable||s.invalidEmail||address(s.email)!==first.old)){
      held.push([who,"联系、人工编辑或来源保护"]);continue;
    }
    const e={id:p.id,n:27,name:p.name,school:p.school,old:box(r),next,kind:"校方名录更正",url};
    work.people.set(p.id,{...a,edits:{...a.edits,email:next,status:"待核实"},facultyContact:{...e,batch}});
    events.push(e);
  }
  const before=inspect(state,store).stats,after=inspect(work,store).stats;
  guard(before.active===after.active&&before.formal===after.formal&&before.invalid===after.invalid&&after.groups<=before.groups,"档案总数异常");
  const report={events,held,active:after.active,formal:after.formal,remaining:after.groups,extra:after.extra,invalid:after.invalid};
  verifyContacts(work,store,report);
  return {work,report};
}
function verifyContacts(state,store,report){
  const rows=directory(state,store);
  for(const e of report.events){
    const matches=rows.filter(r=>box(r)===e.next);
    const p=matches[0]?.profile;
    guard(matches.length===1&&p.id===e.id&&p.name===e.name&&p.school===e.school&&
      state.people.get(e.id)?.facultyContact?.batch===batch&&p.emailType==="personal","名录回读异常");
  }
}
export async function contactRequest(db,store,actor,input,get){
  check(actor?.role==="admin"&&actor.id,"仅限管理员",403);
  const state=sortCatalog(await snapshot(db));
  const read=async id=>JSON.parse((await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(id).first())?.data||"null");
  const saved=await read(batch);
  const result=(report,token)=>({...report,done:!token,token,events:report.events.map(({id,...e})=>e)});
  if(saved){verifyContacts(state,store,saved);return result(saved)}
  guard(!get,"尚无名录更正记录");
  const items=JSON.parse(input.list||"[]");
  guard(digest(items)===expected,"名录清单不符");
  const previous=await read(prior);
  guard(previous&&state.rules?.size,"请先核对原批次和邮箱分类");
  const {work,report}=planContacts(state,store,previous,items);
  const token=digest([state.seq,report]);
  if(!input.commit)return result(report,token);
  guard(report.events.length&&input.commit===token,"预览已变化");
  const marker=db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?)").bind(batch,Date.now(),JSON.stringify(report));
  await change(db,{...state},{actor:actor.id,batch,action:"校方名录更正",reason:url,extra:[marker]},d=>Object.assign(d,work));
  const actual=sortCatalog(await snapshot(db));
  verifyContacts(actual,store,report);
  const {stats}=inspect(actual,store);
  guard(stats.active===report.active&&stats.formal===report.formal&&stats.groups===report.remaining&&
    stats.invalid===report.invalid&&stats.extra===report.extra,"总数回读异常");
  return result(report);
}
