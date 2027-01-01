import { surnameOnly, office } from "./mail-analysis.mjs";
import {personal} from "./professor-email-type.mjs";
import { randomUUID } from "node:crypto";
import { compact, digest } from "./professor-ai.mjs";
import { emailOf, web } from "./professor-records.mjs";
import { change, directory, snapshot } from "./professor-store.mjs";
import { readProfiles } from "./professor-pages.mjs";

const identity=(p)=>JSON.stringify([compact(p.school),compact(p.name)]);
const fields=["name","school","faculty","major","title","labName","lab","email"];
const clean=p=>Object.fromEntries(fields.map(k=>[k,k==="lab"?web(p[k]):String(p[k]||"").trim()]).filter(([,v])=>v));
const different=(a,b)=>a&&b&&compact(a)!==compact(b);
function add(map,key,p){
  if(!map.has(key))map.set(key,[]);
  map.get(key).push(p);
}
export function matcher(state){
  const emails=new Map(),names=new Map(),owners=new Map(),byId=new Map();
  const profiles=directory(state,{professorEvidence:()=>[]});
  function index(p){
    byId.set(p.id,p);
    if(p.email)add(emails,compact(p.email),p);
    if(p.school&&p.name)add(names,identity(p),p);
  }
  for(const {profile:p} of profiles)index(p);
  for(const p of state.people.values())if(!p.merged)
    for(const e of p.mailEvents||[])add(owners,e.key,p.id);
  function match(c,create=false){
    const input=clean({...c.fields,email:emailOf(c.address)});
    const addr=compact(input.email);
    if(!addr||!personal(addr,state.rules)||c.ambiguous)return {issue:"邮箱或归属待核对"};
    const found=emails.get(addr)||[],same=names.get(identity(input))||[];
    if(found.length>1||found.some(x=>x.emailType&&x.emailType!=="personal")||same.some(p=>compact(p.email)!==addr))return {issue:"一址多人或同校同名，请核对"};
    let p=found[0],created=false;
    if(c.extractedFullName && (!p || compact(p.name)!==compact(c.extractedFullName)))
      return {issue:"姓名或学校冲突，请核对"};
    let surnameMatch=false;
    if(p){
      // Only relax the name check after finding exactly one personal mailbox.
      // Preserve the canonical identity in both the conflict check and fallback.
      if(c.sent && surnameOnly(input.name,p.name) && !office(addr) &&
          (!input.school || compact(p.school)===compact(input.school)) &&
          !c.rows?.some(m=>m.kind==="sent" && JSON.parse(m.recipients).length!==1)){
        input.name=p.name;
        surnameMatch=true;
      }
      if(different(p.name,input.name)||different(p.school,input.school))
        return {issue:"姓名或学校冲突，请核对"};
      if(!p.name&&!input.name)return {issue:"教授姓名待核对"};
    }else{
      if(!input.name||!input.school||!c.sent||/[／/@、]|事務|教務|教室|研究室|各位|担当者/.test(input.name))
        return {issue:"个人身份或学校待核对"};
      created=true;
      p={id:randomUUID(),...input};
      if(create)index(p);
    }
    const person=state.people.get(p.id);
    const conflicts=fields.filter(k=>different(p[k],input[k]));
    const fill=Object.fromEntries(Object.entries(input).filter(([k])=>!p[k]&&!Object.hasOwn(person?.edits||{},k)));
    return {id:p.id,created,conflicts,fill:created?input:fill,
      ...(surnameMatch && {canonical:{name:p.name,school:p.school}})};
  }
  return {match,owners,byId};
}

export function eventFor(c,m){
  const key=digest([c.student,c.service,m.mid?.trim()||m.hash,m.dir,compact(c.address)]);
  return {key,student:c.student,service:c.service,box:m.box,msg:m.id,contact:c.id,kind:m.kind,at:m.at};
}
const order=(a,b)=>a.key.localeCompare(b.key);
const sameLog=(a,b)=>JSON.stringify([...a].sort(order))===JSON.stringify([...b].sort(order));

// Each professor owns an independent set of mail events, keyed by actual
// correspondence, never by a workbook row. The journal's sequence guard
// serializes simultaneous imports, edits, merges and replay.
export async function publish(db,items,valid,afterCommit){
  const state=await snapshot(db);
  const {match,owners}=matcher(state);
  const byContact=new Map(items.map(c=>[c.id,c]));
  const ids=new Set(),proposed=new Map(),seen=new Set();
  for(const [id,p] of state.people){
    if(p.merged)continue;
    const events=p.mailEvents||[],keep=events.filter(e=>!byContact.has(e.contact));
    if(keep.length!==events.length){
      ids.add(id);
      proposed.set(id,{...p,mailEvents:keep});
    }
    for(const e of keep){
      if(seen.has(e.key))throw Error("duplicate");
      seen.add(e.key);
    }
  }
  for(const c of items){
    c.result=c.events.length?match(c,true):{removed:true};
    const {id,fill,conflicts}=c.result;
    if(!id)continue;
    const p=proposed.get(id)||state.people.get(id)||{id};
    const events=c.events.map(e=>{
      if(seen.has(e.key)||(owners.get(e.key)||[]).length>1)throw Error("duplicate");
      seen.add(e.key);
      return conflicts.length?{...e,conflicts}:e;
    });
    ids.add(id);
    proposed.set(id,{...p,mailIdentity:clean({name:c.fields.name,school:c.fields.school,...c.result.canonical,email:c.address}),mailFields:{...fill,...p.mailFields},mailEvents:[...(p.mailEvents||[]),...events].sort(order)});
  }
  if(!await valid())throw Error("stale");
  await change(db,state,{actor:"system",action:"邮件直连教授库",reason:"核对联系记录 "+items.length},s=>{
    for(const [id,p] of proposed)s.people.set(id,p);
  });
  await afterCommit?.();
  const saved=await readProfiles(db,[...ids]);
  const summary=new Map(directory(saved,{professorEvidence:()=>[]}).map(({profile:p})=>[p.id,p]));
  for(const id of ids){
    const row=saved.people.get(id),want=proposed.get(id),p=summary.get(id);
    if(!p||!row||JSON.stringify(row.mailIdentity)!==JSON.stringify(want.mailIdentity)||!sameLog(row.mailEvents||[],want.mailEvents)
      ||JSON.stringify(row.mailFields)!==JSON.stringify(want.mailFields))throw Error("readback");
    for(const kind of ["sent","reply","bounce"])
      if((p[kind+"Count"]||0)!==want.mailEvents.filter(e=>e.kind===kind).length)throw Error("readback");
  }
  if(!await valid())throw Error("stale");
  return items;
}
