import { address, cleanName, inspect, institution, personKey, classify } from "./professor-address.mjs";
import {personal} from "./professor-email-type.mjs";
import { official } from "./professor-publication.mjs";
import { fields } from "./professor-records.mjs";
import { sortCatalog } from "./professor-pages.mjs";
import { change, directory } from "./professor-store.mjs";

const assert=(ok,code)=>{if(!ok)throw Error(code)};
const protectedRecord=p=>!!(p.manual||p.verified||p.reviewDate||Object.keys(p.edits||{}).length||
  p.mailIdentity||p.mailFields||p.mailEvents?.length||p.addressCorrection);
const priority=["可联系","待核实","暂停联系","停止联系"];
const severity=p=>priority.indexOf(p.status);
const score=(person,p)=>[
  Number(official(person)),Number(protectedRecord(person)),
  Number(/^[\p{Script=Han}々\s]+$/u.test(p.name)),Number(cleanName(p.name)===p.name),
  person.academicReview?.checkedAt||0,fields.filter(k=>p[k]).length,p.sourceCount
];
function compare(a,b){
  for(let i=0;i<a.score.length;i++)if(a.score[i]!==b.score[i])return b.score[i]-a.score[i];
  return a.profile.id.localeCompare(b.profile.id);
}

// Partition a mixed mailbox before deciding. A conflict between two names
// must not bridge unrelated people or hide a genuine duplicate within one name.
function* candidates(duplicates){
  for(const {rows,reason} of duplicates){
    if(["same","order","reading"].includes(reason)){
      yield {rows,whole:true};
      continue;
    }
    if(["shared","multiAddress"].includes(reason))continue;
    const parts=new Map();
    for(const row of rows){
      const p=row.profile,key=personKey(p.name);
      if(!key||!institution(p))continue;
      const id=JSON.stringify([institution(p),key]);
      if(!parts.has(id))parts.set(id,[]);
      parts.get(id).push(row);
    }
    for(const part of parts.values()){
      if(part.length>1&&classify(part)==="same")yield {rows:part,whole:false};
    }
  }
}

export function plan(state,store){
  const ordered=sortCatalog({...state});
  const {stats,duplicates}=inspect(ordered,store);
  const work={...state,people:new Map(state.people),sources:new Map(state.sources),choices:new Map(state.choices)};
  const redirect=new Map(),targets=new Map();
  const counts={groups:0,whole:0,archived:0,formalRemoved:0,sources:0,choices:0,protected:0};
  for(const {rows,whole} of candidates(duplicates)){
    if((state.rules&&!whole)||rows.some(r=>!personal(r.profile.email,state.rules)))continue;
    const ranked=rows.map(({profile,sources})=>{
      const person=state.people.get(profile.id);
      return {profile,person,sources,score:score(person,profile)};
    }).sort(compare);
    const [head,...rest]=ranked;
    if(rest.some(r=>protectedRecord(r.person)) ||
       ranked.some(r=>r.sources.some(s=>!s.historical||s.removed||s.unavailable||s.invalidEmail)) ||
       ranked.some(r=>severity(r.profile)<0)){
      counts.protected++;
      continue;
    }
    if(whole)counts.whole++;
    const p=head.profile,id=p.id;
    const strongest=ranked.reduce((a,b)=>severity(a.profile)>=severity(b.profile)?a:b);
    const edits={...head.person.edits};
    if(severity(strongest.profile)>severity(p)){
      edits.status=strongest.profile.status;
      if(edits.status==="暂停联系")edits.until=strongest.profile.until||"";
    }
    // Keep the preferred source's spelling, independent of the DB read order.
    // Originals and their hashes stay on each individual source row.
    const name=Object.hasOwn(edits,"name")?p.name:cleanName(p.name);
    const winner={...head.person,addressName:{raw:p.name,value:name}};
    if(Object.keys(edits).length)winner.edits=edits;
    work.people.set(id,winner);
    targets.set(id,{mail:address(p.email),status:strongest.profile.status});
    for(const {person} of rest){
      work.people.set(person.id,{...person,merged:id,addressArchive:true});
      redirect.set(person.id,id);
      if(official(person))counts.formalRemoved++;
    }
  }
  counts.groups=targets.size;
  counts.archived=redirect.size;
  for(const [key,s] of state.sources){
    const to=redirect.get(s.professor);
    if(!to)continue;
    work.sources.set(key,{...s,professor:to});
    counts.sources+=1+(s.copies?.length||0);
  }
  for(const [key,c] of state.choices){
    if(!c.ids.some(id=>redirect.has(id)))continue;
    work.choices.set(key,{...c,ids:[...new Set(c.ids.map(id=>redirect.get(id)||id))]});
    counts.choices++;
  }
  const result=sortCatalog({...work});
  for(const {profile:p} of directory(result,store)){
    const expected=targets.get(p.id);
    if(expected)assert(address(p.email)===expected.mail && severity(p)>=severity(expected),"identity");
  }
  const after=inspect(result,store).stats;
  assert(after.active===stats.active-counts.archived && after.formal===stats.formal-counts.formalRemoved &&
    after.extra===stats.extra-counts.archived && after.groups===stats.groups-counts.whole,"count");
  return {work,counts,stats,after,targets,redirect};
}

