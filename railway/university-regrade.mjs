// Reuse the private reports. No web requests, student reads, address replacement or merges.
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {university} from "../lib/profile/universities.mjs";
import {schoolKey} from "./professor-names.mjs";
import {directory,snapshot,change} from "./professor-store.mjs";
import {sortCatalog} from "./professor-pages.mjs";
import {official,listed} from "./professor-publication.mjs";
import {binding} from "./faculty-identity.mjs";
import {keyOf} from "./professor-email-type.mjs";
import {nameOf} from "./university-pending-scan.mjs";
import {schoolDomain} from "./university-route.mjs";
import {webDomain} from "./university-cohort.mjs";
import {publicURL} from "./university-http.mjs";
import {cohort,summary} from "./university-individual.mjs";
import {unit} from "./university-teaching.mjs";

const store={professorEvidence:()=>[]};
const batch="identity-independent-20270101";
const assert=(v,msg)=>{if(!v)throw Error(msg)};
const add=(stats,key)=>stats[key]=(stats[key]||0)+1;
const academic=s=>schoolKey(university(s)?.ja||s);
const identity=(s,n)=>academic(s)+"|"+nameOf(n);
const validName=n=>!!n&&n.length>=2&&n.length<=70&&!/[\d@]|不明|待核|研究室|教務|事務|窓口|学科|専攻|研究科|学部|教員一覧|担当者|未設定|名誉|退職|退官/.test(n);
const teachingKinds=new Map([["roster","校方教员名录"],["profile","校方教师个人页"],["staff-card","校方教员介绍"],
  ["embedded","校方人员资料"],["timetable","校方研究生课程表"]]);

export function decide(r,p,unique,mailUnique){
  const d=academic(r.school),mapped=schoolDomain(d);
  const t=r.discovery?.teaching;
  const related=domain=>domain===mapped||(mapped==="keio.ac.jp"&&domain==="keio.jp")||
    (mapped==="waseda.jp"&&domain==="waseda.ac.jp");
  function trusted(h,teaching=false){
    const domain=webDomain(h?.url);
    // For unmapped institutions the teaching parser required the actual school
    // in the document title. Old scanner hits must have their own school proof.
    return !!domain&&!!publicURL(h.url,domain,undefined,true)&&
      (mapped?related(domain):teaching||h.schoolShown===true);
  }
  const hits=(r.evidence||[]).filter(h=>trusted(h));
  const homepage=hits.find(h=>h.kind==="profile"&&!h.ambiguous)?.url;
  const proof=hits.find(h=>h.currentUnit&&h.role&&!h.ambiguous);
  const staff=hits.find(h=>h.role&&!h.ambiguous);
  const same=unique&&validName(nameOf(r.name))&&!!d;
  const address=keyOf(p.email);
  const consistent=address&&address===keyOf(r.mail);
  const candidate=hits.find(h=>h.personal&&h.exactMail);
  const strong=r.grade==="S"&&r.reason==="strong"&&trusted({url:r.bestURL,schoolShown:true});
  const conflict=consistent&&(hits.some(h=>h.mailConflict)||r.conflictTypes?.includes("mail"));
  const contactUrl=candidate?.url||(strong?r.bestURL:undefined);
  const contact=conflict?"conflict":consistent&&same&&mailUnique&&contactUrl&&
    p.emailType==="personal"?"verified":undefined;
  const result=(state,basis,h)=>({state,basis,url:h?.url,kind:h?.kind,page:h?.page,
    homepage,at:h?.at,cached:h?.cached||undefined,binding:binding(p),
    ...(contact?{contact,address,contactUrl:contact==="verified"?contactUrl:undefined}:{})});
  if(!unique)return result("conflict","同校同名，需区分档案");
  if(!same)return result("pending","姓名或学校信息不完整");
  if(r.discovery?.ai==="contradicted")return result("conflict","任教资料存在矛盾，需人工核对");
  if(t&&teachingKinds.has(t.kind)&&unit(r.faculty)&&trusted(t,true)&&
    (t.kind!=="timetable"||Number.isInteger(t.page)&&t.page>0)){
    return result("confirmed",teachingKinds.get(t.kind)+(t.page?" 第 "+t.page+" 页":""),t);
  }
  if(proof)return result("confirmed","校方页面的姓名、现职及所属研究科一致",proof);
  if(strong)return result("confirmed","既有校方核查确认姓名、学校及当前所属单位",
    {url:r.bestURL,at:r.evidenceAt,kind:"strong"});
  if(staff)return result("basic","校方列有在职职称，所属研究科待核",staff);
  if(t)return result("pending","需重新核对任教证据的学校或所属单位");
  return result("pending","尚缺明确的现职与所属研究科证据");
}

