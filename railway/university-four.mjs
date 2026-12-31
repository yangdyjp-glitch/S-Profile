// One snapshot per run. A separate private report and encrypted recovery journal.
// No professor writes, deduplication, external search queries or mail delivery.
import {join} from "node:path";
import {readFile,writeFile,rename} from "node:fs/promises";
import {acquireFour} from "./university-recovery.mjs";
import {prepare,runQueue} from "./university-pending8.mjs";
import {rating,nameOf} from "./university-pending-scan.mjs";
import {entryPages,schoolDomain} from "./university-route.mjs";
import {directories} from "./university-public-index.mjs";
import {reader,publicURL} from "./university-http.mjs";
import {university} from "../lib/profile/universities.mjs";
import {schoolKey} from "./professor-names.mjs";
import {nkey,webDomain} from "./university-cohort.mjs";
import {shared} from "./professor-records.mjs";

const begin=Date.parse("2026-12-31T13:30:00Z"),deadline=Date.parse("2027-01-03T14:00:00Z");
const extra=[
  "https://www.acs.i.kyoto-u.ac.jp/member.html",
  "https://www.soc.hit-u.ac.jp/teaching/fss/seminar/?choice=officehours_r",
  "https://www.kansai-u.ac.jp/Fc_let/graduate/staff/first_bunka.html",
  "https://www.hmnsoc.shimane-u.ac.jp/staff_list/kenkou_koudoukagaku.html",
  "https://www.zaiko.kyushu-u.ac.jp/members",
  "https://www.math.sci.isct.ac.jp/page_03.html"
];
const generic=/^(?:jimu|kyomu|admission|support|secretary|sec\d|office|lab[-_.]|gakumu|staff|contact|info[-_.@]|webmaster)|[-_.](?:office|lab|info|sec|group)@/i;
export function evaluate(p){
  const mapped=schoolDomain(p.school);
  const exactName=p.key===nameOf(p.name)&&p.key.length>=2&&p.key.length<=70&&
    !/[\d@]|不明|待核|研究室|キャンパス|事務|教務|窓口/.test(p.name);
  const validMail=!!p.mail&&!shared(p.mail)&&!generic.test(p.mail)&&p.mailUnique&&p.campusMail;
  const hits=p.hits.map(h=>({...h,department:h.currentUnit===true,
    exactMail:!!(validMail&&h.personal&&h.exactMail)}));
  const tied=h=>mapped?mapped===p.domain||mapped==="keio.ac.jp"&&p.domain==="keio.jp"||
    mapped==="waseda.jp"&&p.domain==="waseda.ac.jp":h.schoolShown;
  const proof=hits.find(h=>exactName&&p.unique&&!p.inferred&&tied(h)&&h.exactMail&&h.department&&
    !h.mailConflict&&publicURL(h.url,p.domain));
  const r=rating({...p,hits,inferred:p.inferred||!hits.some(tied)});
  if(proof&&!hits.some(h=>h.mailConflict)){
    Object.assign(r,{grade:"S",reason:"strong",bestURL:proof.url,evidenceAt:proof.at,
      points:[20,20,40,10,0,0],best:90});
  }else if(r.grade==="S"){
    r.grade="A";r.reason="review";
  }
  return r;
}
export function scopeFor(state,store,entries,previous){
  const ctx=prepare(state,store,entries);
  for(const site of ctx.sites.values())site.four=true;
  // Existing IDs supply candidate URLs only. No old grade or match is carried forward.
  for(const row of previous||[]){
    const p=ctx.index.get(row.id);
    if(!p?.domain)continue;
    const leads=[row.bestURL,...(row.attempts||[]).filter(a=>a.state==="hit").map(a=>a.url)];
    p.urls=[...new Set([...leads.map(u=>publicURL(u,p.domain)),...p.urls].filter(Boolean))];
  }
  // Preserve just the pending review inputs across deploys. Never retain student associations.
  for(const p of ctx.index.values()){
    delete p.keywords;delete p.field;delete p.labName;
  }
  return ctx;
}
// Look up names on campus rosters when the source URL or email cannot route a row.
// Exact institutional synonyms are for discovery only. Never rewrite a school or email.
export function discoverMissing(ctx){
  if(ctx.discovery)return [];
  const bySchool=new Map(),routes=[];
  const counts={missing:0,schoolDirectory:0,invalidName:0,noSchool:0,noDomain:0};
  const canonical=p=>university(p.rawSchool)?.ja;
  for(const p of ctx.index.values()){
    if(!p.domain||p.inferred||!p.campusMail)continue;
    const school=canonical(p);
    if(!school)continue;
    if(!bySchool.has(school))bySchool.set(school,new Map());
    const votes=bySchool.get(school);
    votes.set(p.domain,(votes.get(p.domain)||0)+1);
  }
  for(const p of ctx.index.values()){
    if(p.domain)continue;
    counts.missing++;
    const school=canonical(p);
    if(!school){counts.noSchool++;continue}
    if(p.key.length<2||p.key.length>70||/[\d@]|不明|待核|キャンパス|事務|窓口/.test(p.name)){
      counts.invalidName++;continue;
    }
    const votes=bySchool.get(school);
    let d=schoolDomain(schoolKey(school));
    if(!d&&votes?.size===1&&[...votes.values()][0]>=4)d=[...votes.keys()][0];
    if(!d){counts.noDomain++;continue}
    if(!ctx.sites.has(d))ctx.sites.set(d,{domain:d,ids:new Map(),names:new Map(),faculties:new Set(),read:0,attempted:0,four:true});
    const site=ctx.sites.get(d);
    site.ids.set(p.id,p);
    if(!site.names.has(p.key))site.names.set(p.key,[]);
    site.names.get(p.key).push(p);
    p.domain=d;p.inferred=true;p.directoryOnly=true;
    const dep=nkey(p.faculty).replace(/^大学院/,"");
    if(dep.length>=4)site.faculties.add(dep);
    for(const url of p.urls)if(publicURL(url,d))routes.push([d,url,p.id]);
    counts.schoolDirectory++;
  }
  for(const [d,site] of ctx.sites){
    if(![...site.ids.values()].some(p=>p.directoryOnly))continue;
    routes.push([d,"https://www."+d+"/"]);
    for(const url of ctx.entries)if(webDomain(url)===d)routes.push([d,url]);
  }
  ctx.discovery=counts;
  return routes;
}
export async function verifyFour({load,store,env,closed,info}){
  if(closed()||Date.now()<begin||Date.now()>=deadline-90000||
    env.RAILWAY_SERVICE_ID!=="6698fe26-d4b6-4535-b3a1-ae908005cf70"||
    env.RAILWAY_ENVIRONMENT_ID!=="b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe"||
    (env.RAILWAY_PROJECT_ID&&env.RAILWAY_PROJECT_ID!=="f8bde49b-2021-4838-9812-bbca7f46d1cf")||
    !env.RAILWAY_VOLUME_MOUNT_PATH)return;
  const dir=join(env.RAILWAY_VOLUME_MOUNT_PATH,"s-profile");
  const lease=await acquireFour(dir,begin,deadline,closed);
  if(!lease||closed())return;
  const stop=()=>closed()||!lease.valid()||Date.now()>=deadline-90000;
  let ctx=lease.state?.roster;
  if(!ctx){
    let seeds=[],previous=[];
    if(env.PROFESSOR_TEN_HOUR_SEEDS)seeds=entryPages(env.PROFESSOR_TEN_HOUR_SEEDS);
    try{previous=JSON.parse(await readFile(join(dir,".faculty-pending8-20261231.json"),"utf8")).rows}
    catch(e){if(e.code!=="ENOENT")throw Error("journal")}
    ctx=scopeFor(await load(),store,[...new Set([...extra,...directories,...seeds])],previous);
  }
  const routes=discoverMissing(ctx);
  info("faculty-four-discovery",ctx.discovery);
  const path=join(dir,".faculty-four-v1.json");
  const save=async ({rows,report})=>{
    if(stop()&&Date.now()<deadline-90000)throw Error("lease");
    if(!lease.valid()||rows.length!==ctx.index.size||report.written!==0)throw Error("scope");
    const totals={confirmed:0,conflict:0,partial:0,unmatched:0};
    for(const r of rows){
      const outcome=r.grade==="S"?"confirmed":r.reason==="conflict"?"conflict":r.scope==="matched"?"partial":"unmatched";
      totals[outcome]++;
    }
    Object.assign(report,totals,{discovery:ctx.discovery});
    const bytes=JSON.stringify({rows,report});
    await writeFile(path+".tmp",bytes,{mode:0o600});
    if(!lease.valid())throw Error("lease");
    await rename(path+".tmp",path);
    if(await readFile(path,"utf8")!==bytes)throw Error("journal");
    info("faculty-four-saved",{...totals,sample:rows.length,pages:report.pages,linked:report.linked,
      hits:report.hits,noRoute:report.noRoute,remaining:report.remaining,final:report.final,written:0});
  };
  const journal={...lease,save:data=>lease.save({...data,roster:ctx})};
  const log=(stage,data)=>info(stage.replace("pending8","faculty-four"),data);
  if(!stop())await runQueue({...ctx,evaluate,deadline,routes},journal,reader(stop,2500,true).read,stop,save,log);
}
