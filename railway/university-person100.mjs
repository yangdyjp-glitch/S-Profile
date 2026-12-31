// One paired, time-bounded trial. Only private checkpoints and the admin report can be saved.
import {join} from "node:path";
import {readFile,writeFile,rename} from "node:fs/promises";
import {setTimeout as sleep} from "node:timers/promises";
import {reader,mapProfile} from "./university-http.mjs";
import {webDomain} from "./university-cohort.mjs";
import {digest} from "./professor-ai.mjs";
import {planPilot,observeB,buildCampus,inspectCampus,decideCandidate,valid} from "./university-person-search.mjs";
import {prepare} from "./university-pending8.mjs";
import {scan} from "./university-pending-scan.mjs";
import {classify} from "./university-pilot.mjs";
import {entryPages} from "./university-route.mjs";
import {directories} from "./university-public-index.mjs";
import {supplement} from "./university-review-links.mjs";
import {labFieldCandidate} from "./university-lab-field.mjs";
import {acquirePerson100} from "./university-recovery.mjs";

const span=1800000,openAt=Date.parse("2026-12-31T05:43:00Z"),lastStart=Date.parse("2026-12-31T06:15:00Z");
const rank="SABCD",non="—",inc=(o,k)=>o[k]=(o[k]||0)+1;
const priorities={personal:0,name:0,emailLead:0,seed:1,map:1,department:2,entry:3,page:4,directory:5};
const unique=xs=>[...new Set(xs.filter(Boolean))];
const counts=()=>({sample:0,matched:0,mail:0,department:0,core:0,sa:0,personal:0});
function tally(o,r){
  o.sample++;if(r.matched)o.matched++;if(r.points[2])o.mail++;if(r.points[3])o.department++;
  if(r.points[2]&&r.points[3])o.core++;
  if(["A","S"].includes(r.grade))o.sa++;
  if(r.personal)o.personal++;
}
function delta(o,a,b){
  if(!rank.includes(a)||!rank.includes(b)){inc(o,a===b?"bothUnrated":b===non?"lostRating":"newRating");return}
  inc(o,a===b?"same":rank.indexOf(a)>rank.indexOf(b)?"up":"down");
}
export async function compare({people,entries,started,read,lease,closed,save,info,now=Date.now}){
  const until=started+span;
  if(people.length!==100||new Set(people.map(p=>p.id)).size!==100||started>now())throw Error("cohort");
  const signature=digest(people.map(p=>[p.id,p.mail,p.name,p.faculty,p.domain,p.group,!!p.observe,p.previous.grade]));
  const previous=lease.state;
  if(previous&&previous.signature!==signature)throw Error("stale");
  const sites=new Map(),groupSize={};
  for(const p of people){
    if(!sites.has(p.domain))sites.set(p.domain,[]);
    sites.get(p.domain).push(p);inc(groupSize,p.group);
  }
  if(groupSize.B!==30||groupSize.name!==20||groupSize.link!==15||groupSize.school!==35)throw Error("cohort");
  const campus=new Map();
  for(const [d,ps] of sites){
    const site=buildCampus(d,ps);
    campus.set(d,{site,old:{domain:d,ids:new Map(ps.map(p=>[p.id,p])),names:new Map([...site.names].map(([k,v])=>[k,[...v]])),faculties:new Set(site.faculties.keys())}});
  }
  const obs=previous?.obs||new Map(people.map(p=>[p.id,{hits:[],warnings:[],control:[],attempts:[],labs:[],majors:[]}]));
  const stats=previous?.stats||{pages:0,requests:0,denied:0,failed:0,excluded:0,parseErrors:0,mapAttempts:0,mapPages:0,mapMatched:0};
  const tasks=previous?.tasks||new Map(),schoolReads=previous?.schoolReads||new Set();
  let sequence=tasks.size;
  function add(d,raw,type,id,depth=0,lab=false){
    const url=type==="map"?mapProfile(raw):valid(raw,d);
    if(!url||depth>6)return;
    const old=tasks.get(url);
    if(old&&(old.done||old.d!==d))return;
    const t=old||{url,d,type,depth,ids:new Set(),labs:new Set(),host:new URL(url).hostname,seq:sequence++};
    if(priorities[type]<priorities[t.type])t.type=type;
    if(id&&obs.has(id)){t.ids.add(id);if(lab)t.labs.add(id)}
    if(!old)tasks.set(url,t);
  }
  if(!previous){
    for(const p of people){
      for(const u of p.seed.slice(0,10))add(p.domain,u,"seed",p.id,0,u===p.lab);
      if(!p.observe&&p.hint)add(p.domain,p.hint,"map",p.id);
    }
    for(const u of entries){const d=webDomain(u);if(campus.has(d))add(d,u,"entry")}
    for(const d of sites.keys())add(d,"https://www."+d+"/","entry");
  }
  const busy=new Set(),working=new Set(),used=previous?.used||new Map();
  function next(){
    let best,low=Infinity;
    for(const t of tasks.values()){
      if(t.done||busy.has(t.host)||working.has(t.url))continue;
      const n=used.get(t.d)||0;
      const priority=priorities[t.type];
      if(priority>=2&&n>=22+12*sites.get(t.d).length)continue;
      if(priority<2&&n>=60+30*sites.get(t.d).length)continue;
      const score=priority*1e6+n*1e3+t.depth*50+t.seq/10000;
      if(score<low){low=score;best=t}
    }
    if(best){working.add(best.url);busy.add(best.host)}
    return best;
  }
  let cancelled=false;
  const stop=()=>cancelled||closed()||!lease.valid()||now()>=until-60000;
  async function process(t){
    const map=t.type==="map",trace={};
    let page;
    try{page=await read(t.url,map?"researchmap.jp":t.d,trace)}catch{}
    if(stop())return;
    const {site,old}=campus.get(t.d);
    let state=trace.denied?"denied":"failed";
    const touched=new Set(t.ids),found=new Set();
    if(map)stats.mapAttempts++;
    if(page&&(map?mapProfile(page.url):valid(page.url,t.d))){
      stats.pages++;state="read";
      try{
        if(map){
          stats.mapPages++;
          for(const id of t.ids){
            const p=old.ids.get(id),a=supplement(p,page);
            if(a?.major){stats.mapMatched++;obs.get(id).majors.push({major:a.major,url:page.url});state="supplement"}
          }
        }else{
          const parsed=inspectCampus(site,page);
          if(parsed.excluded){stats.excluded++;state="skipped"}
          else{
            schoolReads.add(t.d);
            for(const {id,hit} of parsed.hits){obs.get(id).hits.push({id,hit});touched.add(id);found.add(id)}
            for(const w of parsed.warnings){obs.get(w.id).warnings.push(w);touched.add(w.id)}
            for(const link of parsed.routes.slice(0,160))add(t.d,link.url,link.type,link.id,t.depth+1,link.lab);
            for(const id of unique([...t.labs,...t.ids])){
              const p=old.ids.get(id);
              if(!p||p.observe||p.field||p.keywords||!(p.lab===page.url||t.labs.has(id)))continue;
              const lab=labFieldCandidate({...p,lab:page.url,verifiedLabLink:true},page);
              if(lab)obs.get(id).labs.push(lab);
            }
          }
          // Independent previous parser, on the same fetched HTML. Never add its hits to the new score.
          scan(old,page,{labs:new Set()},()=>{},(p,h)=>{obs.get(p.id).control.push(h)});
        }
      }catch{state="parseError";stats.parseErrors++}
    }else stats[state]++;
    for(const id of touched)obs.get(id).attempts.push({url:page?.url||t.url,state:found.has(id)?"hit":state,source:t.type});
    t.done=true;stats.requests++;used.set(t.d,(used.get(t.d)||0)+1);
  }
  async function worker(){
    while(!stop()){
      const task=next();
      if(!task){if(!working.size)return;await sleep(300);continue}
      try{await process(task)}finally{working.delete(task.url);busy.delete(task.host)}
      await sleep(20);
    }
  }
  function snapshot(final){
    const rows=[],baseline=counts(),current=counts(),control=counts(),grades={},priorGrades={},groups={},coverage={},vsPrior={},vsControl={};
    let majors=0,fields=0,newMail=0,lostMail=0,manual=0;
    const observation={sample:0,linked:0,nameClues:0,conflicts:0,sameName:0,mailRisk:0};
    for(const p of people){
      const prior=p.previous,o=obs.get(p.id),r=decideCandidate(p,[o]);
      const legacy={points:[0,0,0,0,0,0]};
      const old=classify(p,o.control,legacy);
      const read=o.attempts.filter(a=>a.source!=="map"&&["read","hit"].includes(a.state)).length;
      const eligible=r.status==="candidate",warn=r.status==="manual";
      const grade=eligible?r.grade:warn||!read?non:"D";
      const oldGrade=p.observe?non:o.control.length?old.grade:read?"D":non;
      const points=eligible?r.points:[0,0,0,0,0,0];
      const scope=o.hits.length?"matched":warn?"manual":read?"linked":schoolReads.has(p.domain)?"indexOnly":o.attempts.length?"unreadable":"waiting";
      inc(coverage,scope);inc(grades,grade);inc(priorGrades,prior.grade);
      const before={matched:prior.scope==="matched",personal:["matched","linked"].includes(prior.scope),points:prior.points,grade:prior.grade};
      const after={matched:!!o.hits.length,personal:!!read,points,grade};
      if(p.observe){
        observation.sample++;
        if(read)observation.linked++;
        if(o.hits.length)observation.nameClues++;
        if(o.warnings.length)observation.conflicts++;
        if(!p.unique)observation.sameName++;
        if(!p.mailUnique||!p.campusMail)observation.mailRisk++;
      }else{
      tally(baseline,before);tally(current,after);
      tally(control,{matched:!!o.control.length,personal:!!o.control.length||o.attempts.some(a=>a.source==="seed"&&["read","hit"].includes(a.state)),grade:oldGrade,points:legacy.points});
      const g=groups[p.group]??={before:counts(),after:counts()};
      tally(g.before,before);tally(g.after,after);
      delta(vsPrior,prior.grade,grade);delta(vsControl,oldGrade,grade);
      if(!before.points[2]&&points[2])newMail++;
      if(before.points[2]&&!points[2])lostMail++;
      }
      if(warn)manual++;
      const extra={};
      if(eligible&&(points[2]||points[3])){
        const options=[...o.hits.map(h=>h.hit).filter(h=>h.major),...o.majors];
        if(!p.major&&unique(options.map(h=>h.major)).length===1){
          extra.major=options[0].major;extra.majorURL=options[0].url;majors++;
        }
        if(unique(o.labs.map(l=>l.field)).length===1){
          const lab=o.labs[0];extra.field=lab.field;extra.labName=lab.labName;extra.labURL=lab.url;fields++;
        }
      }
      rows.push({id:p.id,number:rows.length+1,name:p.name,school:p.rawSchool,faculty:p.faculty,mail:p.mail,home:p.home,lab:p.lab,
        group:p.group,previousGrade:prior.grade,previousScore:prior.best,legacyGrade:p.observe?undefined:oldGrade,legacyScore:p.observe?undefined:old.best,
        points,grade,best:r.best||0,bestURL:r.bestURL,flags:r.flags||r.warnings||[],read,scope,attempts:o.attempts,
        reason:warn?r.warnings[0]||"conflict":r.reason||(scope==="linked"?"noHit":scope),...extra});
    }
    return {rows,report:{started,until,at:now(),sourceStarted:1798664980843,readOnly:true,written:0,sample:people.length,
      detailRows:rows.length,domains:sites.size,groupSize,...stats,remainingURLs:tasks.size-stats.requests,coverage,
      baseline,current,control,observation,grades,priorGrades,vsPrior,vsControl,newMail,lostMail,manual,majors,fields,groups,final,
      timedOut:now()>=until-60000}};
  }
  async function checkpoint(){
    await lease.save({signature,obs,tasks,stats,schoolReads,used});
    const view=snapshot(false);
    await save(view);return view.report;
  }
  const first=await checkpoint();
  info(previous?"person100-resume":"person100-start",first);
  let writing=Promise.resolve(),failure;
  const timer=setInterval(()=>{
    if(stop())return;
    writing=writing.then(async()=>info("person100-progress",await checkpoint())).catch(e=>{failure=e;cancelled=true});
  },60000);
  try{
    await Promise.all(Array.from({length:8},worker));clearInterval(timer);await writing;
    if(failure)throw failure;
    if(closed()||!lease.valid())throw Error("closed");
    const result=snapshot(true);
    await save(result);await lease.finish();info("person100-finish",result.report);
    return result;
  }finally{cancelled=true;clearInterval(timer)}
}

