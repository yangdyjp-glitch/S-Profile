// Single, time-bounded review. Only private review files are writable. No DB handle.
import {join} from "node:path";
import {readFile,writeFile,rename} from "node:fs/promises";
import {setTimeout as sleep} from "node:timers/promises";
import {directory} from "./professor-store.mjs";
import {official} from "./professor-publication.mjs";
import {compact,digest} from "./professor-ai.mjs";
import {schoolKey} from "./professor-names.mjs";
import {shared} from "./professor-records.mjs";
import {displayName} from "./professor-display-name.mjs";
import {campus,webDomain} from "./university-cohort.mjs";
import {publicURL,mapProfile,reader} from "./university-http.mjs";
import {entryPages,newPlan} from "./university-route.mjs";
import {directories} from "./university-public-index.mjs";
import {acquirePending} from "./university-recovery.mjs";
import {scan,checkMap,rating,nameOf} from "./university-pending-scan.mjs";

const openAt=Date.parse("2026-12-30T21:00:00Z"),until=Date.parse("2026-12-31T05:00:00Z");
const add=(obj,k)=>obj[k]=(obj[k]||0)+1;
const uniq=a=>[...new Set(a.filter(Boolean))];
const empty=()=>({hits:[],attempts:[],read:0,failed:0,denied:0});
const blocked=/\/(?:logout|contact|inquiry|apply|recruit|alumni|former|past|archives?|news|events?|job|old|20(?:0\d|1\d|2[0-5]))(?:[./_-]|$)/i;
export function prepare(state,store,entries,hints=[]){
  const owners=new Map(),names=new Map(),pool=[];
  const own=(k,id)=>{if(k)owners.set(k,owners.has(k)&&owners.get(k)!==id?null:id)};
  const all=directory(state,store);
  let verified=0;
  for(const {profile:p,sources} of all){
    const id=p.id,person=state.people.get(id);
    if(!person||person.merged)throw Error("scope");
    const school=schoolKey(p.school),key=nameOf(p.name),identity=school+"|"+key;
    names.set(identity,(names.get(identity)||0)+1);
    const mail=shared(p.email)?"":compact(p.email);
    const refs=[p.reference],labs=[p.lab],others=[];
    own(mail,id);
    for(const s of sources){
      if(s.removed||s.unavailable)continue;
      own(compact(s.email),id);
      refs.push(s.reference);labs.push(s.lab);others.push(s.reviewUrl);
    }
    const raw=uniq([...refs,...labs,...others]);
    const urls=uniq(raw.map(u=>publicURL(u,webDomain(u))));
    const maps=uniq(raw.map(u=>mapProfile(u).replace(/\/$/,"")));
    for(const u of [...urls,...maps])own(u,id);
    if(official(person)){verified++;continue}
    const domain=campus(mail)||webDomain(urls[0]);
    const name=displayName(p.name,sources).value||p.name||"";
    pool.push({id,name,key,identity,school,rawSchool:p.school,faculty:p.faculty,mail,domain,
      major:p.major,field:p.field,keywords:p.keywords,labName:p.labName,urls,maps,refs,labs});
  }
  if(!pool.length||new Set(pool.map(p=>p.id)).size!==pool.length||
    pool.length+verified!==[...state.people.values()].filter(p=>!p.merged).length)throw Error("scope");
  const plan=newPlan(pool.filter(p=>p.key.length>=2&&p.key.length<=70),[]);
  const sites=new Map(),index=new Map();
  for(const p of pool){
    const route=plan.people.get(p.id);
    const d=route?.domain||"";
    p.unique=names.get(p.identity)===1;p.domain=d;p.inferred=!d||route.inferred;
    p.mailUnique=!!p.mail&&owners.get(p.mail)===p.id;
    p.campusMail=!!d&&campus(p.mail)===d;
    p.home=p.refs.map(u=>publicURL(u,d)).find(Boolean)||"";
    p.homeUnique=!!p.home&&owners.get(p.home)===p.id;
    p.lab=p.labs.map(u=>publicURL(u,d)).find(Boolean)||"";
    p.hint=p.maps.length===1&&owners.get(p.maps[0])===p.id&&p.unique&&!p.inferred&&p.faculty?p.maps[0]:"";
    delete p.maps;delete p.refs;delete p.labs;
    Object.assign(p,empty());index.set(p.id,p);
    if(!d)continue;
    if(!sites.has(d))sites.set(d,{domain:d,ids:new Map(),names:new Map(),faculties:new Set(),read:0,attempted:0});
    const site=sites.get(d);
    site.ids.set(p.id,p);
    if(!site.names.has(p.key))site.names.set(p.key,[]);
    site.names.get(p.key).push(p);
    const f=compact(p.faculty).replace(/^大学院/,"");if(f.length>=4)site.faculties.add(f);
  }
  // Historical URLs are discovery hints only. No earlier match contributes points.
  for(const row of hints){
    if(!Array.isArray(row)||row[1]==="changed"||!Array.isArray(row[2]))continue;
    const p=index.get(row[0]);
    if(p?.domain)p.urls=uniq([...p.urls,...row[2].map(u=>publicURL(u,p.domain))]);
  }
  const fingerprint=digest(pool.map(p=>[p.id,p.identity,p.mail,p.faculty,p.domain,p.urls,p.hint]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))));
  return {sites,index,entries,fingerprint,verified};
}

