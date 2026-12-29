// One campaign, one receipt per transaction. Use the existing journal for rollback.
import {randomUUID} from "node:crypto";
import {change,snapshot,sourceRows} from "./professor-store.mjs";
import {summarize} from "./professor-records.mjs";
import {cohort,campus,nkey,webDomain} from "./university-cohort.mjs";
import {enrich,localDay} from "./university-save.mjs";
import {keywordStats} from "./professor-keywords.mjs";
import {publicURL} from "./university-http.mjs";
import {campaign,groups,assertScope} from "./university-census.mjs";
import {decide} from "./university-proof.mjs";

const prefix=campaign+":proof-20261230:";
export function inspectLibrary(state,ids,eligible){
  let invalidSources=0,rows=0,targetPresent=0,targetVerified=0,verifiedInLibrary=0;
  for(const row of sourceRows(state)){
    const file=state.files.get(row.file);rows++;
    if(!eligible(row)||!file?.catalog||file.version!==row.version||!state.people.has(row.professor))invalidSources++;
  }
  for(const [id,p] of state.people){
    if(ids.has(id))targetPresent++;
    if(!p.merged&&p.academicReview?.url){verifiedInLibrary++;if(ids.has(id))targetVerified++}
  }
  const keywords=keywordStats(state);
  return {people:state.people.size,rows,invalidSources,keywords,verifiedInLibrary,targetPresent,targetVerified,
    remaining:ids.size-targetVerified,consistent:targetPresent===ids.size&&!invalidSources&&!keywords.over&&!keywords.storedOver};
}
export async function receipts(db,ids,state){
  const done=new Set(),fields={};
  let updated=0;
  for(const {proofs} of await groups(db,prefix)){
    for(const {id,url,at,added} of proofs){
      const review=state.people.get(id)?.academicReview;
      if(!ids.has(id)||done.has(id)||review?.url!==url||review?.checkedAt!==at||
        added.some(k=>!review.values[k]||!review.web[k]))throw Error("readback");
      done.add(id);
      if(added.length)updated++;
      for(const k of added)fields[k]=(fields[k]||0)+1;
    }
  }
  return {done,updated,fields};
}
export async function commitProof(db,ids,plan,hits,totals,allowed,started,info,eligible){
  if(!allowed())return;
  const ready=[];
  for(const [id,hit] of hits){
    const item=plan.people.get(id);
    if(!item||totals.done.has(id))continue;
    if(decide(hit,item,plan.sites.get(item.domain)))ready.push(id);
  }
  if(!ready.length)return;
  const state=await snapshot(db);
  const live=cohort(state).index;
  const records=new Map(),owners=new Map(),mailOwners=new Map();
  for(const s of state.sources.values()){
    if(!s.removed&&s.catalog){
      const email=String(s.email||"").toLowerCase().trim();
      if(email)mailOwners.set(email,mailOwners.has(email)&&mailOwners.get(email)!==s.professor?null:s.professor);
      for(const u of [s.reference,s.reviewUrl,s.lab]){
        if(u)owners.set(u,owners.has(u)&&owners.get(u)!==s.professor?null:s.professor);
      }
    }
    if(!hits.has(s.professor))continue;
    if(!records.has(s.professor))records.set(s.professor,[]);
    records.get(s.professor).push(s);
  }
  const now=Date.now(),pending=new Map(),proofs=[],fields={};
  let updated=0;
  for(const id of ready){
    const item=live.get(id),old=plan.people.get(id),rows=records.get(id),person=state.people.get(id);
    if(!item?.unique||!item.mail||item.identity!==ids.get(id)||item.identity!==old.identity||
      !rows?.length||!item.domain||item.domain!==old.domain||campus(item.mail)!==item.domain||
      mailOwners.get(item.mail)!==id||person?.academicReview?.url||person?.manual||person?.merged)continue;
    if(rows.some(s=>!eligible(s)||s.unavailable||s.removed||!state.files.get(s.file)?.catalog||s.version!==state.files.get(s.file).version))continue;
    const ev=decide(hits.get(id),item,plan.sites.get(item.domain));
    if(!ev||ev.checkedAt<started||ev.checkedAt>now||!publicURL(ev.url,item.domain)||
      ev.second&&!publicURL(ev.second,item.domain)||webDomain(ev.url)!==item.domain)continue;
    const ref=ev.values.reference;
    if(ref&&owners.has(ref)&&owners.get(ref)!==id)continue;
    rows.sort((a,b)=>b.modified.localeCompare(a.modified)||a.file.localeCompare(b.file)||a.sheet.localeCompare(b.sheet)||a.row-b.row);
    const before=summarize(person,rows,new Map(),localDay(now)).profile;
    if(before.title&&nkey(before.title)!==nkey(ev.values.title))continue;
    if(before.reference&&ref&&publicURL(before.reference,item.domain)!==ref)continue;
    if(person.reviewDate&&person.reviewDate>=localDay(now))continue;
    const enriched=enrich(person,rows,item,ev,now);
    if(!enriched)continue;
    const after=summarize(enriched.person,rows,new Map(),localDay(now)).profile;
    if(after.reviewUrl!==ev.url||after.reviewDate!==localDay(ev.checkedAt))continue;
    pending.set(id,enriched.person);
    proofs.push({id,url:ev.url,at:ev.checkedAt,basis:ev.basis,second:ev.second,added:enriched.fields});
    if(enriched.fields.length)updated++;
    for(const k of enriched.fields)fields[k]=(fields[k]||0)+1;
    if(pending.size>=100)break;
  }
  if(!pending.size||!allowed())return;
  const batch=randomUUID();
  const record=db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?)")
    .bind(prefix+batch,started,JSON.stringify({batch,proofs}));
  if(!allowed())return;
  await change(db,state,{actor:"system",action:"校方任职资料补查",reason:"校方证据核实 "+pending.size+" 份，补充 "+updated+" 份",batch,extra:[record]},
    s=>{for(const [id,p] of pending)s.people.set(id,p)});
  const check=await db.prepare("SELECT id,data FROM professor_people WHERE id IN ("+[...pending].map(()=>"?").join(",")+")").bind(...pending.keys()).all();
  if(check.results.length!==pending.size||check.results.some(t=>!pending.has(t.id)||t.data!==JSON.stringify(pending.get(t.id))))throw Error("readback");
  for(const id of pending.keys()){totals.done.add(id);plan.people.get(id).saved=true}
  totals.updated+=updated;
  for(const [k,n] of Object.entries(fields))totals.fields[k]=(totals.fields[k]||0)+n;
  info("followup-proof-saved",{confirmed:pending.size,updated,fields,readback:true,
    confirmedTotal:totals.done.size,updatedTotal:totals.updated,remaining:ids.size-totals.done.size});
  return pending.size;
}

