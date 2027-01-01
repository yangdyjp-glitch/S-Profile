import {snapshot,change,directory} from "./professor-store.mjs";
import {sortCatalog} from "./professor-pages.mjs";
import {official,listed} from "./professor-publication.mjs";
import {keyOf,personal} from "./professor-email-type.mjs";
import {binding} from "./faculty-identity.mjs";
import {profileLink,channel} from "./faculty-channel.mjs";
import {university} from "../lib/profile/universities.mjs";
import {schoolKey} from "./professor-names.mjs";
import {schoolDomain} from "./university-route.mjs";
import {campus,webDomain} from "./university-cohort.mjs";
import {publicURL,campusForm} from "./university-http.mjs";
import {terms,links as nameLinks} from "./university-individual-search.mjs";
import {scan,nameOf} from "./university-pending-scan.mjs";
import {unit} from "./university-teaching.mjs";
import {digest} from "./professor-ai.mjs";
const store={professorEvidence:()=>[]};
const unique=values=>[...new Set(values.filter(Boolean))];
const one=values=>unique(values).length===1?unique(values)[0]:undefined;
const key=p=>schoolKey(university(p.school)?.ja||p.school)+"|"+nameOf(p.name);
const fingerprint=p=>digest([binding(p),keyOf(p.email),p.reference,p.lab]);
const bump=(stats,k)=>stats[k]=(stats[k]||0)+1;
const own=(m,k,id)=>{if(k)m.set(k,m.has(k)&&m.get(k)!==id?null:id)};
const eligible=p=>!!terms(p)?.school&&!!schoolKey(p.school)&&
  !/研究所$|学部$|研究科$|専攻$|教員|名誉|退任|事務|退職|担当者|不明|待核|窓口|学科$/u.test(p.name);
