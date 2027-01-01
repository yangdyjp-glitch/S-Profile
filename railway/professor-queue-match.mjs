import { keyOf,personal } from "./professor-email-type.mjs";
import { institution,personKey } from "./professor-address.mjs";
import { compact,digest } from "./professor-ai.mjs";
import { emailOf,shared } from "./professor-records.mjs";
import { spellings,compareNames } from "./queue-name.mjs";
import { anchor,mailKeys,pageKey,verifiedPages,remembered,evidence,proofFor,warm } from "./queue-evidence.mjs";

export const restricted = p => ["暂停联系","停止联系"].includes(p.status);
function index(map,key,p) {
  if(!key)return;
  const group = map.get(key);
  if (group) group.add(p);
  else map.set(key,new Set([p]));
}
const valid=s=>s&&!/^(?:x+|未知|不明|待核实|未定|なし|无|[-?—]+)$/i.test(s);
const unit=s=>personKey(s)||compact(s);
function describe(p,person){
  const trusted=verifiedPages(p,person);
  const lab=compact(p.lab).replace(/\/$/,"");
  const pages=new Set([...trusted,pageKey(p.reference)].filter(u=>u&&compact(u)!==lab));
  const names=spellings(p.name);
  const school=institution(p);
  const aliases=person?.variantReview?.aliases||[];
  if(aliases.length&&person.edits?.name===p.name&&aliases.some(n=>compareNames(spellings(n),names)==="full")){
    for(const alias of aliases.slice(0,12)){
      const known=spellings(alias);
      for(const k of known.keys)names.keys.add(k);
      for(const script of known.scripts)names.scripts.add(script);
    }
  }
  const keys=[...names.keys].map(k=>school+"|"+k);
  if(!keys.length&&compact(p.name))keys.push(school+"|raw:"+compact(p.name));
  return {p,names,school,keys,mail:keyOf(p.email),pages,trusted:trusted.filter(k=>pages.has(k)),lab};
}
const fingerprint=x=>digest([x.school,compact(x.p.name),x.mail,compact(x.p.faculty),x.lab,compact(x.p.labName),x.p.reference]);
export function queueMatches(profiles, visible, rules, people=new Map(), web={warm,evidence}) {
  const byAddress=new Map(),byIdentity=new Map(),byPage=new Map(),byLab=new Map();
  function register(p) {
    const person=people.get(p.id),item=describe(p,person);
    for(const mail of mailKeys(p,person,rules))index(byAddress,mail,item);
    for(const key of item.keys)index(byIdentity,key,item);
    for(const url of item.pages)index(byPage,url,item);
    if(item.lab)index(byLab,item.lab,item);
  }
  for (const p of profiles) register(p);

  function find(p,requests) {
    const row=describe(p);
    const alternate=pageKey(p.reference,true);
    if(alternate&&byPage.has(alternate)&&compact(alternate)!==row.lab)row.pages.add(alternate);
    const sameMail=[...(byAddress.get(row.mail)||[])];
    if(sameMail.some(x=>restricted(x.p)))return {reason:"此邮箱关联已限制联系的档案，请由管理员核对"};
    if(!personal(p.email,rules))return {reason:"请核实教授个人邮箱，共用或待核地址不能自动匹配"};
    const owner=rules?.get(row.mail)?.[2];
    if(owner&&!sameMail.some(x=>x.p.id===owner))return {reason:"此地址已有指定归属，请核对教授库档案"};
    const samePerson=new Set(row.keys.flatMap(k=>[...(byIdentity.get(k)||[])]));
    const pages=[...row.pages].flatMap(k=>[...(byPage.get(k)||[])]);
    const pool=new Set([...sameMail,...samePerson,...pages]);
    // A lab by itself identifies a group, never a specific professor.
    if(!pool.size&&row.lab)for(const x of byLab.get(row.lab)||[]){
      if(x.school===row.school&&compareNames(row.names,x.names)==="cross"&&
        unit(x.p.faculty)===unit(p.faculty)&&x.trusted.length)pool.add(x);
    }
    if(!pool.size)return {};
    const matches=sameMail.filter(x=>samePerson.has(x));
    const qualified=[];
    for(const x of pool){
      const item=x.p,person=people.get(item.id);
      if((owner&&owner!==item.id)||!valid(row.school)||x.school!==row.school||restricted(item)||!x.mail||
        (item.emailType&&item.emailType!=="personal")||item.emailState==="conflict"||
        !personal(item.email,rules)||shared(item.email)||byAddress.get(x.mail)?.size!==1||
        (sameMail.length&&!sameMail.includes(x))||sameMail.length>1)continue;
      const same=sameMail.includes(x);
      const exact=compact(item.name)===compact(p.name);
      const name=exact?"full":compareNames(row.names,x.names);
      if(name==="different"||name==="unknown")continue;
      if(["kaken:","https://researchmap.jp/"].some(prefix=>
        [...row.pages].some(k=>k.startsWith(prefix)&&!x.pages.has(k))&&
        [...x.pages].some(k=>k.startsWith(prefix))))continue;
      // Old exact reimports (including pending records) remain idempotent.
      if(!(same&&name==="full"&&x.mail===row.mail)&&!visible(item))continue;
      const url=[...row.pages].find(k=>x.pages.has(k)&&byPage.get(k)?.size===1);
      if(pages.some(y=>y!==x)&&!url)continue;
      const faculty=valid(unit(p.faculty))&&unit(p.faculty)===unit(item.faculty);
      const lab=!!(x.lab&&x.lab===row.lab&&/^https?:\/\/[^/]+\/.+/.test(x.lab))||
        (unit(p.labName).length>=4&&unit(p.labName)===unit(item.labName));
      const previous=remembered(item,person).find(e=>e.key===fingerprint(row)&&
        (!e.verifiedMail||same)&&(!e.source||byPage.get(e.source)?.size===1));
      let basis="",source="",verifiedMail="";
      if(same&&name==="full")basis="同校姓名与个人邮箱一致";
      else if(previous&&(!previous.source||x.pages.has(previous.source))) {
        basis=previous.basis;source=previous.source;verifiedMail=previous.verifiedMail;
      }else if(same&&(name==="initial"||name==="cross")&&(url||faculty&&lab&&item.emailState==="verified")){
        basis=url?"个人邮箱与个人主页一致":"已核实邮箱、研究科与研究室一致";source=url||"";
      }else if(!same&&name==="full"&&url&&(faculty||lab||x.trusted.includes(url))){
        basis="同校姓名与个人主页一致，沿用库内邮箱";source=url;
      }else if(!same&&name==="full"&&faculty&&lab&&samePerson.size===1&&item.emailState==="verified"&&
        item.identityState==="confirmed"&&x.lab===row.lab&&/^https?:\/\/[^/]+\/.+/.test(x.lab)&&
        valid(unit(p.labName))&&unit(p.labName).length>=4&&unit(p.labName)===unit(item.labName)){
        basis="同校姓名、研究科及研究室名称和网址一致，沿用库内邮箱";
      }else{
        for(const page of x.trusted){
          if(byPage.get(page)?.size!==1||page.startsWith("kaken:"))continue;
          const proof=proofFor(web.evidence(page),row,x);
          if(proof&&(same||proof.verifiedMail)){
            basis="公开个人主页核实姓名与邮箱";source=page;verifiedMail=proof.verifiedMail;
            break;
          }
          requests?.add(page);
        }
      }
      if(!basis)continue;
      const version=digest([p,item.id,item.name,item.email,item.school,item.faculty]);
      const record=(!exact||x.mail!==row.mail)&&!previous&&person?
        {anchor:anchor(item),key:fingerprint(row),basis,source,verifiedMail}:null;
      qualified.push({reuse:item,basis,version,record});
    }
    if(qualified.length===1)return qualified[0];
    const reason = matches.length===1 ? "该地址归属待核，请选择正确档案" : matches.length ? "同校同名且邮箱相同的档案有多份"
      : sameMail.length ? "同一邮箱对应的姓名或学校不同" : pages.length?"个人主页关联的身份需核对":"姓名或所属机构相近，但邮箱不同";
    const related = matches.length ? matches : pool;
    const candidates = [];
    for (const {p:item} of related) {
      if (item.emailState==="conflict" || !visible(item) || restricted(item) || !emailOf(item.email) || shared(item.email) || !personal(item.email,rules) ||
          [...(byAddress.get(keyOf(item.email))||[])].some(x=>restricted(x.p))) continue;
      const {id,name,school,faculty,email,title,labName} = item;
      const card = {id,name,school,faculty,email,title,labName};
      candidates.push({...card,version:digest([p,card])});
    }
    return {reason,candidates};
  }
  async function prepare(rows){
    const requests=new Set();
    for(const row of rows){
      const urls=new Set();
      if(!find(row,urls).reuse)for(const url of urls)requests.add(url);
    }
    await web.warm(requests);
  }
  return {register,find,prepare};
}