export async function person100({env,state,store,closed,info}){
  if(closed()||Date.now()<openAt||Date.now()>=lastStart+span||
    env.RAILWAY_PROJECT_ID!=="f8bde49b-2021-4838-9812-bbca7f46d1cf"||
    env.RAILWAY_ENVIRONMENT_ID!=="b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe"||
    env.RAILWAY_SERVICE_ID!=="6698fe26-d4b6-4535-b3a1-ae908005cf70"||!env.RAILWAY_VOLUME_MOUNT_PATH)return;
  const dir=join(env.RAILWAY_VOLUME_MOUNT_PATH,"s-profile");
  const marker=join(dir,".person100-20261231-v1.once");
  const path=join(dir,".person100-20261231-v1.json");
  const started=Number(await readFile(marker,"utf8"));
  if(started!==1798696135053)throw Error("scope");
  const until=started+span;
  if(Date.now()>=until-60000)return;
  const lease=await acquirePerson100(dir,started,until,closed);
  if(!lease||closed())return;
  const prior=JSON.parse(await readFile(join(dir,".faculty-pending8-20261231.json"),"utf8"));
  if(prior.report.sample!==15604||prior.report.written!==0)throw Error("baseline");
  const {index}=prepare(state,store,[]);
  const plan=planPilot(index,prior);
  const {selected,shortage}=plan;
  selected.push(...observeB(index,prior,plan));
  if(selected.length!==100){
    info("person100-shortage",{started,until,selected:selected.length,shortage});throw Error("cohort");
  }
  const refs=new Map(prior.rows.map(r=>[r.id,r]));
  const people=selected.map(s=>{
    const previous=refs.get(s.id);
    const seed=unique([...s.seed,...previous.attempts.filter(a=>a.state==="hit"||a.state==="read").map(a=>a.url)]);
    return {...index.get(s.id),group:s.key,observe:!!s.observe,seed,previous};
  });
  const entries=unique([...directories,...entryPages(env.PROFESSOR_TEN_HOUR_SEEDS)]);
  const save=async value=>{
    if(closed()||!lease.valid())throw Error("lease");
    const data=JSON.stringify(value);
    await writeFile(path+".tmp",data,{mode:0o600});
    if(!lease.valid())throw Error("lease");
    await rename(path+".tmp",path);
    if(await readFile(path,"utf8")!==data)throw Error("journal");
  };
  const client=reader(()=>closed()||!lease.valid()||Date.now()>=until-60000,2500,true);
  await compare({people,entries,started,lease,read:client.read,closed,save,info});
}