function catalog(state){
  const people=new Map(),names=new Map(),mails=new Map(),pages=new Map();
  for(const {profile:p} of directory(state,store)){
    people.set(p.id,p);own(names,key(p),p.id);own(mails,keyOf(p.email),p.id);
    own(pages,profileLink(p.reference),p.id);
    const old=state.people.get(p.id);
    own(mails,keyOf(old.identityCheck?.publicEmail),p.id);
    own(pages,old.identityCheck?.homepage,p.id);
  }
  for(const s of state.sources.values())if(!s.removed&&!state.files.get(s.file)?.issue){
    own(mails,keyOf(s.email),s.professor);
  }
  return {people,names,mails,pages};
}
export function inventory(state,previous=[]){
  const {people,names}=catalog(state),prior=new Map(previous.map(r=>[r.id,r]));
  const missing={},counts={active:people.size,formal:0,pending:0,held:0,complete:0,manual:0,searchable:0,missing};
  const jobs=[];
  for(const p of people.values()){
    const person=state.people.get(p.id),visible=listed(person,p,state.rules);
    bump(counts,visible?"formal":"pending");
    const confirmed=official(person)&&["confirmed","legacy"].includes(p.identityState);
    const {homepage,route}=channel(p,person,state.rules);
    const gaps=["name","school","faculty","major","title"].filter(k=>!p[k]);
    if(!p.keywords&&!p.field)gaps.push("research");
    if(!homepage)gaps.push("homepage");
    if(route==="missing"||route==="homepage")gaps.push("personalEmail");
    if(!gaps.includes("personalEmail")&&!p.publicEmail&&p.emailState!=="verified")gaps.push("emailProof");
    if(!confirmed)gaps.push("identity");
    for(const k of gaps)bump(missing,k);
    if(confirmed&&!visible)counts.held++;
    if(!gaps.length)counts.complete++;
    const q=terms(p),d=schoolDomain(schoolKey(q?.school))||webDomain(person.academicReview?.url)||
      webDomain(p.reference)||campus(p.email)||webDomain(p.lab);
    if(!eligible(p)){
      counts.manual++;continue;
    }
    const ambiguous=names.get(key(p))!==p.id||p.identityState==="conflict"||
      !!(person.identityCheck&&person.identityCheck.binding!==binding(p));
    const r=prior.get(p.id);
    const reuse=r&&nameOf(r.name)===nameOf(p.name)&&r.school===p.school&&r.faculty===p.faculty;
    const links=unique([homepage,p.reference,person.academicReview?.url,
      ...(reuse?r.discovery?.official||[]:[]),p.lab]).map(x=>publicURL(x,d)).filter(Boolean);
    const priority=ambiguous||!d?7:gaps.includes("personalEmail")?
      (confirmed?(visible?1:0):2):gaps.includes("emailProof")?(homepage?4:3):!homepage?5:6;
    jobs.push({id:p.id,signature:fingerprint(p),name:p.name,school:p.school,faculty:p.faculty,major:p.major,
      domain:d,ambiguous,links:unique(links),verifiedProfile:confirmed&&homepage,confirmed,priority,gaps,mail:p.emailType==="personal"?keyOf(p.email):""});
    counts.searchable++;
  }
  // Rotate domains at each priority so no one site occupies all workers.
  const turns=new Map();
  for(const j of jobs){const k=j.priority+"|"+j.domain;j.turn=turns.get(k)||0;turns.set(k,j.turn+1)}
  jobs.sort((a,b)=>a.priority-b.priority||a.turn-b.turn||a.id.localeCompare(b.id));
  return {counts,jobs};
}
export function extract(job,page){
  const d=job.domain,school=schoolKey(job.school),known=schoolDomain(schoolKey(terms(job)?.school));
  if(!publicURL(page.url,d)||known&&known!==d)return {hits:[],links:[]};
  const p={...job,key:nameOf(job.name),rawSchool:job.school,school,refresh:true,unique:true,
    campusMail:!!job.mail&&campus(job.mail)===d};
  const site={domain:d,refresh:true,four:true,names:new Map([[p.key,[p]]]),ids:new Map([[p.id,p]]),faculties:new Set()};
  const links=[],hits=[];
  const proof={...page};
  scan(site,proof,{labs:[]},(url,n,id,kind)=>{
    if(id===p.id&&kind!=="map"&&publicURL(url,d))links.push(url);
  },(_,h)=>{
    if(!known&&!h.schoolShown){if(h.address||h.contactOnly)proof.mailFlags.school=true;return}
    if(h.contactOnly){
      if(known&&h.exactMail&&h.currentUnit&&h.personal&&!job.ambiguous&&
         (h.kind==="directory"||profileLink(h.url,true)))hits.push(h);
      else proof.mailFlags.role=true;
      return;
    }
    const reviewed=p.confirmed&&known&&p.faculty&&h.kind==="profile"&&h.url===p.verifiedProfile&&h.noOtherUnit;
    if(!h.role||h.ambiguous||!(h.currentUnit||(!p.faculty&&h.faculty)||reviewed)){
      if(h.address)proof.mailFlags.unit=true;
      return;
    }
    if(h.kind==="profile"&&!profileLink(h.url,true)){if(h.address)proof.mailFlags.pageType=true;return}
    hits.push(h);
  });
  return {hits,links,mailOnPage:!!proof.mailOnPage,mailInBlock:!!proof.mailInBlock,mailFlags:proof.mailFlags};
}

// One outcome per person, even when several pages or blocks contain addresses.
// A name in page text is a diagnostic only and never a basis for assignment.
export function mailOutcome(r){
  if(!r.mailOnPage)return "noPageMail";
  if(r.hits.some(h=>h.personal&&(h.address||h.exactMail)))return "matched";
  const f=r.mailFlags||{};
  if(!r.mailInBlock)return f.nameSeen?"outsideBlock":"noNameOnMailPage";
  return ["unit","school","pageType","role","label","conflict","domain","shared","multiple"].find(k=>f[k])||"other";
}
function collect(r,parsed){
  r.mailOnPage||=parsed.mailOnPage;
  r.mailInBlock||=parsed.mailInBlock;
  if(parsed.mailFlags)Object.assign(r.mailFlags??={},parsed.mailFlags);
  r.hits.push(...parsed.hits);
}
function bestHits(hits,limit){
  if(hits.length<=limit)return hits;
  const rank=h=>h.mailConflict||h.address||h.exactMail?0:1;
  return hits.sort((a,b)=>rank(a)-rank(b)).slice(0,limit);
}

