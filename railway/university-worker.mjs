import { reader, publicURL } from "./university-http.mjs";
import { parseUniversity } from "./university-parse.mjs";
import { saveGroup } from "./university-save.mjs";
import { inventory, wave, nkey, webDomain } from "./university-cohort.mjs";
import { digest } from "./professor-ai.mjs";
import {setTimeout as wait} from "node:timers/promises";

export const guides=[
 "https://www.u-tokyo.ac.jp/focus/ja/people/index.php",
 "https://www.ist.hokudai.ac.jp/staff/index_faculty50.html",
 "https://www.i.kyoto-u.ac.jp/faculty/professor/",
 "https://www.um.t.kyoto-u.ac.jp/ja/information/laboratory",
 "https://www.eng.osaka-u.ac.jp/department/",
 "https://www.isee.kyushu-u.ac.jp/staff.html",
 "https://researchers.adm.tottori-u.ac.jp/search?m=affiliation&l=ja",
 "https://www.uec.ac.jp/research/information/",
 "https://trios.tsukuba.ac.jp/ja/researchers/by_affiliation",
 "https://ridb.kanazawa-u.ac.jp/public/index.php",
 "https://www.is.tohoku.ac.jp/jp/laboratory/list_dept/",
 "https://profs.provost.nagoya-u.ac.jp/search?m=affiliation&l=ja",
 "https://seeds.office.hiroshima-u.ac.jp/search/group-search.html?lang=ja",
 "https://www.hiroshima-u.ac.jp/econ/Staff",
 "https://kuid-rm-web.ofc.kobe-u.ac.jp/search/?lang=ja",
 "https://er-web.ynu.ac.jp/search?m=affiliation&l=ja",
 "https://www.hiroshima-u.ac.jp/international_center/general/teachers",
 "https://hyoka.ofc.kyushu-u.ac.jp/search?m=affiliation&l=ja",
 "https://researchers.adm.niigata-u.ac.jp/search?m=affiliation&l=ja",
];
const prefix=wave+":first:";
const finish=wave+":complete";
const score=e=>(e.method==="profile"?10:e.method==="lab"?3:0)+Object.keys(e.values).length;
function best(results){
  const [a,...rest]=results.sort((x,y)=>score(y)-score(x));
  if(!a)return;
  const r={...a,values:{...a.values},proof:{}};
  for(const alt of rest)for(const [k,v] of Object.entries(alt.values)){
    if(!r.values[k]&&k!=="reference"){r.values[k]=v;r.proof[k]=alt.url}
  }
  return r;
}
export function summarizeRuns(jobs){
 const sum={processed:0,verified:0,prior:0,updated:0,held:0,fields:{},days:{},reasons:{},methods:{}};
 for(const {result:r,outcome} of jobs){
   for(const k of ["processed","verified","prior","updated","held"])sum[k]+=r[k];
   for(const k of ["fields","methods","days"])for(const [f,n] of Object.entries(r[k]||{}))sum[k][f]=(sum[k][f]||0)+n;
   for(const [,reason] of outcome)if(reason!=="verified")sum.reasons[reason]=(sum.reasons[reason]||0)+1;
 }
 return sum
}
async function completed(db){
 return (await db.prepare("SELECT data FROM professor_runs WHERE id LIKE ?").bind(prefix+"%").all()).results.map(r=>JSON.parse(r.data));
}
export async function launchUniversity(db,state,info,stopped,adapter){
 const prior=await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(finish).first();
 if(prior)return;
 const {index,ids}=await inventory(db,state,info);
 if(!adapter&&ids.size!==22629)throw Error("scope");
 const jobs=await completed(db),done=new Set(jobs.flatMap(t=>t.outcome.map(x=>x[0])));
 const queue=[];
 for(const [id,identity]of ids){
  if(done.has(id))continue;
  const item=index.get(id);
  if(item&&item.identity===identity)queue.push(item);
 }
 if(queue.length+done.size!==ids.size){
   info("university-unavailable",{count:ids.size-done.size-queue.length});
 }
 // Do not hold a catalog snapshot or database transaction during web I/O.
 return {run:()=>processWave(db,ids,queue,done,info,stopped,adapter)};
}
async function processWave(db,ids,queue,done,info,stopped,adapter) {
 const campuses=new Map(),client=adapter||reader(stopped);
 for(const item of queue){
   const d=item.domain;
   if(!campuses.has(d))campuses.set(d,{domain:d,items:[],names:new Map(),pages:new Map(),seen:new Set(),hits:new Map(),discovery:[],individual:[],records:[],requests:0,inflight:0});
   const c=campuses.get(d),n=nkey(item.name);
   c.items.push(item);
   if(!c.names.has(n))c.names.set(n,[]);
   c.names.get(n).push(item);
   for(const raw of item.urls.slice(0,6)){
     const h=publicURL(raw,d);
     if(!h)continue;
     if(!c.pages.has(h))c.pages.set(h,new Set());
     c.pages.get(h).add(n);
   }
 }
 let pending=[],saved=0,verified=0,parsed=0,errors=0,failed=false,finished=0;
 const progress=()=>info("university-progress",{total:ids.size,resumed:done.size,processed:done.size+saved,verifiedThisRun:verified,activeCampuses:campuses.size-finished,parsed,errors,...client.stats});
 progress();
 const clock=setInterval(progress,60000);
 clock.unref();
 let tail=Promise.resolve();
 const flush=(force=false)=>{
   if(!pending.length||(!force&&pending.length<100))return tail;
   const batch=pending.splice(0,160);
   const id="first:"+digest(batch.map(b=>b.item.id));
   tail=tail.then(async()=>{
     if(failed||stopped())return;
     for(let attempt=0;attempt<3;attempt++){
       try{
         const result=await saveGroup(db,ids,batch,id,info);
         saved+=result.processed;verified+=result.verified;
         return;
       }catch(e){
         if(attempt===2||e.message==="guard"||e.message==="readback"){failed=true;throw e}
         await wait(2000);
       }
     }
   });
   return tail;
 };
 function submit(c,item,reason){
   if(item.submitted)return;
   item.submitted=true;
   const evidence=best(c.hits.get(item.id)||[]);
   pending.push({item,evidence,reason:evidence?undefined:reason});
 }
 for(const c of campuses.values()){
   c.records=[...c.pages.keys()].sort((a,b)=>c.pages.get(b).size-c.pages.get(a).size);
   c.maxGuide=Math.min(180,Math.max(12,Math.ceil(c.items.length*.26)));
   c.maxPerson=Math.max(16,Math.min(c.items.length*2,2500));
   if(c.domain){
     for(const u of guides)if(webDomain(u)===c.domain)c.discovery.push([u,0]);
     c.discovery.push(["https://www."+c.domain+"/",0]);
     for(const h of c.discovery)c.seen.add(h[0]);
   }
   for(const url of c.pages.keys())c.seen.add(url);
   c.cursor=0;c.direct=0;c.guide=0;c.more=0;
 }
 const order=[...campuses.values()].sort((a,b)=>b.items.length-a.items.length);
 let cursor=0;
 function pick(){
   for(let i=0;i<order.length;i++){
     const c=order[cursor++%order.length];
     if(c.finished||c.inflight>=(c.items.length>160?4:1))continue;
     let url,level=0,linked;
     if(c.individual.length&&c.more<c.maxPerson){[url,level,linked]=c.individual.shift();c.more++}
     else if(c.discovery.length&&c.guide<c.maxGuide&&(c.guide<=Math.floor(c.direct/5)||c.direct>=c.records.length)){
       [url,level]=c.discovery.shift();c.guide++;
     }else if(c.direct<c.records.length){url=c.records[c.direct++]}
     if(!url){
       if(c.inflight)continue;
       c.finished=true;finished++;
       for(const item of c.items)submit(c,item,!c.domain?"noCampus":!item.unique?"ambiguous":!c.requests?"unreachable":!item.urls.length?"noDirectoryMatch":"notConfirmed");
       c.hits.clear();c.pages.clear();c.names.clear();c.seen.clear();c.individual=[];c.discovery=[];
       return {c};
     }
     if(!linked)linked=c.pages.get(url)||new Set();
     c.inflight++;
     return {c,url,level,linked};
   }
 }
 async function worker(){
  while(!failed&&!stopped()){
   if(pending.length>=100)await flush();
   const task=pick();
   if(!task)return;
   const {c,url,level,linked}=task;
   if(!url)continue;
   try{
     const page=await client.read(url,c.domain);
     if(!page)continue;
     c.requests++;
     const report=parseUniversity(page,c.domain,c.names,linked);
     parsed++;
     for(const [id,e]of report.evidence){
       if(!c.hits.has(id))c.hits.set(id,[]);
       const list=c.hits.get(id);
       if(list.length<6||e.method==="profile")list.push(e);
     }
     for(const [h,priority,name]of report.next){
       if(c.seen.has(h)||level>=4)continue;
       if(priority===0&&name&&c.individual.length<c.maxPerson){
          c.individual.push([h,level+1,new Set([name])]);c.seen.add(h);
       }else if(priority&&c.discovery.length<c.maxGuide){
          c.discovery.push([h,level+1]);c.seen.add(h);
       }
     }
     // Commit high-confidence personal pages early for large schools.
     if(c.items.length>100)for(const [id,e]of report.evidence){
       if(e.method==="profile"&&e.values.reference&&Object.keys(e.values).length>1){
         const item=c.names.get(e.name)?.find(i=>i.id===id);
         if(item&&item.urls.length<=1)submit(c,item);
       }
     }
   }catch{errors++}finally{c.inflight--}
  }
 }
 try{
   await Promise.all(Array.from({length:16},worker));
   while(!failed&&!stopped()&&pending.length)await flush(true);
   await tail;
   if(failed||stopped())return;
   progress();
   const all=await completed(db),sum=summarizeRuns(all);
   const checked=new Set(all.flatMap(t=>t.outcome.map(x=>x[0])));
   if(sum.processed!==checked.size||sum.processed!==sum.held+sum.verified||checked.size!==ids.size||
        [...checked].some(id=>!ids.has(id)))throw Error("scope");
   const results=(await db.prepare("SELECT id,data FROM professor_people").all()).results;
   const expected=new Set(all.flatMap(j=>j.outcome.filter(x=>x[1]==="verified").map(x=>x[0])));
   const confirmed=results.filter(row=>expected.has(row.id)&&JSON.parse(row.data).academicReview?.checkedAt).length;
   if(confirmed!==sum.verified)throw Error("readback");
   info("university-complete",{...sum,confirmed});
   await db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,0,?) ON CONFLICT(id) DO NOTHING").bind(finish,JSON.stringify({...sum,confirmed})).run();
 }finally{clearInterval(clock)}
}