// Separate internal review receipts. Do not mark, edit or expose unresolved profiles.
export async function manualReview(db,ids,state,plan,work,live){
  const counts={},byCampus=new Map(),rows=[],index=cohort(state).index;
  for(const [id,key] of ids){
    const p=state.people.get(id);
    if(p?.academicReview?.url&&!p.merged)continue;
    const current=index.get(id),it=plan.people.get(id),hit=work.hits.get(id),attempt=work.checked.get(id);
    let reason;
    if(!current||current.identity!==key)reason="changed";
    else if(!it||!it.domain||it.inferred||!it.mail)reason="noAnchor";
    else if(!current.unique)reason="sameName";
    else if(hit?.blocked||hit?.titles.size>1||hit?.profiles.size>1)reason="conflict";
    else if(hit)reason="insufficient";
    else if(attempt?.read)reason="noMatch";
    else if(attempt?.denied)reason="restricted";
    else if(attempt?.failed)reason="unreachable";
    else reason="unexamined";
    counts[reason]=(counts[reason]||0)+1;
    const urls=hit?[...hit.pages.keys()].filter(u=>publicURL(u,it?.domain)).slice(0,4):[];
    if(!urls.length&&it?.urls?.length)urls.push(...it.urls.slice(0,2));
    rows.push([id,reason,urls]);
    const d=it?.domain;
    if(d&&reason!=="unexamined"&&/^[a-z0-9.-]+\.jp$/.test(d))byCampus.set(d,(byCampus.get(d)||0)+1);
  }
  const key=campaign+":manual-20261230:";
  const parts=[];
  for(let i=0;i<rows.length;i+=150)parts.push(JSON.stringify(rows.slice(i,i+150)));
  if(!live())throw Error("shutdown");
  if(parts.length){
    const cmd="INSERT INTO professor_runs(id,started,data) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data";
    await db.batch(parts.map((part,i)=>db.prepare(cmd).bind(key+i,work.started,part)));
    const read=await db.batch(parts.map((_,i)=>db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(key+i)));
    if(read.some((x,i)=>x.results[0]?.data!==parts[i]))throw Error("readback");
  }
  const schools=[...byCampus].filter(x=>x[1]>=25).sort((a,b)=>b[1]-a[1]).slice(0,8);
  return {counts,schools,unresolved:rows.length,reviewBatches:parts.length};
}
