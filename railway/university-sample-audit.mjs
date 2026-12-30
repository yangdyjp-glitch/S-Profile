// Bounded diagnostic of a sealed review. No profile writes, no new links, no names or URLs in telemetry.
import {join} from "node:path";
import {writeFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {readDetails} from "./university-review-detail.mjs";
import {reader,publicURL,mapProfile} from "./university-http.mjs";
import {webDomain,nkey} from "./university-cohort.mjs";
import {extract} from "./university-pilot.mjs";
import {discover} from "./university-review-links.mjs";
const {parse}=createRequire(import.meta.url)("next/dist/compiled/node-html-parser");
const codes=["conflict","sameName","mailUnproven","roleMissing","noSchool","partial","linkedEvidence","noHit","restricted","unreachable","noLink","parseError"];
const tally=(rows,key)=>rows.filter(r=>r[key]).length;
export function pick(rows){
  const b=rows.filter(r=>r.grade==="B").sort((a,b)=>a.number-b.number);
  const c=rows.filter(r=>r.grade==="C").sort((a,b)=>b.best-a.best||a.number-b.number);
  if(rows.length!==500||b.length!==2||c.length!==101||new Set(rows.map(r=>r.id)).size!==500)throw Error("scope");
  const selected=new Set(b);
  for(const reason of ["mailUnproven","roleMissing","sameName","conflict","mailUnproven","mailUnproven"]){
    const r=c.find(r=>!selected.has(r)&&r.reason===reason);
    if(r)selected.add(r);
  }
  for(const r of c){if(selected.size===8)break;selected.add(r)}
  return [...selected];
}
function aggregate(rows){
  const f=pred=>rows.filter(pred).length;
  return {n:rows.length,hasMail:tally(rows,"mail"),hasFaculty:tally(rows,"faculty"),hasLab:tally(rows,"lab"),
    hasHome:tally(rows,"home"),anyHit:f(r=>r.attempts.some(a=>a.state==="hit")),
    mailPoints:f(r=>r.points[2]>0),facultyPoints:f(r=>r.points[3]>0),homePoints:f(r=>r.points[4]>0),
    crossPoints:f(r=>r.points[5]>0),mapAttempt:f(r=>r.attempts.some(a=>!!mapProfile(a.url))),
    homeRead:f(r=>r.home&&r.attempts.some(a=>a.url===r.home&&["hit","read"].includes(a.state))),
    labRead:f(r=>r.lab&&r.attempts.some(a=>a.url===r.lab&&["hit","read"].includes(a.state)))};
}
const plain=s=>String(s||"").normalize("NFKC").toLowerCase();
const emails=s=>new Set((plain(s).replace(/\s*(?:\[at\]|\(at\)|【at】|\[アットマーク\]|\(アットマーク\)|\{at\}|＠|@)\s*/g,"@").replace(/\s*(?:\[dot\]|\(dot\)|【dot】)\s*/g,".").match(/[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}/g)||[]));
const role=/教授|助教|講師|professor|lecturer/i;
function target(s,mail){return !!mail&&emails(s).has(mail)}
export function inspect(r,page){
  const p={...r,domain:webDomain(page.url),unique:!r.flags.includes("sameName"),inferred:r.flags.includes("noSchool")};
  const e=extract(p,page).evidence;
  const links=discover(p,page,e);
  const root=parse(page.html);
  for(const el of root.querySelectorAll("script,style,noscript,template,nav,footer,iframe,[hidden],svg"))el.remove();
  const body=(root.querySelector("body")||root);
  const text=body.structuredText;
  const mail=plain(r.mail).trim(),name=nkey(r.name),faculty=nkey(r.faculty).replace(/^大学院/,"");
  const named=s=>name.length>=2&&nkey(s).includes(name);
  const department=s=>faculty.length>=4&&nkey(s).includes(faculty);
  const mailto=el=>el.querySelectorAll("a[href]").some(a=>{
    const h=a.getAttribute("href")||"";
    if(!/^mailto:/i.test(h))return false;
    try{return !!mail&&plain(decodeURIComponent(h.slice(7).split("?")[0])).trim()===mail}catch{return false}
  });
  const blocks=body.querySelectorAll("tr,li,article,.person,.staff-item,.member-item,.researcher,.profile,.card-body,section,dd,p").slice(0,2200)
    .filter(b=>b.text.length<=550&&named(b.text));
  const header=root.querySelectorAll("title,h1,h2,h3,.profile-name,.name").some(b=>b.text.length<=120&&named(b.text));
  const matches=e.filter(h=>h.exactMail);
  return {
    name:named(text),header,profile:e.some(h=>h.kind==="profile"),row:e.some(h=>h.kind==="directory"),
    role:e.some(h=>!!h.role),roleBlock:blocks.some(b=>role.test(b.text)),
    mail:target(text,mail),mailto:mailto(body),mailBlock:blocks.some(b=>target(b.structuredText,mail)||mailto(b)),
    mailHit:matches.length>0,mailRole:matches.some(h=>h.role),mailConflict:e.some(h=>h.mailConflict),
    roleConflict:e.some(h=>h.ambiguous)||new Set(e.map(h=>h.role).filter(Boolean)).size>1,
    faculty:department(text),facultyBlock:blocks.some(b=>department(b.text)),facultyHit:e.some(h=>h.department),
    core:e.some(h=>h.kind==="profile"&&h.role&&h.exactMail&&h.department&&!h.ambiguous&&!h.mailConflict),
    hasMajor:/専攻/.test(text),majorHit:e.some(h=>h.affiliationCandidate),
    mapLink:body.querySelectorAll("a[href]").some(a=>!!mapProfile(a.getAttribute("href"))),
    mapEligible:links.maps.length>0,labEligible:links.labs.length>0,
    labHeading:body.querySelectorAll("h1,h2,h3,b,strong").some(el=>/研究室$/.test(el.text.trim())&&el.text.length<45)
  };
}
export async function checkOne(r,read,stop){
  const attempts=r.attempts.filter(a=>["hit","read"].includes(a.state)&&publicURL(a.url,webDomain(a.url)));
  const unique=[...new Set([r.bestURL,...attempts.filter(a=>a.state==="hit").map(a=>a.url),r.home,r.lab]
    .filter(u=>u&&attempts.some(a=>a.url===u)))].slice(0,3);
  const result={number:r.number,grade:r.grade==="B"?"B":"C",score:r.best,points:r.points,
    reason:codes.includes(r.reason)?r.reason:"other",hasMail:!!r.mail,hasFaculty:!!r.faculty,
    shared:r.flags.includes("sameName"),planned:unique.length,read:0,denied:0,failed:0,parseErrors:0,signals:[],best:[]};
  const all=new Set();
  for(const url of unique){
    if(stop())break;
    const trace={},page=await read(url,webDomain(url),trace);
    if(!page){if(trace.denied)result.denied++;else result.failed++;continue}
    result.read++;
    try{
      const signals=Object.entries(inspect(r,page)).filter(([,v])=>v).map(([k])=>k);
      if(url===r.bestURL)result.best=signals;
      for(const s of signals)all.add(s);
    }catch{result.parseErrors++}
  }
  result.signals=[...all];
  return result;
}
export async function auditSample(env,info,closed){
  const limit=Date.parse("2026-12-30T16:00:00Z");
  if(!env.RAILWAY_VOLUME_MOUNT_PATH||env.RAILWAY_ENVIRONMENT_ID!=="b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe"||
    env.RAILWAY_SERVICE_ID!=="6698fe26-d4b6-4535-b3a1-ae908005cf70"||Date.now()>=limit||closed())return;
  const dir=join(env.RAILWAY_VOLUME_MOUNT_PATH,"s-profile");
  const {report,rows}=await readDetails(dir);
  if(report.started!==1798631626247||report.until!==1798638826247||!report.final||report.detailRows!==500||!report.allProcessed)throw Error("scope");
  const sample=pick(rows);
  if(sample.some(r=>!Number.isInteger(r.number)||r.number<1||r.number>500||!Number.isInteger(r.best)||r.best<0||r.best>100||
      !Array.isArray(r.points)||r.points.length!==6||r.points.some(v=>![0,10,20,40].includes(v))))throw Error("scope");
  try{await writeFile(join(dir,".faculty-sample-audit-v1.once"),"1",{mode:0o600,flag:"wx"})}
  catch(e){if(e.code==="EEXIST")return;throw e}
  const until=Math.min(Date.now()+480000,limit);
  const stop=()=>closed()||Date.now()>=until-30000;
  const client=reader(stop,3000);
  info("sample-audit-start",{size:sample.length,all:aggregate(rows),B:aggregate(rows.filter(r=>r.grade==="B")),C:aggregate(rows.filter(r=>r.grade==="C"))});
  let cursor=0,done=0;
  async function worker(){
    while(cursor<sample.length&&!stop()){
      const r=sample[cursor++],out=await checkOne(r,client.read,stop);
      info("sample-audit-case",out);done++;
    }
  }
  await Promise.all([worker(),worker()]);
  info("sample-audit-end",{done,...client.stats});
}