export async function commitPlan(db,state,store,batch,planned,actor="system"){
  const {work,counts,after,redirect}=planned;
  if(!counts.archived)return {changed:0};
  const modified=["people","sources","choices"].map(k=>[k,[...work[k]].filter(([id,v])=>v!==state[k].get(id)).map(([id])=>id)]);
  const receipt=JSON.stringify({counts,after});
  const marker=db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?)").bind(batch,Date.now(),receipt);
  const committed={...state};
  await change(db,committed,{actor,batch,extra:[marker],action:"教授邮箱去重",
    reason:"同邮箱、同校及姓名变体核对，归并 "+counts.groups+" 组，保留来源和联系记录"},
    draft=>Object.assign(draft,work));
  Object.assign(state,committed);
  assert((await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(batch).first())?.data===receipt,"journal");
  let changed=0;
  for(const [table,ids] of modified){
    for(let i=0;i<ids.length;i+=400){
      const chunk=ids.slice(i,i+400),slots=chunk.map(()=>"?").join(",");
      const cols=table==="sources"?"id,data,professor":"id,data";
      const {results}=await db.prepare("SELECT "+cols+" FROM professor_"+table+" WHERE id IN ("+slots+")").bind(...chunk).all();
      assert(results.length===chunk.length,"missing");
      for(const row of results){
        const obj=JSON.parse(row.data);
        assert(JSON.stringify(work[table].get(row.id))===row.data,"readback");
        if(table==="sources")assert(row.professor===obj.professor,"source");
        state[table].set(row.id,obj);
        changed++;
      }
    }
  }
  for(const s of state.sources.values())assert(!redirect.has(s.professor),"source");
  for(const c of state.choices.values())assert(!c.ids.some(id=>redirect.has(id)),"choice");
  const verified=inspect(sortCatalog({...state}),store).stats;
  assert(verified.active===after.active&&verified.formal===after.formal&&verified.extra===after.extra,"verify");
  return {changed,active:verified.active,formal:verified.formal,pending:verified.active-verified.formal,
    remaining:verified.groups,extra:verified.extra,journal:true};
}

const batchId="faculty-address-20261231-v1";
export async function runAddressReview({db,state,store,info,env,closed}){
  const allowed=()=>!closed() && env.RAILWAY_SERVICE_ID==="6698fe26-d4b6-4535-b3a1-ae908005cf70" &&
    env.RAILWAY_PROJECT_ID==="f8bde49b-2021-4838-9812-bbca7f46d1cf" &&
    env.RAILWAY_ENVIRONMENT_ID==="b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe" &&
    Date.now()<Date.parse("2027-01-01T04:00:00Z");
  if(!allowed())return;
  if(await db.prepare("SELECT id FROM professor_runs WHERE id=?").bind(batchId).first()){
    info("address-skip",inspect(state,store).stats);
    return;
  }
  const planned=plan(state,store);
  const {stats,counts,after}=planned;
  info("address-check",{stats,counts,after});
  // Scope the one-time operation to the read-only census. Any new data
  // invalidates the approval snapshot. change() checks the revision again.
  assert(allowed()&&stats.active===25236&&stats.formal===9681&&stats.groups===2663&&
    stats.extra===3894&&stats.invalid===0&&stats.manual===0&&stats.events===0&&
    counts.archived>=2306&&counts.archived<=3300&&counts.whole===2209&&
    counts.formalRemoved>=462&&counts.formalRemoved<1000,"scope");
  const result=await commitPlan(db,state,store,batchId,planned);
  info("address-finish",{...counts,...result});
}