export function planChecks(state,rows,now,tag){
  const all=directory(state,store).map(x=>x.profile);
  const profiles=new Map(all.map(p=>[p.id,p])),names=new Map(),owners=new Map();
  const own=(mail,id)=>{
    const k=keyOf(mail);
    if(k)owners.set(k,owners.has(k)&&owners.get(k)!==id?null:id);
  };
  for(const p of all){
    const k=identity(p.school,p.name);
    names.set(k,1+(names.get(k)||0));own(p.email,p.id);
  }
  for(const s of state.sources.values())if(!s.removed&&!state.files.get(s.file)?.issue)own(s.email,s.professor);
  const updates=new Map(),stats={total:rows.length,identity:{},email:{},kinds:{},oldS:0};
  const date=new Date(now+9*3600000).toISOString().slice(0,10);
  for(const r of rows){
    if(r.grade==="S")stats.oldS++;
    const person=state.people.get(r.id),p=profiles.get(r.id);
    if(!p||!person||person.merged){add(stats.identity,"inactive");continue}
    if(official(person)){add(stats.identity,"already");continue}
    if(academic(p.school)!==academic(r.school)||nameOf(p.name)!==nameOf(r.name)||p.faculty!==r.faculty){
      add(stats.identity,"changed");continue
    }
    if(!r.discovery?.teaching&&!r.discovery?.candidate&&r.scope!=="matched"){
      add(stats.identity,"pending");continue;
    }
    const unique=names.get(identity(p.school,p.name))===1;
    const check=decide(r,p,unique,owners.get(keyOf(p.email))===p.id);
    add(stats.identity,check.state);
    add(stats.email,check.contact||p.emailState);
    if(r.discovery?.teaching)add(stats.kinds,r.discovery.teaching.kind);
    if(check.state==="pending"&&!check.contact&&!r.discovery?.teaching)continue;
    const updated={...person,identityCheck:{...check,batch:tag,date,number:r.number}};
    if(check.state==="confirmed"){
      const old=person.academicReview;
      updated.academicReview={...old,values:{...old?.values},source:{...old?.source},web:{...old?.web},
        url:check.url,method:"faculty-identity",date,checkedAt:now,approval:{batch:tag,number:r.number,at:now,urls:[check.url]}};
    }
    updates.set(r.id,updated);
  }
  return {updates,stats};
}

export async function commitChecks(db,state,rows,tag,info,closed){
  const receipt=()=>db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(tag).first();
  const previous=await receipt();
  if(previous){info("identity-saved",JSON.parse(previous.data).stats);return}
  const now=Date.now(),{updates,stats}=planChecks(state,rows,now,tag);
  const totals=s=>directory(s,store).reduce((a,{profile:p})=>{
    a[listed(s.people.get(p.id),p,s.rules)?"formal":"pending"]++;return a;
  },{formal:0,pending:0});
  Object.assign(stats,{tag,before:totals(state),modified:updates.size});
  info("identity-check",stats);
  if(!updates.size)return;
  const data=JSON.stringify({now,stats,numbers:rows.map(r=>r.number)});
  const marker=db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?)").bind(tag,now,data);
  assert(!closed(),"shutdown");
  await change(db,state,{actor:"system",batch:tag,action:"任教身份和邮箱独立复核",
    reason:"复用校方资料，确认任教身份 "+(stats.identity.confirmed||0)+" 份，保留原始联系方式及人工修改",extra:[marker]},
    s=>{for(const [id,p] of updates)s.people.set(id,p)});
  const saved=sortCatalog(await snapshot(db));
  assert((await receipt())?.data===data,"receipt");
  const view=new Map(directory(saved,store).map(x=>[x.profile.id,x.profile]));
  const email={};
  let added=0;
  for(const [id,p] of updates){
    const stored=saved.people.get(id),profile=view.get(id);
    assert(JSON.stringify(stored)===JSON.stringify(p)&&profile&&
      profile.identityState===p.identityCheck.state&&official(stored)===(profile.identityState==="confirmed"),"readback");
    if(listed(stored,profile,saved.rules)){added++;add(email,profile.emailState)}
  }
  const after=totals(saved);
  assert(after.formal===stats.before.formal+added&&after.pending===stats.before.pending-added,"totals");
  info("identity-finish",{...stats,after,added,publishedMail:email,readback:updates.size});
}

export async function regrade({db,env,info,closed}){
  if(closed()||env.RAILWAY_PROJECT_ID!=="f8bde49b-2021-4838-9812-bbca7f46d1cf"||
    env.RAILWAY_ENVIRONMENT_ID!=="b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe"||
    env.RAILWAY_SERVICE_ID!=="6698fe26-d4b6-4535-b3a1-ae908005cf70"||!env.RAILWAY_VOLUME_MOUNT_PATH||
    Date.now()>=Date.parse("2027-01-09T16:00:00Z"))return;
  const read=async file=>JSON.parse(await readFile(join(env.RAILWAY_VOLUME_MOUNT_PATH,"s-profile",file),"utf8"));
  const individual=await read(".individual-v1.json"),four=await read(".faculty-four-v1.json");
  const original=new Map(cohort(four).map(r=>[r.id,r]));
  const {rows,report}=individual;
  assert(report.started===1798744922987&&report.written===0&&report.processed===rows.length&&
    rows.length>=9524&&new Set(rows.map(r=>r.id)).size===rows.length&&summary(rows).confirmed===report.confirmed,"scope");
  const inputs=rows.map(r=>{
    const src=original.get(r.id);
    assert(src&&src.number===r.number&&src.name===r.name&&src.school===r.school&&src.faculty===r.faculty,"snapshot");
    return {...r,mail:src.mail};
  });
  const priority=inputs.filter(r=>r.discovery?.teaching).slice(0,217);
  const ids=new Set(priority.map(r=>r.id));
  info("identity-input",{available:rows.length,priority:ids.size,teaching:report.upgrade.teaching,final:report.final});
  assert(ids.size===217,"priority");
  const groups=[["priority",priority],["other",inputs.filter(r=>!ids.has(r.id))],
    ["prior",four.rows.filter(r=>r.scope==="matched")]];
  if(report.final){
    const saved=await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(batch+"-other").first();
    if(saved){
      const done=new Set(JSON.parse(saved.data).numbers);
      const rest=inputs.filter(r=>!ids.has(r.id)&&!done.has(r.number));
      if(rest.length)groups.push(["final",rest]);
    }
  }
  for(const [key,list] of groups){
    const tag=batch+"-"+key;
    const get=()=>db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(tag).first();
    const prior=await get();
    if(prior){info("identity-saved",JSON.parse(prior.data).stats);continue}
    await commitChecks(db,sortCatalog(await snapshot(db)),list,tag,info,closed);
  }
}