// Revisit only recorded campus links. No search endpoint, API key, catalog
// mutation or raw page retention. The original per-person results were transient.
export async function auditMail(job,client,replay,stop){
  const q=terms(job),d=job.domain;
  if(job.ambiguous||!q?.school||!d)return "unavailable";
  const input=["site:"+d,q.school,q.name,unit(job.faculty)||"大学院","メール Email 教員紹介"].join(" ");
  const urls=unique([job.links[0],...(replay(input,d)?.urls||[]),...job.links]
    .map(s=>publicURL(s,d))).slice(0,4);
  if(!urls.length)return "noStoredURL";
  const r={hits:[]};
  let read=false;
  for(const url of urls){
    if(stop())return;
    const page=await client.read(url,d,{});
    if(!page)continue;
    read=true;
    collect(r,extract(job,page));
  }
  return read?mailOutcome(r):"unreadable";
}

export async function freeJob(job,client,stop,academic){
  const q=terms(job),d=job.domain,seen=new Set(),queue=[...job.links],hits=[];
  const outcome={id:job.id,signature:job.signature,priority:job.priority,read:0,attempts:0,hits};
  const wantsMail=job.gaps.includes("personalEmail")||job.gaps.includes("emailProof");
  const foundMail=()=>hits.some(h=>h.personal&&(h.exactMail||
    h.address&&personal(h.address)&&campus(h.address)===d));
  const enough=()=>hits.some(h=>h.kind==="profile")&&(!wantsMail||foundMail());
  const visit=async page=>{
    if(!page)return;
    outcome.read++;
    if(!publicURL(page.url,d)){
      const found=nameLinks(page,unique([nameOf(q.name),nameOf(q.alt)]),d);
      queue.unshift(...found.refs.slice(0,3));
      return;
    }
    const parsed=extract(job,page);
    collect(outcome,parsed);
    queue.unshift(...parsed.links.filter(u=>!seen.has(u)).slice(0,2));
  };
  const run=async n=>{
    while(n&&queue.length&&!stop()){
      const url=queue.shift();
      if(seen.has(url))continue;
      seen.add(url);n--;outcome.attempts++;
      await visit(await client.read(url,d,{}));
      if(enough())break;
    }
  };
  // Query by exact name, never adjudicate a shared identity by guessing.
  if(job.ambiguous||!d){
    if(academic&&!stop()){
      const works=await academic.authors(q);
      outcome.named=!!works;outcome.citation=!!works?.some(w=>w.school);
    }
    outcome.hits=[];outcome.manual=true;return outcome;
  }
  await run(3);
  if(!enough()&&campusForm(d,q.name)&&!stop()){
    outcome.attempts++;
    const result=await client.search(d,q.name,{});
    outcome.named=!!result;
    await visit(result);await run(2);
  }
  // Free exact-name discovery precedes any paid request. Never use a
  // third-party identity or snippet as evidence of a current appointment.
  if(!stop()&&academic&&!outcome.named){
    const works=await academic.authors(q);
    outcome.named=!!works;outcome.citation=!!works?.some(w=>w.school);
  }
  if(!enough()&&!stop()&&academic){
    const ids=await academic.identities(q);
    outcome.named||=!!ids;
    for(const id of ids||[])for(const raw of id.site||[]){
      const link=publicURL(raw,d);
      if(link)queue.push(link);
    }
    await run(2);
  }
  outcome.hits=bestHits(hits,10);
  outcome.seen=[...seen];
  return outcome;
}

export function shouldPay(job,r){
  if(job.ambiguous||!job.domain||r.manual||r.error||!job.faculty||!terms(job)?.school||
    r.hits.some(h=>h.mailConflict||h.ambiguous))return false;
  const missingMail=job.gaps.includes("personalEmail");
  const missingPage=job.gaps.includes("homepage")&&!r.hits.some(h=>h.kind==="profile");
  const mail=r.hits.some(h=>h.personal&&(h.exactMail||
    h.address&&personal(h.address)&&campus(h.address)===job.domain));
  if(mail)return false;
  // Spend on missing addresses or unresolved profile/appointment pairs.
  // Existing addresses needing only proof stay on the free path.
  return missingMail||missingPage&&job.gaps.includes("identity")&&!!(r.citation||r.hits.length||job.links.length);
}

