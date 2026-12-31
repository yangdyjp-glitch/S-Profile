import { readFile, writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { Converter } from "opencc-js";
import { approvedRows } from "./university-approved14.mjs";
import { university } from "../lib/profile/universities.mjs";
import { compact, digest } from "./professor-ai.mjs";
import { directory, readChanges } from "./professor-store.mjs";
import { sortCatalog } from "./professor-pages.mjs";
import { official } from "./professor-publication.mjs";
import { emailOf, shared, fields } from "./professor-records.mjs";
import { campus, webDomain } from "./university-cohort.mjs";

const variants = new Map();
let convert;
const fold = s => Array.from(compact(s), ch => {
  if (!variants.has(ch)) {
    const value = ({髙:"高",﨑:"崎",邉:"边"})[ch] || ch;
    variants.set(ch, (convert ??= Converter({from:"jp",to:"cn"}))(value));
  }
  return variants.get(ch);
}).join("");
const kana = s => s.replace(/[ァ-ヶ]/gu,c=>String.fromCharCode(c.charCodeAt(0)-96));
export function personName(raw) {
  const s = compact(raw).replace(/^(?:副教授|准教授|教授|助教|講師)/u,"")
    .replace(/(?:副教授|准教授|教授|助教|講師|先生)$/u,"")
    .replace(/^([\p{Script=Han}々]+)\([\p{Script=Katakana}\p{Script=Hiragana}ー・]+\)$/u,"$1");
  if (!/^(?:[\p{Script=Han}々\p{Script=Hiragana}\p{Script=Katakana}ー]{2,18}|[a-z][a-z.'-]{3,50})$/u.test(s) ||
      /研究室|事務|教務|秘书|秘書|担当|代理|代发|代發|不明|未知|教授|大学|^x+$|^none$|^unknown$/iu.test(s)) return "";
  return kana(fold(s));
}
// Keep local-part case, punctuation and tags. Never guess misspellings.
export const address = s => emailOf(String(s || "").trim().replace(/[！-～]/gu,c=>String.fromCharCode(c.charCodeAt(0)-65248)));
const institution = s => university(s)?.ja || "";
const title = s => fold(s).replace(/副教授/g,"准教授");
const distinct = values => [...new Set(values.filter(Boolean))];
const count = (o,k,n=1) => o[k]=(o[k]||0)+n;
const reserved = new Set([4174,8540,8455,5523,9580,9384,4090,5225,11109,2668]);
const priority = [[817,13918],[4063,4614],[10661,2136]];
const protectedRecord = p => !!(p.manual || p.verified || p.reviewDate || p.mailFields || p.mailIdentity ||
  p.mailEvents?.length || p.addressCorrection || Object.keys(p.edits||{}).length);
const flags = /教務|事務局|事務室|秘書|秘书|代发|代發|代理送信|共同邮箱|共有メール/u;
const role = /(?:^|[-_.])(?:office|lab|group|staff|desk|apply|kyomu|jimu|admission|contact|admin|secretary|info|koho|gakumu|support)(?:[-_.+]|@)|lab@/i;

export function inspect(state,store,rows=[]) {
  const index = new Map(), numbers = new Map(rows.map(r=>[r.id,r.number]));
  const choices = new Map(), redirects = new Set(), owners = new Map();
  for (const c of state.choices.values()) for (const id of c.ids) choices.set(id,(choices.get(id)||0)+1);
  for (const p of state.people.values()) if (p.merged) redirects.add(p.merged);
  const stats={official:0,pending:0,missing:0,groups:0,profiles:0,scope:{},holds:{},eligible:{},reduction:0,priority:[]};
  const groups=[], candidates=[], exceptions=[], variantsByPerson=new Map(), sourceOwners=new Map();
  const observed = new Set([...priority.flat(),4174,13002,8540,8455,8556,11665,13104]);
  const tracked = new Map(rows.filter(r=>observed.has(r.number)).map(r=>[r.number,r]));
  const lookups = new Map([...tracked].map(([n,r])=>[JSON.stringify([r.school,r.mail,r.faculty,personName(r.name)]),n]));
  const found=new Map(), trackedMail=new Set([...tracked.values()].map(r=>r.mail));
  stats.sourceRows=0; stats.invalidSources=0; stats.orphanChoices=0; stats.events=0;
  const mergedGroups=new Map();
  stats.archived=0; stats.dangling=0; stats.archivedOfficial=0;
  for(const [id,p] of state.people){
    if(!p.addressArchive||!p.merged)continue;
    stats.archived++;
    if(p.academicReview?.url)stats.archivedOfficial++;
    const target=state.people.get(p.merged);
    if(!target||target.merged)stats.dangling++;
    if(!mergedGroups.has(p.merged))mergedGroups.set(p.merged,[]);
    mergedGroups.get(p.merged).push(id);
    if(observed.has(numbers.get(id)))found.set(numbers.get(id),p.merged);
  }
  stats.mergedGroups=mergedGroups.size;
  stats.mergedByScope={};
  const mergedEvidence=new Map();
  for(const [id,from] of mergedGroups){
    const formals=[...from,id].filter(k=>state.people.get(k)?.academicReview?.url).length;
    count(stats.mergedByScope,formals===0?"pending":formals>from.length?"official":"cross");
  }
  for(const {ids} of state.choices.values())for(const id of ids)
    if(!state.people.has(id)||state.people.get(id).merged)stats.orphanChoices++;
  for(const s of state.sources.values()){
    stats.sourceRows+=1+(s.copies?.length||0);
    if(!state.people.has(s.professor)||state.people.get(s.professor).merged)stats.invalidSources++;
    if(mergedGroups.has(s.professor)){
      if(!mergedEvidence.has(s.professor))mergedEvidence.set(s.professor,new Set());
      mergedEvidence.get(s.professor).add(address(s.email));
    }
    const mail=compact(s.email);
    if(trackedMail.has(mail)){
      const n=lookups.get(JSON.stringify([s.school,mail,s.faculty,personName(s.name)]));
      if(n){
        if(!sourceOwners.has(n))sourceOwners.set(n,new Set());
        sourceOwners.get(n).add(s.professor);
      }
    }
  }
  stats.mergedWithDifferentAddresses=[...mergedEvidence.values()].filter(set=>set.size!==1||set.has("")).length;
  stats.caseOnly=0; stats.otherDifferences=0;
  for(const [id,set] of mergedEvidence){
    if(set.size===1&&!set.has(""))continue;
    const caseOnly=!set.has("")&&new Set([...set].map(s=>s.toLowerCase())).size===1;
    stats[caseOnly?"caseOnly":"otherDifferences"]++;
    exceptions.push({id,reason:caseOnly?"case":"address",addresses:[...set]});
  }
  stats.mergedWithoutSources=mergedGroups.size-mergedEvidence.size;
  const ordered=sortCatalog({...state});
  for(const {profile:p,sources} of directory(ordered,store)){
    const person=state.people.get(p.id), mail=address(p.email), pub=official(person);
    stats.events+=person.mailEvents?.length||0;
    const number=numbers.get(p.id);
    if(observed.has(number))found.set(number,p.id);
    if(/\.ac\.ip$/i.test(mail)||observed.has(number))
      exceptions.push({number,id:p.id,school:p.school,name:p.name,email:p.email,pub});
    const normalized=personName(p.name), school=institution(p.school);
    if(normalized&&school&&mail){
      const key=JSON.stringify([school,normalized]);
      if(!variantsByPerson.has(key))variantsByPerson.set(key,[]);
      variantsByPerson.get(key).push({id:p.id,number,pub,mail});
    }
    count(stats,pub?"official":"pending");
    for(const key of distinct([mail,...sources.filter(s=>!s.removed).map(s=>address(s.email))])){
      if(!owners.has(key))owners.set(key,new Set());
      owners.get(key).add(p.id);
    }
    if(!mail){stats.missing++;continue}
    if(!index.has(mail))index.set(mail,[]);
    index.get(mail).push({p,person,sources,pub,number:numbers.get(p.id),protected:protectedRecord(person)||redirects.has(p.id)});
  }
  for(const [mail,items] of index){
    if(items.length<2)continue;
    const published=items.filter(x=>x.pub).length;
    const scope=!published?"pending":published===items.length?"official":"cross";
    count(stats.scope,scope);stats.groups++;stats.profiles+=items.length;
    items.sort((a,b)=>b.pub-a.pub||b.protected-a.protected||b.p.sourceCount-a.p.sourceCount||a.p.id.localeCompare(b.p.id));
    const [keep,...others]=items;
    const conflicts=fields.filter(k=>distinct(items.map(x=>x.p[k])).length>1);
    const school=institution(keep.p.school), name=personName(keep.p.name);
    const sources=items.flatMap(x=>x.sources);
    const evidence=items.flatMap(x=>[x.p,...x.sources]);
    const checks=[];
    if(shared(mail)||role.test(mail)||evidence.some(s=>flags.test([s.name,s.note,s.title].join(" ")))) checks.push("shared");
    if(!campus(mail)||! /^[\w.'-]+@[\w.-]+$/i.test(mail)||mail.includes(".."))checks.push("domain");
    if(!school||evidence.some(p=>institution(p.school)!==school))checks.push("school");
    if(!name||evidence.some(p=>personName(p.name)!==name))checks.push("name");
    if(items.some(x=>reserved.has(x.number)))checks.push("reserved");
    if(owners.get(mail).size!==items.length||sources.some(s=>s.invalidEmail||address(s.email)!==mail))checks.push("address");
    if(items.some(x=>x.protected||choices.has(x.p.id)||!x.sources.length)||
        sources.some(s=>!s.historical||!s.catalog||s.student||s.service||s.removed||s.unavailable||s.mail.length))checks.push("linked");
    if(evidence.some(p=>p.restriction||p.until||/暂停联系|停止联系/.test(p.status))||conflicts.includes("status"))checks.push("restriction");
    if(distinct(items.map(x=>title(x.p.title))).length>1)checks.push("title");
    if(distinct(items.map(x=>fold(x.p.faculty))).length>1)checks.push("faculty");
    const sites=distinct(items.flatMap(x=>[x.person.academicReview?.url,...x.sources.flatMap(s=>[s.reviewUrl,s.lab,s.reference])]).map(webDomain));
    if(sites.some(site=>site!==campus(mail)))checks.push("website");
    if(published>1 && distinct(items.map(x=>x.person.academicReview?.url)).length>1)checks.push("review");
    const records=items.map(({p,person,number,pub,protected:guarded,sources})=>({
      id:p.id,number,pub,guarded,school:p.school,name:p.name,title:p.title,faculty:p.faculty,status:p.status,
      email:p.email,review:person.academicReview?.url,reference:p.reference,lab:p.lab,
      sources:p.sourceCount,choices:choices.get(p.id)||0,contacts:p.contacts,replies:p.replies,
      events:person.mailEvents?.length||0,stamp:digest([person,sources])
    }));
    const group={mail,scope,keep:keep.p.id,from:others.map(x=>x.p.id),records,conflicts,checks};
    groups.push(group);
    if(checks.length)count(stats.holds,checks[0]);
    else {count(stats.eligible,scope);stats.reduction+=others.length;candidates.push(group)}
  }
  const byNumber=n=>found.get(n) || (sourceOwners.get(n)?.size===1?[...sourceOwners.get(n)][0]:null);
  const together=([a,b])=>!!byNumber(a)&&byNumber(a)===byNumber(b);
  stats.suspectSuffix=exceptions.filter(r=>/\.ac\.ip$/i.test(r.email)).length;
  stats.separateChecks=[[4174,13002],[8540,8455]].map(pair=>pair.every(byNumber)?together(pair)?"linked":"separate":"unresolved");
  const multipleAddresses=[...variantsByPerson.values()].filter(v=>distinct(v.map(r=>r.mail)).length>1);
  stats.multipleAddresses=multipleAddresses.length;
  for(const pair of priority){
    if(together(pair)){stats.priority.push("linked");continue}
    const g=groups.find(g=>pair.every(n=>g.records.some(r=>r.number===n)));
    stats.priority.push(g?g.checks.length?g.checks:"eligible":"separate");
  }
  candidates.sort((a,b)=>a.keep.localeCompare(b.keep));
  stats.fingerprint=digest(candidates);
  return {stats,groups,candidates,exceptions,multipleAddresses};
}

// Compare the actual committed payloads, including grouped source copies.
// A later catalog import may update metadata, so check current ownership separately.
export function verifyLinks(state,changes){
  const stats={links:0,changedContent:0,missingLinks:0,choiceChanges:0,choiceMismatch:0,mailChanges:0};
  const canonical=id=>state.people.get(id)?.merged||id;
  for(const {k,id,old,row} of readChanges(changes)){
    if(k==="sources"){
      stats.links+=1+(old.copies?.length||0);
      if(JSON.stringify({...old,professor:row.professor})!==JSON.stringify(row))stats.changedContent++;
      const target=canonical(row.professor);
      if(canonical(old.professor)!==target||state.sources.get(id)?.professor!==target)stats.missingLinks++;
    }else if(k==="choices"){
      stats.choiceChanges++;
      const expected={...old,ids:[...new Set(old.ids.map(canonical))]};
      if(JSON.stringify(expected)!==JSON.stringify({...row,ids:[...new Set(row.ids.map(canonical))]}))stats.choiceMismatch++;
    }else if(k==="people"&&JSON.stringify(old.mailEvents)!==JSON.stringify(row.mailEvents))stats.mailChanges++;
  }
  return stats;
}

export const allowed=env=>Date.now()>=Date.parse("2026-12-31T13:00:00Z")&&Date.now()<Date.parse("2027-01-01T04:00:00Z")&&
  env.RAILWAY_SERVICE_ID==="6698fe26-d4b6-4535-b3a1-ae908005cf70"&&
  env.RAILWAY_ENVIRONMENT_ID==="b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe"&&
  env.RAILWAY_PROJECT_ID==="f8bde49b-2021-4838-9812-bbca7f46d1cf"&&!!env.RAILWAY_VOLUME_MOUNT_PATH;
export async function audit({db,state,store,env,info,closed}){
  if(!allowed(env)||closed())return;
  const receipt=id=>db.prepare("SELECT id FROM professor_runs WHERE id=?").bind(id).first();
  if(!await receipt("pending8-1798664980843-review33-v1"))throw Error("scope");
  const dir=join(env.RAILWAY_VOLUME_MOUNT_PATH,"s-profile");
  const sealed=JSON.parse(await readFile(join(dir,".faculty-pending8-20261231.json"),"utf8"));
  approvedRows(sealed);
  const {stats,groups,exceptions,multipleAddresses}=inspect(state,store,sealed.rows);
  stats.batchRecorded=!!await receipt("faculty-address-20261231-v1");
  if(stats.batchRecorded){
    const journal=await db.prepare("SELECT changes FROM professor_events WHERE batch=?").bind("faculty-address-20261231-v1").first();
    if(!journal)throw Error("scope");
    stats.provenance=verifyLinks(state,journal.changes);
  }
  const rev=await db.prepare("SELECT max(seq) AS seq FROM professor_events").first();
  if(closed()||state.seq!==rev.seq)throw Error("revision");
  const path=join(dir,".faculty-address-review-20261231.json");
  const data=JSON.stringify({seq:state.seq,stats,groups,exceptions,multipleAddresses});
  await writeFile(path+".tmp",data,{mode:0o600});
  await rename(path+".tmp",path);
  if(await readFile(path,"utf8")!==data)throw Error("readback");
  info("address-review-finish",{seq:state.seq,...stats});
  if(stats.batchRecorded){
    try{
      const {review}=await import("./professor-name-distance.mjs");
      const {preparePairs}=await import("./professor-pair-review.mjs");
      const matches=[];
      review(state,store,info,(rows,kind,together)=>matches.push({rows,kind,together}));
      if(!closed())await preparePairs(db,state,matches,info);
    }
    catch{info("name-comparison-hold",{seq:state.seq})}
  }
}
