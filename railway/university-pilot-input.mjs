// Explicit entry point only. Importing this file does not launch a job.
// Use only the sealed outcome of the December 29 follow-up. No SQL writes.
import {cohort,webDomain} from "./university-cohort.mjs";
import {campaign,groups,targetSet} from "./university-census.mjs";
import {newPlan,entryPages} from "./university-route.mjs";
import {reader,publicURL,mapProfile} from "./university-http.mjs";
import {directories} from "./university-public-index.mjs";
import {duration,sample,runPilot,group,review500} from "./university-pilot.mjs";

export function selectPilot(ids,manual,index,sources,verified,planSize=undefined,previous=null){
  if(ids.size!==manual.length+verified.size)throw Error("incomplete");
  const profiles=new Map(),owners=new Map();
  const unverified=new Map(),mails=new Map(),refs=new Map(),links=new Map();
  for(const id of verified)if(!ids.has(id))throw Error("scope");
  for(const [id,reason,evidence] of manual){
    if(!ids.has(id)||unverified.has(id)||verified.has(id)||!Array.isArray(evidence))throw Error("scope");
    unverified.set(id,{reason,evidence});
  }
  const own=(map,k,id)=>{
    if(k)map.set(k,!map.has(k)||map.get(k)===id?id:null);
  };
  for(const row of sources){
    if(row.removed||!row.catalog)continue;
    const id=row.professor;
    own(mails,String(row.email||"").trim().toLowerCase(),id);
    for(const url of [row.reference,row.reviewUrl,row.lab]){
      const external=typeof url==="string"&&url.startsWith("https://researchmap.jp/")&&mapProfile(url).replace(/\/$/,"");
      if(external){
        own(owners,external,id);
        if(!profiles.has(id))profiles.set(id,new Set());
        profiles.get(id).add(external);
      }
      const u=publicURL(url,webDomain(url));
      if(!u)continue;
      own(refs,u,id);
      if(url!==row.reference||!unverified.has(id))continue;
      if(!links.has(id))links.set(id,new Set());
      links.get(id).add(u);
    }
  }
  const eligible=[];
  for(const [id,prior] of unverified){
    const p=index.get(id);
    if(!p||p.identity!==ids.get(id)||prior.reason==="changed")continue;
    eligible.push(p);
  }
  const plan=newPlan(eligible,[]),rows=[];
  for(const p of eligible){
    const routed=plan.people.get(p.id);
    if(!routed)continue;
    const home=[...(links.get(p.id)||[])].find(u=>webDomain(u)===routed.domain)||"";
    const mailUnique=!!p.mail&&mails.get(p.mail)===p.id;
    const homeUnique=!!home&&refs.get(home)===p.id;
    const candidates=[...(profiles.get(p.id)||[])];
    const mapHint=candidates.length===1&&owners.get(candidates[0])===p.id&&p.unique&&!routed.inferred?candidates[0]:"";
    rows.push({...routed,mapHint,...unverified.get(p.id),home,mailUnique,homeUnique});
  }
  if(previous){
    if(planSize!==review500)throw Error("scope");
    return matchPrevious(rows,previous);
  }
  return sample(rows,planSize);
}

// Restore the exact signed-off population and positions, never backfill a missing record.
export function matchPrevious(rows,previous){
  const {report,rows:prior}=previous;
  if(report.started!==1798631626247||report.until!==1798638826247||!report.final||!report.allProcessed||
     report.detailRows!==500||prior.length!==500||new Set(prior.map(r=>r.id)).size!==500)throw Error("baseline");
  const byId=new Map(rows.map(r=>[r.id,r]));
  const ordered=[...prior].sort((a,b)=>a.number-b.number);
  return ordered.map((r,i)=>{
    const person=byId.get(r.id);
    if(!person||person.verified||person.merged||person.manual||r.number!==i+1||
       !["S","A","B","C","D"].includes(r.grade)||!Number.isInteger(r.best)||r.best<0||r.best>100)throw Error("stale");
    return {...person,stratum:group(person),previousGrade:r.grade,previousScore:r.best};
  });
}

// Caller must supply a successful final proof receipt and a current read-only snapshot.
// Count setup time in the 30-minute limit, including sample preparation.
export async function preparePilot(db,state,receipt,started){
  if(!Number.isSafeInteger(started)||started>Date.now()||Date.now()>=started+duration-30000)throw Error("deadline");
  if(!receipt?.consistent||!receipt.readback||receipt.targetPresent!==15586||
    receipt.cutoff!==Date.parse("2026-12-30T05:33:36Z")||!Number.isSafeInteger(receipt.finished)||
    receipt.finished>started||receipt.finished<Date.parse("2026-12-29T20:04:00Z")||
    receipt.targetVerified!==receipt.confirmed||receipt.remaining+receipt.confirmed!==15586)throw Error("unfinished");
  const ids=await targetSet(db);
  const manual=(await groups(db,campaign+":manual-20261230:")).flat();
  const verified=new Set();
  for(const id of ids.keys()){
    const p=state.people.get(id);
    if(!p)throw Error("missing");
    if(p.academicReview?.url&&!p.merged)verified.add(id);
  }
  if(ids.size!==15586||manual.length!==receipt.remaining||verified.size!==receipt.confirmed)throw Error("stale");
  const people=selectPilot(ids,manual,cohort(state).index,state.sources.values(),verified);
  if(Date.now()>=started+duration-30000)throw Error("deadline");
  return people;
}

export async function pilotOnce({db,state,receipt,seeds,closed,info}){
  const started=Date.now();
  const people=await preparePilot(db,state,receipt,started);
  const entries=[...new Set([...directories,...entryPages(seeds)])];
  let settled=false;
  const stop=()=>settled||closed()||Date.now()>=started+duration-30000;
  const client=reader(stop,3000);
  if(stop())throw Error("shutdown");
  info("pilot-start",{started,until:started+duration,sample:100,readOnly:true});
  try{
    const report=await runPilot({people,started,read:client.read,entries,closed,
      progress:x=>info("pilot-progress",x)});
    info("pilot-finish",report);
    return report;
  }finally{settled=true}
}
