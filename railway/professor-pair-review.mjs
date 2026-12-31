import { digest } from "./professor-ai.mjs";
import { official } from "./professor-publication.mjs";
import { address } from "./professor-address.mjs";
import { requireValue as check } from "./professor-store.mjs";
import {schoolLabel} from "../lib/profile/universities.mjs";

const batch="pair-review:20261231:37:v1";
const order=["possibleGlyph","reordered","one","short","prefix"];
const choices=["same","different","unsure",""];
const read=(db,key)=>db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(key).first();
const safeLink=value=>{
  try{
    const u=new URL(value);
    return ["http:","https:"].includes(u.protocol)&&!u.username&&!u.password?u.href:"";
  }catch{return ""}
};
function card({profile:p,sources},state){
  const record=state.people.get(p.id);
  const names=[...new Set(sources.filter(s=>!s.removed&&!s.unavailable).map(s=>s.name).filter(n=>n&&n!==p.name&&!n.includes("@")))];
  return {name:p.name,aliases:names.slice(0,6),school:p.school,faculty:p.faculty,title:p.title,major:p.major,
    research:[p.field,p.keywords].filter(Boolean).join(" · ").slice(0,300),labName:p.labName,
    link:safeLink(record.academicReview?.url),lab:safeLink(p.lab),reference:safeLink(p.reference),
    official:official(record),sources:p.sourceCount};
}
// This is an immutable evidence snapshot. Only review decisions can change.
export async function preparePairs(db,state,matches,info){
  if(!await read(db,batch)){
    const expected=[2,1,16,8,10];
    check(matches.length===37&&order.every((kind,i)=>matches.filter(x=>x.kind===kind).length===expected[i]),"核查范围已变化",409);
    const pairs=matches.map(({rows,kind,together})=>{
      const [a,b]=rows.slice().sort((x,y)=>x.profile.id.localeCompare(y.profile.id));
      const mail=address(a.profile.email);
      check(mail&&mail===address(b.profile.email)&&a.profile.id!==b.profile.id,"邮箱对应的档案已变化",409);
      const ids=[a.profile.id,b.profile.id];
      const evidence={kind,together,school:schoolLabel(a.profile.school,a.profile.email),email:a.profile.email,
        cards:[card(a,state),card(b,state)]};
      return {...evidence,ids,key:digest([batch,ids,evidence])};
    }).sort((a,b)=>order.indexOf(a.kind)-order.indexOf(b.kind)||a.school.localeCompare(b.school,"zh")||a.key.localeCompare(b.key));
    check(new Set(pairs.flatMap(p=>p.ids)).size===74,"申请档案重叠",409);
    const data=JSON.stringify({seq:state.seq,pairs});
    await db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING")
      .bind(batch,Date.now(),data).run();
  }
  const saved=JSON.parse((await read(db,batch)).data);
  check(saved.pairs.length===37&&saved.pairs.every(p=>p.cards.length===2&&p.cards.every(c=>c.name)&&p.email),"快照不完整",409);
  info("pair-review-ready",{seq:saved.seq,groups:saved.pairs.length,profiles:saved.pairs.length*2,
    withEvidence:saved.pairs.filter(p=>p.cards.some(c=>c.link||c.lab||c.reference)).length});
}
export async function pairRequest(db,actor,input,get){
  check(actor?.role==="admin"&&actor.id,"需要系统管理员权限",403);
  const snapshot=await read(db,batch);
  check(snapshot,"正在整理核对清单，请稍后重试",503);
  const {pairs}=JSON.parse(snapshot.data);
  const key=batch+":decisions:"+digest(actor.id);
  const prior=await read(db,key);
  const answers=prior?JSON.parse(prior.data):{};
  if(get)return {pairs:pairs.map(({ids,...item})=>item),answers,version:digest(answers)};
  check(typeof input.key==="string"&&pairs.some(p=>p.key===input.key)&&choices.includes(input.choice),"请选择本批次的核对结果");
  check(input.version===digest(answers),"其他页面已更新进度，请重新加载",409);
  if(input.choice)answers[input.key]=input.choice;
  else delete answers[input.key];
  const data=JSON.stringify(answers);
  const result=prior?await db.prepare("UPDATE professor_runs SET data=? WHERE id=? AND data=?").bind(data,key,prior.data).run():
    await db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING").bind(key,Date.now(),data).run();
  check(result.meta.changes===1,"核对进度有变化，请重新加载",409);
  return {version:digest(answers),answers};
}