export async function runQueue(ctx,lease,read,stop,save,info,now=Date.now){
  const {sites,index,fingerprint,verified,entries}=ctx;
  const sample=index.size,prior=lease.state;
  if(prior&&prior.fingerprint!==fingerprint)throw Error("stale");
  const started=prior?.started||now();
  const stats=prior?.stats||{pages:0,failed:0,denied:0,skipped:0,parseErrors:0,mapAttempts:0,mapPages:0,mapMatched:0,requests:0};
  const tasks=new Map(),queues=[[],[],[],[]],busy=new Map(),active=new Map();
  const heads=[0,0,0,0],limits=new Map();
  function enqueue(site,u,priority,id,kind="",depth=0){
    if(!u||depth>7)return;
    const map=kind==="map";
    u=map?mapProfile(u):publicURL(u,site.domain);
    if(!u||(!map&&blocked.test(u)))return;
    let t=tasks.get(u);
    if(!t){
      if(priority===3){
        const n=limits.get(site.domain)||0;
        if(n>=Math.min(3000,60+site.ids.size*4))return;
        limits.set(site.domain,n+1);
      }
      t={u,d:site.domain,priority,depth,map,ids:new Set(),labs:new Set()};
      tasks.set(u,t);queues[priority].push(t);
    }
    if(t.d!==site.domain||t.map!==map||t.done)return;
    if(id&&site.ids.has(id)){t.ids.add(id);if(kind==="lab")t.labs.add(id)}
    if(priority<t.priority&&!active.has(u)){t.priority=priority;queues[priority].push(t)}
  }
  if(prior){
    Object.assign(stats,prior.stats);
    for(const [id,v] of prior.results)Object.assign(index.get(id),v);
    for(const [d,read,attempted] of prior.sites)Object.assign(sites.get(d),{read,attempted});
    for(const u of prior.done)tasks.set(u,{done:true});
    for(const t of prior.todo){
      tasks.set(t.u,t);queues[t.priority].push(t);
      if(t.priority===3)limits.set(t.d,1+(limits.get(t.d)||0));
    }
  }else{
    for(const site of sites.values()){
      for(const p of site.ids.values()){
        for(const u of uniq([p.home,p.lab,...p.urls]).slice(0,12))enqueue(site,u,1,p.id,u===p.lab?"lab":"");
        if(p.hint)enqueue(site,p.hint,1,p.id,"map");
      }
    }
    for(const u of entries){const site=sites.get(webDomain(u));if(site)enqueue(site,u,2)}
    for(const site of sites.values())enqueue(site,"https://www."+site.domain+"/",2);
    // Interleave campuses so a single institution cannot occupy all workers.
    for(const q of queues){
      const order=new Map();
      for(const t of q){t.rank=order.get(t.d)||0;order.set(t.d,t.rank+1)}
      q.sort((a,b)=>a.rank-b.rank);
    }
  }
  if(prior&&ctx.routes){
    for(const [domain,url,id] of ctx.routes)enqueue(sites.get(domain),url,id?1:2,id);
  }
  let remaining=tasks.size-stats.requests;
  if(remaining<0||!sites.size)throw Error("scope");
  const pending=()=>[...tasks.values()].filter(t=>!t.done);
  function take(){
    for(let i=0;i<4;i++){
      const q=queues[i],last=q.length;
      while(heads[i]<last){
        const t=q[heads[i]++];
        if(t.done||active.has(t.u)||t.priority!==i)continue;
        const host=t.host??=new URL(t.u).hostname;
        if(busy.has(host)){busy.get(host).push(t);continue}
        busy.set(host,[]);active.set(t.u,t);return t;
      }
      if(heads[i]>500){q.splice(0,heads[i]);heads[i]=0}
    }
  }
  function record(p,h){
    if(p.hits.some(x=>x.url===h.url&&x.kind===h.kind&&x.ref===h.ref&&x.exactMail===h.exactMail&&x.department===h.department&&x.mailConflict===h.mailConflict))return;
    if(p.hits.length<32)p.hits.push(h);
    else if(h.exactMail||h.mailConflict||h.department){
      const at=p.hits.findIndex(x=>!x.exactMail&&!x.mailConflict&&!x.department);
      if(at>=0)p.hits[at]=h;
    }
  }
  let cancelled=false;
  async function worker(){
    while(!cancelled&&!stop()){
      const t=take();
      if(!t){
        if(!active.size)return;
        await sleep(350);continue;
      }
      const site=sites.get(t.d),trace={};
      let page;
      try{page=await read(t.u,t.map?"researchmap.jp":t.d,trace)}catch{}
      if(cancelled||stop())return;
      const affected=new Set(t.ids);
      let status=trace.denied?"denied":"failed";
      if(t.map)stats.mapAttempts++;
      if(page&&(t.map?mapProfile(page.url):publicURL(page.url,t.d))){
        stats.pages++;status="read";
        try{
          if(t.map){
            stats.mapPages++;
            for(const id of t.ids)if(checkMap(index.get(id),page)){status="supplement";stats.mapMatched++}
          }else{
            status=scan(site,page,t,(u,k,id,kind)=>enqueue(site,u,k,id,kind,t.depth+1),
              (p,h)=>{affected.add(p.id);record(p,h)});
            if(status==="read")site.read++;
          }
        }catch{stats.parseErrors++;status="parseError"}
      }
      if(["denied","failed","skipped"].includes(status))stats[status]++;
      if(!t.map)site.attempted++;
      for(const id of affected){
        const p=index.get(id),hit=p.hits.some(x=>x.url===page?.url);
        if(!t.map&&status==="read")p.read++;
        if(status==="denied"||status==="failed")p[status]++;
        if(p.attempts.length<24||hit)p.attempts.push({url:page?.url||t.u,state:hit?"hit":status});
      }
      stats.requests++;
      for(const blocked of new Set(busy.get(t.host)))queues[blocked.priority].push(blocked);
      busy.delete(t.host);active.delete(t.u);tasks.set(t.u,{done:true});t.done=true;
      remaining=tasks.size-stats.requests;
      await sleep(15);
    }
  }
  function progress(){
    let linked=0,hits=0,indexOnly=0,noRoute=0,attempted=0;
    for(const p of index.values()){
      if(p.attempts.length)attempted++;
      if(p.hits.length)hits++;
      if(p.read)linked++;
      else if(!p.domain)noRoute++;
      else if(sites.get(p.domain).read)indexOnly++;
    }
    return {started,until:ctx.deadline??until,at:now(),sample,verified,domains:sites.size,readOnly:true,written:0,
      ...stats,remaining,linked,hits,indexOnly,noRoute,attempted};
  }
  function results(final){
    const rows=[],grades={},reasons={},coverage={};
    let majors=0,fields=0,mailMatched=0,departmentMatched=0;
    for(const p of index.values()){
      const s=sites.get(p.domain);
      const scope=p.hits.length?"matched":p.read?"linked":!s?"noRoute":s.read?"indexOnly":s.attempted?"unreadable":"waiting";
      add(coverage,scope);
      const r=ctx.evaluate?ctx.evaluate(p):rating(p);
      if(!p.hits.length&&scope!=="linked")r.reason=scope;
      if(scope==="matched"||scope==="linked"){add(grades,r.grade)}else{r.grade="—";r.best=0}
      add(reasons,r.reason);
      if(r.major)majors++;if(r.field)fields++;
      if(r.points[2])mailMatched++;if(r.points[3])departmentMatched++;
      rows.push({id:p.id,number:rows.length+1,name:p.name||"姓名待核对",school:p.rawSchool,
        faculty:p.faculty,mail:p.mail,home:p.home,lab:p.lab,read:p.read,attempts:p.attempts,scope,...r});
    }
    const report={...progress(),detailRows:rows.length,coverage,grades,reasons,majors,fields,mailMatched,departmentMatched,
      final,queueDrained:remaining===0,graded:Object.values(grades).reduce((a,b)=>a+b,0)};
    return {rows,report};
  }
  async function checkpoint(){
    const results=[];
    for(const p of index.values()){
      const {hits,attempts,read,failed,denied,labHint,mapMajor}=p;
      if(attempts.length||hits.length||labHint||mapMajor)results.push([p.id,{hits,attempts,read,failed,denied,labHint,mapMajor}]);
    }
    await lease.save({started,fingerprint,results,stats,sites:[...sites.values()].map(s=>[s.domain,s.read,s.attempted]),
      todo:pending(),done:[...tasks].filter(([,t])=>t.done).map(([u])=>u)});
  }
  await checkpoint();
  if(ctx.evaluate)await save(results(false));
  info(prior?"pending8-resume":"pending8-start",progress());
  let timer,writing=Promise.resolve(),failure,cycles=0;
  try{
    timer=setInterval(()=>{
      if(cancelled||failure||stop())return;
      writing=writing.then(async()=>{
        await checkpoint();
        if(++cycles%(ctx.evaluate?2:5)===0||cycles===1)await save(results(false));
        info("pending8-progress",progress());
      }).catch(e=>{failure=e;cancelled=true});
    },60000);
    await Promise.all(Array.from({length:8},worker));
    clearInterval(timer);await writing;
    if(failure)throw failure;
    if(!lease.valid())throw Error("lease");
    if(ctx.evaluate&&remaining>0){await checkpoint();await save(results(false));info("pending8-paused",progress());return}
    const out=results(true);
    await save(out);await lease.finish();
    info("pending8-finish",out.report);
  }finally{clearInterval(timer);cancelled=true}
}

