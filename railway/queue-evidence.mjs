import { setTimeout as wait } from "node:timers/promises";
import { reader, mapProfile } from "./university-http.mjs";
import { webDomain } from "./university-cohort.mjs";
import { profileLink } from "./faculty-channel.mjs";
import { binding } from "./faculty-identity.mjs";
import { keyOf, personal } from "./professor-email-type.mjs";
import { digest,compact } from "./professor-ai.mjs";
import { spellings,compareNames } from "./queue-name.mjs";

export function pageKey(raw,verified=false){
  if(!raw)return "";
  try{
    const u=new URL(raw);
    if(u.hostname==="nrid.nii.ac.jp" && !u.port && !u.username && !u.password){
      const id=u.pathname.match(/^\/(?:ja\/|en\/)?nrid\/10000(\d{8})\/?$/)?.[1];
      return id?"kaken:"+id:"";
    }
    const page=profileLink(raw,verified);
    if(!page)return "";
    const url=new URL(page);
    for(const k of ["lang","l","set_language"])if(/^(ja|en)$/i.test(url.searchParams.get(k)))url.searchParams.delete(k);
    url.searchParams.sort();
    return url.href.replace(/\/$/,"");
  }catch{return "";}
}
export function verifiedPages(p,person){
  const check=person?.identityCheck;
  if(check?.state!=="confirmed"||check.binding!==binding(p))return [];
  return [check.kind==="profile"&&check.url,check.homepage].map(x=>pageKey(x,true)).filter(Boolean);
}
// Use a separately verified personal contact in this queue only. The directory
// retains the original (possibly missing or departmental) address and its type.
export function queueContact(p,rules){
  const mail=keyOf(p.publicEmail), owner=rules?.get(mail)?.[2];
  if(!mail||!p.publicEmailUrl||p.identityState!=="confirmed"||
    !["missing","office","lab","pending"].includes(p.emailState)||
    (owner&&owner!==p.id)||!personal(mail,rules))return p;
  return {...p,email:mail,emailType:"personal",emailState:"verified",emailProof:p.publicEmailUrl,
    emailBasis:"校方公开个人邮箱，教授库原地址保留"};
}
export const anchor=p=>digest([binding(p),keyOf(p.email),p.reference,p.lab,p.labName,p.identityState,p.identityUrl,p.emailState]);
export function remembered(p,person){
  if(!person?.queueEvidence?.length)return [];
  const key=anchor(p);
  return person.queueEvidence.filter(e=>e.anchor===key);
}
export function mailKeys(p,person,rules){
  const keys=new Set([keyOf(p.email)]);
  if(p.emailState!=="conflict"){
    if(p.publicEmailUrl&&personal(p.publicEmail,rules))keys.add(keyOf(p.publicEmail));
    for(const e of remembered(p,person))if(e.verifiedMail&&personal(e.verifiedMail,rules)&&
      (!rules?.get(e.verifiedMail)?.[2]||rules.get(e.verifiedMail)[2]===p.id)&&verifiedPages(p,person).includes(e.source))keys.add(keyOf(e.verifiedMail));
  }
  keys.delete("");
  return [...keys];
}

// A campus profile can explicitly publish both spellings or multiple addresses.
// Never collect names or mailboxes from the general body, footer or a roster.
const strings=v=>[v].flat().filter(s=>typeof s==="string"&&s.length<256);
export function extractPerson(html){
  const people=[];
  for(const block of html.slice(0,450000).split(/<script\b/i).slice(1,51)){
    const start=block.indexOf(">");
    if(start<0||!/\btype\s*=\s*["']application\/ld\+json["']/i.test(block.slice(0,start)))continue;
    try{
      const data=JSON.parse(block.slice(start+1).split(/<\/script\s*>/i,1)[0]);
      for(const x of [data?.["@graph"]??data].flat()){
        const v=x?.mainEntity||x;
        if(v?.["@type"]!=="Person")continue;
        const names=[...strings(v.name),...strings(v.alternateName)].slice(0,8);
        const emails=strings(v.email).map(s=>keyOf(s.replace(/^mailto:/i,""))).filter(Boolean);
        people.push({names,emails});
      }
    }catch{/* A malformed or unrelated block proves nothing. */}
  }
  if(people.length)return people.length===1?people[0]:null;
  const headings=html.slice(0,250000).split(/<h1\b[^>]*>/i);
  if(headings.length!==2)return null;
  const name=headings[1].split(/<\/h1\s*>/i,1)[0].replace(/<[^>]{0,300}>/g," ").replace(/&nbsp;/gi," ").trim();
  return name.length<=140?{names:[name],emails:[]}:null;
}
export function proofFor(proof,input,existing){
  if(!proof)return null;
  const names=proof.names.map(spellings);
  const shows=item=>names.some(n=>compareNames(n,item.names)==="full");
  if(!shows(existing)||!shows(input))return null;
  const verifiedMail=proof.emails.includes(input.mail)?input.mail:"";
  return {verifiedMail};
}

const client=reader(()=>false,1600,true);
const cache=new Map(),active=new Map();
export function evidence(url){
  const entry=cache.get(url);
  return entry?.expires>Date.now()?entry.value:null;
}
async function load(url){
  const domain=webDomain(url)||(mapProfile(url)?"researchmap.jp":"");
  if(!domain||cache.get(url)?.expires>Date.now())return;
  if(active.has(url))return active.get(url);
  if(active.size>=6)return;
  const task=(async()=>{
    let value=null;
    try{
      const result=await client.read(url,domain);
      if(result?.html&&pageKey(result.url,true)===url)value=extractPerson(result.html);
    }catch{/* Timeout or unavailable pages keep the row in review. */}
    finally{
      if(cache.size>=512)cache.delete(cache.keys().next().value);
      cache.set(url,{value,expires:Date.now()+(value?1800000:60000)});
      active.delete(url);
    }
  })();
  active.set(url,task);
  return task;
}
export async function warm(pages){
  // One time budget for the entire workbook. Only previously verified URLs.
  if(pages.size)await Promise.race([Promise.all([...pages].slice(0,6).map(load)),wait(2800,null,{ref:false})]);
}