export async function finishJob(job,r,client,web,budget,stop){
  const seen=new Set(r.seen);
  delete r.seen;
  if(stop()||!shouldPay(job,r)||(!budget.available("person")&&!budget.replay)||!web.personal)return r;
  const result=await web.personal(terms(job),unit(job.faculty)||"大学院",job.domain);
  if(!result)return r;
  r.paid=result.status;
  const queue=[...result.urls];
  for(let i=0;i<4&&queue.length&&!stop();){
    const url=queue.shift();
    if(seen.has(url)||!publicURL(url,job.domain))continue;
    seen.add(url);i++;r.attempts++;
    const page=await client.read(url,job.domain,{});
    if(!page)continue;
    r.read++;
    const parsed=extract(job,page);
    collect(r,parsed);
    queue.unshift(...parsed.links.slice(0,2));
    if(!shouldPay(job,r))break;
  }
  r.hits=bestHits(r.hits,16);
  return r;
}

export async function inspectJob(job,client,web,budget,stop,academic){
  return finishJob(job,await freeJob(job,client,stop,academic),client,web,budget,stop);
}

export function additions(state,results,tag,now){
  const {people,names,mails,pages}=catalog(state);
  const updates=new Map(),stats={examined:results.length,updated:0,fields:{},held:0,conflicts:0,newIdentities:0};
  const date=new Date(now+9*3600000).toISOString().slice(0,10);
  for(const r of results)for(const h of r.hits){
    if(h.kind==="profile"&&!h.contactOnly)own(pages,h.url,r.id);
    if(h.address)own(mails,keyOf(h.address),r.id);
  }
  for(const r of results){
    const p=people.get(r.id),person=state.people.get(r.id);
    if(r.manual||!p||!person||person.merged||r.signature!==fingerprint(p)||!eligible(p)||names.get(key(p))!==p.id||
      p.identityState==="conflict"||person.identityCheck&&person.identityCheck.binding!==binding(p)){
      stats.held++;continue;
    }
    const hits=r.hits.filter(x=>!x.contactOnly);
    const contact=r.hits.find(x=>x.contactOnly&&x.exactMail&&x.personal&&x.currentUnit&&
      !x.ambiguous&&!x.mailConflict&&campus(p.email)===webDomain(x.url));
    // An exact contact can corroborate the original address only. It cannot
    // establish a new identity, title, homepage or a different email address.
    if(contact&&!hits.length){
      if(!official(person)||!["confirmed","legacy"].includes(p.identityState)||
         p.emailState!=="unverified"||p.emailType!=="personal"||person.facultyContact||
         mails.get(keyOf(p.email))!==p.id||Object.hasOwn(person.edits||{},"email"))continue;
      updates.set(p.id,{...person,facultyContact:{batch:tag,name:p.name,school:p.school,
        old:p.email,next:p.email,url:contact.url,at:contact.at}});
      bump(stats.fields,"emailProof");
      continue;
    }
    const h=hits.find(h=>h.kind==="profile")||hits[0];
    if(!h)continue;
    const faculty=p.faculty||one(hits.map(h=>h.faculty));
    if(!faculty||!p.faculty&&Object.hasOwn(person.edits||{},"faculty")||
       unique(hits.map(h=>h.role)).length>1||hits.some(h=>h.mailConflict)||
       (p.title&&["教授","准教授","講師","助教"].includes(p.title)&&p.title!==h.role)){
      stats.conflicts++;continue;
    }
    const home=one(hits.filter(h=>h.kind==="profile"&&pages.get(h.url)===p.id).map(h=>h.url));
    const review=person.academicReview,prior=person.identityCheck;
    const values={...review?.values},web={...review?.web},fields=[];
    function fill(k,value,url){
      if(!value||p[k]||values[k]||Object.hasOwn(person.edits||{},k))return;
      values[k]=value;web[k]=url;fields.push(k);
    }
    fill("title",h.role,h.url);fill("faculty",faculty,h.url);fill("reference",home,home);
    for(const k of ["major","keywords"]){
      const value=one(hits.map(x=>x[k]));
      if(value&&!(k==="keywords"&&p.field))fill(k,value,hits.find(x=>x[k]===value).url);
    }
    const addr=one(hits.map(x=>keyOf(x.address)));
    const check={...(prior?.state==="confirmed"?prior:{...prior,state:"confirmed",basis:"校方现职及研究科复核",
      url:h.url,at:h.at,kind:home?"profile":"directory",date,batch:tag}),binding:binding({...p,faculty})};
    const existing=channel(p,person,state.rules).homepage;
    if(existing&&!check.homepage)check.homepage=existing;
    if(home&&!existing&&!check.homepage){
      check.homepage=home;fields.push("homepage");
    }
    const proof=hits.find(x=>x.exactMail&&x.personal)||(official(person)&&contact);
    if(p.emailType==="personal"&&p.emailState==="unverified"&&mails.get(keyOf(p.email))===p.id&&proof&&!Object.hasOwn(person.edits||{},"email")){
      check.address=keyOf(p.email);check.contact="verified";check.contactUrl=proof.url;
      fields.push("emailProof");
    }
    if(addr&&mails.get(addr)===p.id&&(!state.rules?.get(addr)?.[2]||state.rules.get(addr)[2]===p.id)&&personal(addr,state.rules)&&campus(addr)===webDomain(h.url)&&
      (!p.email||["office","lab","pending"].includes(p.emailType)&&p.emailState!=="conflict")&&!prior?.publicEmail&&!Object.hasOwn(person.edits||{},"email")){
      check.originalEmail=keyOf(p.email);check.publicEmail=addr;check.publicEmailUrl=hits.find(x=>keyOf(x.address)===addr).url;
      fields.push("publicEmail");
    }
    if(!official(person)){stats.newIdentities++;fields.push("identity")}
    if(!fields.length)continue;
    for(const k of fields)bump(stats.fields,k);
    const academicReview={...review,values,web,source:{...review?.source},url:review?.url||h.url,
      date,checkedAt:now,refresh:{tag,fields,url:h.url,at:now}};
    updates.set(p.id,{...person,identityCheck:check,academicReview});
  }
  stats.updated=updates.size;
  return {stats,updates};
}

