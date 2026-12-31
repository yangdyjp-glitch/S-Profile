import {join} from "node:path";
import {writeFile,readFile,rename} from "node:fs/promises";
import {displayName} from "./professor-display-name.mjs";
import {nkey,webDomain} from "./university-cohort.mjs";
import {publicURL,mapProfile} from "./university-http.mjs";
import {discover,supplement,enrichment} from "./university-review-links.mjs";
import {extract,classify,summarizePilot,reviewDuration} from "./university-pilot.mjs";

const baselineFile=".faculty-check-v2-20261230.json";
const file=".faculty-check-v3-20261231.json";
export async function saveDetails(dir,snapshot){
  const path=join(dir,file),data=JSON.stringify(snapshot);
  await writeFile(path+".tmp",data,{mode:0o600});
  await rename(path+".tmp",path);
  if(await readFile(path,"utf8")!==data)throw Error("journal");
}
export async function readDetails(dir,previous=false){
  try{return JSON.parse(await readFile(join(dir,previous?baselineFile:file),"utf8"))}
  catch(e){if(e.code==="ENOENT")return null;throw Error("journal")}
}
export async function reviewPage(env,input){
  const root=env.RAILWAY_VOLUME_MOUNT_PATH;
  if(!root)return {total:0,rows:[]};
  const full=input.run==="individual"||input.run==="four"||input.run==="pending8";
  let snapshot;
  try{snapshot=JSON.parse(await readFile(join(root,"s-profile",input.run==="individual"?".individual-v1.json":input.run==="four"?".faculty-four-v1.json":input.run==="person100"?".person100-20261231-v1.json":input.run==="pending8"?".faculty-pending8-20261231.json":input.run==="previous"?baselineFile:file),"utf8"))}
  catch(e){if(e.code==="ENOENT")return {total:0,rows:[]};throw Error("journal")}
  const term=nkey(String(input.q||"").slice(0,100));
  const rows=snapshot.rows.filter(r=>(!full||!input.scope||r.scope===input.scope)&&(input.delta!=="title"||r.titleEffect)&&(!input.grade||r.grade===input.grade)&&
    (!term||[r.name,r.school,r.faculty,r.mail].some(s=>nkey(s||"").includes(term))));
  rows.sort((a,b)=>b.best-a.best||a.number-b.number);
  const start=Math.max(0,Math.min(full?rows.length:500,Math.trunc(+input.page||0)*20));
  return {report:snapshot.report,total:rows.length,rows:rows.slice(start,start+20).map(({id,...row})=>row)};
}