export async function pendingReview({state,store,env,closed,info,hints}){
  if(closed()||Date.now()<openAt||Date.now()>=until-90000||
    env.RAILWAY_SERVICE_ID!=="6698fe26-d4b6-4535-b3a1-ae908005cf70"||
    env.RAILWAY_ENVIRONMENT_ID!=="b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe"||
    (env.RAILWAY_PROJECT_ID&&env.RAILWAY_PROJECT_ID!=="f8bde49b-2021-4838-9812-bbca7f46d1cf")||!env.RAILWAY_VOLUME_MOUNT_PATH)return;
  const dir=join(env.RAILWAY_VOLUME_MOUNT_PATH,"s-profile");
  const lease=await acquirePending(dir,openAt,until,closed);
  if(!lease||closed())return;
  const ctx=prepare(state,store,uniq([...directories,...entryPages(env.PROFESSOR_TEN_HOUR_SEEDS)]),hints);
  state=store=hints=null;
  const stop=()=>closed()||!lease.valid()||Date.now()>=until-90000;
  const path=join(dir,".faculty-pending8-20261231.json");
  const save=async data=>{
    if(closed()||!lease.valid())throw Error("lease");
    const bytes=JSON.stringify(data);
    await writeFile(path+".tmp",bytes,{mode:0o600});
    if(!lease.valid())throw Error("lease");
    await rename(path+".tmp",path);
    if(await readFile(path,"utf8")!==bytes)throw Error("journal");
  };
  const client=reader(stop,2500,true);
  if(!stop())await runQueue(ctx,lease,client.read,stop,save,info);
}
