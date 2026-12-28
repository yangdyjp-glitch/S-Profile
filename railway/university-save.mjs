import { randomUUID } from "node:crypto";
import { keywordsOf } from "./professor-keywords.mjs";
import { summarize } from "./professor-records.mjs";
import { change } from "./professor-store.mjs";
import { personKey, webDomain, wave, nkey } from "./university-cohort.mjs";
export const localDay = ms => new Date(ms+8*3600000).toISOString().slice(0,10);
export const allowedFields=["title","major","labName","field","keywords","lab","reference","faculty"];
const site=(u,domain)=>{
  try{
    const v=new URL(u);
    return webDomain(u)===domain && v.protocol==="https:"&&!v.username&&!v.password&&!v.port&&u.length<=500&&!/[@<>\\\s]/.test(u)
  }catch{return false}
};
export function enrich(person, rows, item, evidence, now=Date.now()) {
  if(!rows.length || (!item.unique&&!evidence.exactMail&&!(evidence.values?.reference&&item.urls.includes(evidence.values.reference))) || person.manual || person.merged || person.academicReview?.url ||
      rows.some(s=>s.unavailable||s.removed||!s.catalog||personKey(s)!==item.identity)||
      ["email","school","name"].some(k=>Object.hasOwn(person.edits||{},k)))return;
  const p=summarize(person,rows,new Map(),localDay(now)).profile;
  if(personKey(p)!==item.identity || nkey(p.name)!==evidence.name || !item.domain ||
      !site(evidence.url,item.domain) || !Number.isSafeInteger(evidence.checkedAt) ||
      evidence.checkedAt>now||now-evidence.checkedAt>3*86400000)return;
  const date=localDay(evidence.checkedAt);
  if(p.reviewDate && p.reviewDate>date)return;
  const prior=person.academicReview;
  const review={...prior,source:prior?.source||{},values:{...prior?.values},web:{...prior?.web},url:evidence.url,
    date,checkedAt:evidence.checkedAt,method:evidence.method};
  const fields=[];
  for(const k of allowedFields){
    const raw=evidence.values?.[k],s=k==="keywords"?keywordsOf(raw):raw,from=evidence.proof?.[k]||evidence.url;
    if(!s || p[k] || Object.hasOwn(person.edits||{},k) || !site(from,item.domain))continue;
    if(typeof s!=="string"||s!==s.trim()||/[@<>\\\u0000-\u001f]|待核实|未確認|^[-+=]|未登録|現在準備中|該当なし|学生募集|在学生|^なし$/.test(s)) continue;
    if(["reference","lab"].includes(k)){
      if(!site(s,item.domain)||s===(k==="lab"?p.reference:p.lab)||k==="lab"&&(!p.email||s===evidence.values.reference))continue;
    }else if(s.length>150||/https?:|www\.|[。!?！？]|TEL|FAX|連絡先|経歴|業績|メール|大学ホームページ/i.test(s)||!/\p{L}/u.test(s))continue;
    review.values[k]=s;
    review.web[k]=from;
    fields.push(k);
  }
  const person2={...person,academicReview:review};
  const a=summarize(person2,rows,new Map(),localDay(now)).profile;
  if(a.reviewDate!==date || fields.some(k=>p[k]||a[k]!==review.values[k])||
     ["id","name","email","school","status","note","contacts","offers","replies"].some(k=>a[k]!==p[k]))throw Error("guard");
  return {person:person2,fields,date};
}

// Re-read both identity and editable fields immediately before committing. An
// intervening Drive refresh or operator edit advances the sequence and aborts.
export async function saveGroup(db,ids,group,receipt,info) {
  if(!group.length||group.length>240)throw Error("size");
  const marks=group.map(()=>"?").join(","),args=group.map(g=>g.item.id);
  const [seq,people,source]=await db.batch([
    db.prepare("SELECT max(seq) AS seq FROM professor_events"),
    db.prepare("SELECT id,data FROM professor_people WHERE id IN ("+marks+")").bind(...args),
    db.prepare("SELECT data FROM professor_sources WHERE professor IN ("+marks+")").bind(...args)
  ]);
  const persons=new Map(people.results.map(t=>[t.id,JSON.parse(t.data)])),rows=new Map();
  for(const {data} of source.results){
    const s=JSON.parse(data);
    if(!rows.has(s.professor))rows.set(s.professor,[]);
    rows.get(s.professor).push(s);
  }
  const state={seq:seq.results[0].seq||0,people:persons,files:new Map(),sources:new Map(),choices:new Map()};
  const result={batch:randomUUID(),processed:group.length,verified:0,updated:0,held:0,fields:{},days:{},methods:{},prior:0};
  const pending=new Map(),outcome=[];
  for(const {item,evidence,reason}of group){
    const id=item.id,person=persons.get(id),links=rows.get(id)||[];
    links.sort((a,b)=>b.modified.localeCompare(a.modified)||a.file.localeCompare(b.file)||a.sheet.localeCompare(b.sheet)||a.row-b.row);
    const ok=person&&ids.get(id)===item.identity&&evidence&&enrich(person,links,item,evidence);
    if(!ok){
      result.held++;
      outcome.push([id,reason||"conflict"]);
      continue;
    }
    pending.set(id,ok.person);
    result.verified++;
    if(item.prior)result.prior++;
    if(ok.fields.length)result.updated++;
    result.days[ok.date]=(result.days[ok.date]||0)+1;
    result.methods[evidence.method]=(result.methods[evidence.method]||0)+1;
    for(const k of ok.fields)result.fields[k]=(result.fields[k]||0)+1;
    outcome.push([id,"verified"]);
  }
  const record=db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,0,?)")
    .bind(wave+":"+receipt,JSON.stringify({result,outcome}));
  if(pending.size){
    await change(db,state,{actor:"system",action:"逐人核对校方公开资料",reason:"复核 "+pending.size+" 份，补充 "+result.updated+" 份",batch:result.batch,extra:[record]},
      s=>{for(const [id,p] of pending)s.people.set(id,p)});
    const confirm=await db.prepare("SELECT id,data FROM professor_people WHERE id IN ("+marks+")").bind(...args).all();
    if(confirm.results.filter(t=>pending.has(t.id)&&JSON.stringify(pending.get(t.id))===t.data).length!==pending.size)
      throw Error("readback");
  }else await db.batch([record]);
  info("university-saved",result);
  return result;
}