export async function checkDetails({people,started,read,entries,closed,save,progress,restored=null,now=Date.now}){
  if(people.length!==500||new Set(people.map(p=>p.id)).size!==500||!Number.isSafeInteger(started)||started>now())throw Error("scope");
  const until=started+reviewDuration, cache=new Map(), schools=new Map();
  const rows=[],result=people.map(p=>({stratum:p.stratum,status:"unexamined",hits:0,read:0}));
  const stats={pages:0,denied:0,failed:0,parseErrors:0,reused:0,mapPages:0};
  if(restored){
    if(restored.report.started!==started||restored.report.until!==until||restored.report.final||
       restored.rows.length!==restored.report.detailRows)throw Error("journal");
    for(const row of restored.rows){
      const x=result[row.number-1];
      if(!x||x.status!=="unexamined"||people[row.number-1].id!==row.id)throw Error("stale");
      Object.assign(x,{status:"done",grade:row.grade,reason:row.reason,flags:row.flags,read:row.read,
        hits:row.attempts.some(a=>a.state==="hit")?1:0});
      rows.push(row);
    }
    for(const k of Object.keys(stats))stats[k]=restored.report[k];
  }
  for(const u of entries){
    const d=webDomain(u);
    if(!publicURL(u,d))continue;
    if(!schools.has(d))schools.set(d,[]);
    schools.get(d).push(u);
  }
  let stopped=false,cursor=0,journal=Promise.resolve();
  const stop=()=>stopped||closed()||now()>=until-30000;
  async function load(u,d){
    if(cache.has(u)){stats.reused++;return cache.get(u)}
    const work=(async()=>{
      const trace={};
      let page;
      try{page=await read(u,d,trace)}catch{}
      if(!page){
        const why=trace.denied?"denied":"failed";stats[why]++;return {why};
      }
      if(!(d==="researchmap.jp"?mapProfile(page.url):publicURL(page.url,d))){stats.failed++;return {why:"failed"}}
      stats.pages++;if(d==="researchmap.jp")stats.mapPages++;
      return {page};
    })();
    cache.set(u,work);
    if(cache.size>36)cache.delete(cache.keys().next().value);
    return work;
  }
  function comparison(){
    const delta={paired:0,up:0,down:0,same:0,byTitle:0,titleUp:0,titleDown:0,
      titleMissing:0,titleVaries:0,mailMatched:0,departmentMatched:0,byTitleGrades:{},previousGrades:{}};
    const grades="SABCD";
    for(const r of rows){
      if(r.titleNote==="absent")delta.titleMissing++;
      if(r.titleNote==="varies")delta.titleVaries++;
      if(r.points[2])delta.mailMatched++;
      if(r.points[3])delta.departmentMatched++;
      if(!r.previousGrade)continue;
      delta.paired++;
      const move=grades.indexOf(r.previousGrade)-grades.indexOf(r.grade);
      delta[move>0?"up":move<0?"down":"same"]++;
      const titleMove=grades.indexOf(r.legacyGrade)-grades.indexOf(r.grade);
      if(titleMove){
        delta.byTitle++;
        delta[titleMove>0?"titleUp":"titleDown"]++;
        const k=r.legacyGrade+"_"+r.grade;
        delta.byTitleGrades[k]=(delta.byTitleGrades[k]||0)+1;
      }
      const key=r.previousGrade+"_"+r.grade;
      delta.previousGrades[key]=(delta.previousGrades[key]||0)+1;
    }
    return delta;
  }
  function snapshot(final){
    const report={started,until,at:now(),sample:500,readOnly:true,written:0,...stats,...summarizePilot(result),
      comparison:comparison(),detailRows:rows.length,allProcessed:rows.length===500,final,
      mapAttempted:rows.filter(r=>r.attempts.some(a=>mapProfile(a.url))).length,
      mapRestricted:rows.filter(r=>r.attempts.some(a=>mapProfile(a.url)&&a.state==="denied")).length,
      mapMatched:rows.filter(r=>r.attempts.some(a=>a.state==="supplement")).length,
      majors:rows.filter(r=>r.major).length,fields:rows.filter(r=>r.field).length};
    if((report.counts.done||0)!==rows.length)throw Error("journal");
    const s={report,rows:rows.slice()};
    journal=journal.then(async()=>{await save(s);if(!final)progress(report)});
    return journal.then(()=>report);
  }
  async function worker(){
    while(!stop()&&cursor<people.length){
      const i=cursor++,p=people[i],x=result[i],d=p.domain;
      if(x.status==="done")continue;
      x.status="partial";
      const hits=[],seen=new Set(),visited=new Set(),attempts=[],extra={majors:[],labs:[]},labs=new Set(),maps=new Set();
      const seeds=schools.get(d)||[], offset=seeds.length?i%seeds.length:0;
      const queue=[...new Set([p.home,...(p.evidence||[]),p.lab,...(p.urls||[]),...seeds.slice(0,3),
        ...seeds.slice(offset,offset+5),"https://www."+d+"/"].filter(Boolean).map(h=>publicURL(h,d)).filter(Boolean))];
      const push=(links,first=false)=>{
        for(const url of links){
          if(!url||seen.has(url))continue;
          const at=queue.indexOf(url);
          if(at>=0){if(!first)continue;queue.splice(at,1)}
          if(first)queue.unshift(url);else queue.push(url);
        }
      };
      // Use an exact, single-owner public profile URL as a supplement only.
      const hint=p.unique&&!p.inferred&&p.faculty?mapProfile(p.mapHint):"";
      if(hint){maps.add(hint);queue.splice(Math.min(2,queue.length),0,hint)}
      let parseError=false;
      while(!stop()&&queue.length&&seen.size<18){
        const u=queue.shift();if(seen.has(u))continue;seen.add(u);
        const map=maps.has(u);
        const {page,why}=await load(u,map?"researchmap.jp":d);
        if(stop())return;
        if(!page){attempts.push({url:u,state:why});continue}
        if(visited.has(page.url))continue;
        visited.add(page.url);x.read++;
        const item={url:page.url,state:"read"};attempts.push(item);
        try{
          if(map){
            const a=supplement(p,page);
            if(a){extra.majors.push({major:a.major,url:page.url});item.state="supplement"}
            continue;
          }
          const e=extract(p,page);
          const related=discover(p,page,e.evidence);
          for(const lab of related.labs){
            labs.add(lab);
            if(visited.has(lab)&&cache.has(lab)&&(!p.lab||publicURL(p.lab,d)===lab)){
              const prior=await cache.get(lab);
              if(prior.page)extra.labs.push(prior.page);
            }
          }
          for(const link of related.maps)maps.add(link);
          if(labs.has(u)&&(!p.lab||publicURL(p.lab,p.domain)===page.url))extra.labs.push(page);
          if(e.evidence.length){
            item.state="hit";hits.push(...e.evidence);x.hits=hits.length;
          }
          push([...e.sources,...related.sections].slice(0,8));
          push([...related.maps,...related.labs,...e.next,...related.direct].slice(0,8),true);
        }catch{item.state="parseError";parseError=true;stats.parseErrors++}
      }
      if(stop())return;
      const details={points:[0,0,0,0,0,0]};
      Object.assign(x,classify(p,hits,details));
      const legacy=classify(p,hits,null,true);
      Object.assign(details,{previousGrade:p.previousGrade,previousScore:p.previousScore,
        legacyGrade:legacy.grade,legacyScore:legacy.best,titleEffect:x.grade!==legacy.grade});
      if(!x.hits&&p.unique&&!p.inferred){
        if(parseError)x.reason="parseError";
        else if(!x.read)x.reason=attempts.some(a=>a.state==="denied")?"restricted":attempts.length?"unreachable":"noLink";
      }
      const suggestions=enrichment(p,hits,extra,x.flags);
      const name=displayName(p.name);
      rows.push({id:p.id,number:i+1,name:name.value||"姓名待核对",school:p.rawSchool||p.school,faculty:p.faculty,
        mail:p.mail,home:publicURL(p.home,p.domain),lab:publicURL(p.lab,p.domain),grade:x.grade,best:x.best,reason:x.reason,
        flags:x.flags,read:x.read,attempts,...details,...suggestions});
      x.status="done";
      if(rows.length%10===0)await snapshot(false);
    }
  }
  try{
    await snapshot(false);
    await Promise.all(Array.from({length:4},worker));
    if(closed())throw Error("shutdown");
    return await snapshot(true);
  }finally{stopped=true}
}
