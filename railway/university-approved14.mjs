// A single administrator-approved selection, anchored to the sealed pending8 report.
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {change} from "./professor-store.mjs";
import {prepare} from "./university-pending8.mjs";
import {official,formalList} from "./professor-publication.mjs";
import {publicURL} from "./university-http.mjs";
import {campus} from "./university-cohort.mjs";
import {keywordStats} from "./professor-keywords.mjs";
import {digest} from "./professor-ai.mjs";

const run=1798664980843, finished=1798667562091;
const batch="pending8-"+run+"-approved-sa";
const check=(ok,reason)=>{if(!ok)throw Error(reason)};
export function approvedRows({report:f,rows}){
  check(f?.started===run&&f.at===finished&&f.until===1798693200000&&f.final===true&&
    f.readOnly===true&&f.written===0&&f.queueDrained===true&&f.remaining===0&&f.verified===9634&&
    f.sample===15604&&f.detailRows===f.sample&&rows.length===f.sample&&f.pages===7429&&
    f.grades.S===2&&f.grades.A===12&&new Set(rows.map(r=>r.id)).size===rows.length,"scope");
  const selected=rows.filter(r=>r.grade==="S"||r.grade==="A");
  check(selected.length===14&&selected.filter(r=>r.grade==="S").length===2,"selection");
  return selected;
}
export function validateRow(r,p){
  check(p&&p.id===r.id&&p.unique&&p.mailUnique&&p.campusMail&&!p.inferred&&p.domain&&
    p.name&&p.name===r.name&&p.rawSchool&&p.rawSchool===r.school&&p.mail===r.mail&&
    p.faculty===r.faculty&&campus(r.mail)===p.domain,"identity");
  check(r.scope==="matched"&&r.read>0&&r.flags?.length===0&&!r.conflictTypes?.length&&
    r.bestURL&&publicURL(r.bestURL,p.domain)===r.bestURL&&
    r.attempts.some(a=>a.state==="hit"&&a.url===r.bestURL),"evidence");
  const x=r.points;
  check(x?.length===6&&x[0]===20&&x[1]===20&&x[2]===40&&x.slice(3).every(n=>n===0||n===10)&&
    r.best===Math.min(100,x.reduce((a,b)=>a+b,0))&&
    (r.grade==="S"?r.reason==="strong"&&x[3]===10:r.grade==="A"&&r.reason==="review"),"points");
}
export async function publishSelection({db,state,store,env,info,closed}){
  const allowed=()=>!closed()&&Date.now()>=Date.parse("2026-12-31T05:28:00Z")&&Date.now()<Date.parse("2026-12-31T06:15:00Z")&&
    env.RAILWAY_SERVICE_ID==="6698fe26-d4b6-4535-b3a1-ae908005cf70"&&
    env.RAILWAY_ENVIRONMENT_ID==="b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe"&&
    env.RAILWAY_PROJECT_ID==="f8bde49b-2021-4838-9812-bbca7f46d1cf"&&!!env.RAILWAY_VOLUME_MOUNT_PATH;
  if(!allowed())return;
  const receipt=()=>db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(batch).first();
  if(await receipt()){info("approved14-skip",{run,alreadyCommitted:true});return}
  const bytes=await readFile(join(env.RAILWAY_VOLUME_MOUNT_PATH,"s-profile",".faculty-pending8-20261231.json"),"utf8");
  const selected=approvedRows(JSON.parse(bytes));
  const {index,verified}=prepare(state,store,[]);
  const pending=index.size,changes=new Map(),proofs=[],issues={};
  for(const r of selected){
    const old=state.people.get(r.id);
    try{
      check(old&&!old.merged&&!official(old),"changed");
      validateRow(r,index.get(r.id));
      const prior=old.academicReview;
      check(!prior?.checkedAt||prior.checkedAt<=finished,"newer");
      const review={...prior,source:prior?.source||{},values:{...prior?.values},web:{...prior?.web},
        url:r.bestURL,method:"pending8-approved",checkedAt:finished,date:"2026-12-31",
        approval:{batch,run,grade:r.grade,points:r.points,at:Date.now()}};
      changes.set(r.id,{...old,academicReview:review});
      proofs.push({id:r.id,url:r.bestURL,grade:r.grade,score:r.best,points:r.points});
    }catch(e){
      const reason=["identity","changed","evidence","points","newer"].includes(e.message)?e.message:"invalid";
      issues[reason]=(issues[reason]||0)+1;
    }
  }
  info("approved14-check",{run,verified,pending,eligible:changes.size,issues,department:proofs.filter(p=>p.points[3]).length});
  check(changes.size===14&&allowed(),"precheck");
  const data=JSON.stringify({batch,run,finished,selection:digest(selected),proofs});
  const marker=db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?)").bind(batch,run,data);
  await change(db,state,{actor:"system",action:"授权转入正式教授库",reason:"12月31日全量复查 S 级 2 人、A 级 12 人，经授权转入正式库",batch,extra:[marker]},
    s=>{for(const [id,p] of changes)s.people.set(id,p)});
  const read=await db.prepare("SELECT id,data FROM professor_people").all();
  const people=new Map(read.results.map(({id,data})=>[id,JSON.parse(data)]));
  check((await receipt())?.data===data&&people.size===state.people.size,"journal");
  for(const [id,p] of changes)check(JSON.stringify(people.get(id))===JSON.stringify(p),"readback");
  const live={...state,people};
  const visible=new Set(formalList(live,store,true).map(x=>x.profile.id));
  const waiting=new Set(formalList(live,store,"pending").map(x=>x.profile.id));
  check(visible.size===verified+14&&waiting.size===pending-14&&
    selected.every(r=>visible.has(r.id)&&!waiting.has(r.id)),"publication");
  info("approved14-finish",{run,readback:changes.size,officialBefore:verified,official:visible.size,
    pendingBefore:pending,pending:waiting.size,all:people.size,excludedFromPending:14,
    grades:{S:2,A:12},keywords:keywordStats(live),journal:true});
}