export async function applyBatch(db,results,stop){
  const tag="faculty-refresh-20270101-"+digest(results.map(x=>x.id)).slice(0,24);
  const receipt=async()=>JSON.parse((await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(tag).first())?.data||"null");
  const saved=await receipt();
  if(saved)return saved;
  const state=sortCatalog(await snapshot(db));
  const now=Date.now(),{stats,updates}=additions(state,results,tag,now);
  if(!updates.size)return stats;
  const previous=new Set(directory(state,store).filter(({profile:p})=>listed(state.people.get(p.id),p,state.rules)).map(x=>x.profile.id));
  if(stop())throw Error("shutdown");
  const next={...state,people:new Map(state.people)};
  for(const [id,row] of updates)next.people.set(id,row);
  const visible=new Set(directory(next,store).filter(({profile:p})=>listed(next.people.get(p.id),p,state.rules)).map(x=>x.profile.id));
  if([...previous].some(id=>!visible.has(id)))throw Error("visibility");
  stats.newFormal=visible.size-previous.size;
  const marker=db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?)").bind(tag,now,JSON.stringify(stats));
  await change(db,state,{batch:tag,actor:"system",action:"全库校方信息复核",reason:"核对任教身份和个人联系方式，保留已有资料与人工修改",extra:[marker]},
    s=>{s.people=next.people});
  const rows=await db.batch([...updates.keys()].map(id=>db.prepare("SELECT data FROM professor_people WHERE id=?").bind(id)));
  if(!await receipt()||[...updates.values()].some((v,i)=>JSON.stringify(v)!==rows[i]?.results[0]?.data))throw Error("readback");
  return stats;
}
