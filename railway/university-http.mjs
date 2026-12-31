// Public, read-only, university-only HTTP client. No cookies, proxy, environment
// credentials, forwarded headers or automatic redirects. Pin the checked DNS result.
import {lookup} from "node:dns/promises";
import {get} from "node:https";
import {createRequire} from "node:module";
import {setTimeout as wait} from "node:timers/promises";
import {webDomain} from "./university-cohort.mjs";
const ip=createRequire(import.meta.url)("next/dist/compiled/ipaddr.js");
export const routable=address=>ip.isValid(address)&&ip.parse(address).kind()==="ipv4"&&ip.parse(address).range()==="unicast"&&!/^(?:192\.0\.0\.|192\.88\.99\.)/.test(address);
export function publicURL(raw,domain,base,documents=false){
  if(typeof raw!=="string"||!raw.trim()||raw.length>480||!domain||/[\x00-\x20\\<>@"']/.test(raw))return "";
  try{
    const u=new URL(raw,base);
    if(!/^https?:$/.test(u.protocol)||u.username||u.password||u.port||webDomain(u.href)!==domain||
       !/^[a-z0-9.-]+$/.test(u.hostname)||u.hostname.includes("..")||u.hostname.startsWith("xn--"))return "";
    u.protocol="https:";u.hash="";
    let path=decodeURIComponent(u.pathname);
    if(documents&&/\.pdf$/i.test(path))path=path.slice(0,-4);
    if(/[@\\\x00-\x1f%]|(?:admin|login|logout|private|settings|callback|account|reset|unsubscribe|delete|update|wp-json|calendar|edit\.|mailform|shibboleth|contact-form|signin|signout|download|api\/|\/auth\/|\/cgi-bin\/.*mail)|\.(?:zip|png|ico|jpg|webp|pdf|docx?|pptx?|xlsx?|js|css|exe|csv|mp4|svg)$/i.test(path))return "";
    for(const [k,v]of u.searchParams){
      if(k==="choice"&&v==="officehours_r"&&u.hostname==="www.soc.hit-u.ac.jp"&&path==="/teaching/fss/seminar/")continue;
      if(k==="q" && v==="" && u.hostname==="www.u-tokyo.ac.jp" && path==="/focus/ja/people/index.php")continue;
      if(k==="set_language" && /^(ja|en)$/.test(v))continue;
      if(k==="st"&&/^(researcher|field|seeds)$/.test(v))continue;
      if(!/^(?:lang|l|id|uid|rid|person_id|researcher_id|page|p|pageid|per|pp|scrolltop|submit|m|s|a[1-4]|o|org[1-3]_cd|systemid|code|no|pid|teacher|uid|view|post_type|page_id|cid|mode|cat|keyid)$/i.test(k)||
        !/^[a-zA-Z0-9._-]{0,48}$/.test(v)||/delete|logout|reset|edit|login|admin/i.test(v))return "";
    }
    return u.href.length<=500?u.href:"";
  }catch{return ""}
}
export function policy(text,path) {
 const rules=[];
 let enabled=false,group=false,delay=0;
 for(const l of text.split(/\r?\n/)){
   const m=l.replace(/#.*/,"").trim().match(/^([a-z-]+)\s*:\s*(.*)$/i);
   if(!m)continue;
   const k=m[1].toLowerCase(),v=m[2].trim();
   if(k==="user-agent"){enabled=(group&&enabled)||v==="*"||v.toLowerCase()==="sprofileacademic";group=true;continue}
   group=false;
   if(!enabled||!v)continue;
   if(k==="crawl-delay"&&Number(v)>delay)delay=Number(v);
   if(!["allow","disallow"].includes(k)||v.length>400)continue;
   let target=path,matched=true;
   const bits=v.replace(/\$$/,"").split("*");
   for(let i=0;i<bits.length;i++){
     const pos=target.indexOf(bits[i]);
     if(pos<0||(!i&&pos!==0)){matched=false;break}
     target=target.slice(pos+bits[i].length);
   }
   if(matched&&(!v.endsWith("$")||!target||v.endsWith("*$")))rules.push([v.length,k==="allow"]);
 }
 rules.sort((a,b)=>b[0]-a[0]||Number(b[1])-Number(a[1]));
 return {allowed:delay<=30&&(rules[0]?.[1]??true),delay:Math.max(1600,delay*1000)};
}
async function request(href,robots=false,pdf=false){
  const parsed=new URL(href);
  const result=await Promise.race([lookup(parsed.hostname,{family:4}),wait(4000,null,{ref:false})]);
  if(!result||!routable(result.address))throw Error("address");
  return new Promise((resolve,reject)=>{
   const req=get(parsed,{agent:false,family:4,lookup:(_host,_opts,done)=>done(null,result.address,4),
    signal:AbortSignal.timeout(robots||pdf?22000:15000),headers:{"User-Agent":"SProfileAcademic/1.0 (public university faculty verification)","Accept":robots?"text/plain":pdf?"application/pdf":"text/html, application/xhtml+xml","Accept-Language":"ja, en;q=0.4","Accept-Encoding":"identity"}},res=>{
    const status=res.statusCode, type=res.headers["content-type"]||"";
    if(status!==200||(!robots&&!(pdf?/^application\/pdf\b/i:/^(?:text\/html|application\/xhtml\+xml)/i).test(type))){
      resolve({status,location:res.headers.location});res.destroy();return;
    }
    const chunks=[];let n=0;
    res.on("error",reject);
    res.on("data",b=>{n+=b.length;if(n>(robots?350000:pdf?6500000:1800000)){reject(Error("size"));res.destroy()}else chunks.push(b)});
    res.on("end",()=>{try{
      let buffer=Buffer.concat(chunks);
      if(pdf){resolve({status,buffer});return}
      const cs=(type+" "+buffer.subarray(0,4200).toString("ascii")).match(/charset\s*=\s*["']?([\w-]+)/i)?.[1]||"utf8";
      resolve({status,text:new TextDecoder(cs).decode(buffer)});
    }catch(e){reject(e)}});
   });
   req.on("error",reject);
  });
}
// Optional, profile-only supplemental source. The campus URL validator is unchanged.
export function mapProfile(raw,base){
  try{
    const u=new URL(raw,base);
    if(u.origin!=="https://researchmap.jp"||u.username||u.password||u.search||
       !/^\/[a-zA-Z0-9][a-zA-Z0-9_.-]{1,79}\/?$/.test(u.pathname)||
       /^\/(?:user|login|admin|search|logout|auth|api|account|edit|register|help|contact|download|settings)(?:\/|$)/i.test(u.pathname))return "";
    u.hash="";return u.href;
  }catch{return ""}
}
// Only fixed campus name forms. Never allow search URLs as evidence.
const soran="kenkyushadb.lab.u-ryukyu.ac.jp hyoka.ofc.kyushu-u.ac.jp w-rdb.waseda.jp er-web.ynu.ac.jp kyoiku-kenkyudb.omu.ac.jp www.k-ris.keio.ac.jp researchers2.ao.ocha.ac.jp researchers.office.ehime-u.ac.jp univdb.rikkyo.ac.jp kugakujo.kansai-u.ac.jp eradb-ref.yamanashi.ac.jp profs.provost.nagoya-u.ac.jp researchers.adm.tottori-u.ac.jp researchers.adm.niigata-u.ac.jp soran.cc.okayama-u.ac.jp hri.ad.hit-u.ac.jp univdb.iwate-u.ac.jp researcher.yokohama-cu.ac.jp c-research.chuo-u.ac.jp".split(" ");
const free="kdb.iimc.kyoto-u.ac.jp kuid-rm-web.ofc.kobe-u.ac.jp researchers.general.hokudai.ac.jp rdb.gunma-u.ac.jp researchers.kumamoto-u.ac.jp researchers.ir.nagasaki-u.ac.jp nrd.nagoya-cu.ac.jp researchers.uec.ac.jp seeds.office.hiroshima-u.ac.jp".split(" ");
export function campusForm(d,name){
  if(!d||!/^[\p{L}\p{M} .・·’-]{2,70}$/u.test(name))return "";
  const same=h=>webDomain("https://"+h+"/")===d;
  const h=soran.find(same),f=free.find(same),n=encodeURIComponent(name);
  if(h)return "https://"+h+"/search?m=name&l=ja&s=1&search_type=2&n="+n;
  if(f)return "https://"+f+"/search/search.html?typeSearch=mFreeword&lang=ja&st=researcher&type=Name&keyword="+n;
  if(d==="tsukuba.ac.jp")return "https://trios.tsukuba.ac.jp/ja/researchers?q="+n;
  if(d==="u-tokyo.ac.jp")return "https://www.u-tokyo.ac.jp/focus/ja/people/index.php?q="+n;
  return "";
}
export function reader(stopped,minDelay=1600,linkedProfiles=false){
 const times=new Map(),bots=new Map(),paused=new Set();
 const robotErrors=new Map();
 function category(e){
   if(e?.name==="AbortError"||e?.code==="ETIMEDOUT")return "timeout";
   if(["address","ENOTFOUND","EAI_AGAIN","ECONNRESET","ECONNREFUSED","size","ENETUNREACH","UNABLE_TO_VERIFY_LEAF_SIGNATURE","CERT_HAS_EXPIRED"].includes(e?.code||e?.message))return e.code||e.message;
   return "network";
 }
 const stats={requests:0,html:0,denied:0,failed:0};
 async function pace(u,ms){
  const next=Math.max(Date.now(),times.get(u.host)||0);
  ms=Math.max(ms,minDelay);
  times.set(u.host,next+ms);
  if(next>Date.now())await wait(next-Date.now());
  if(stopped()||paused.has(u.host))throw Error("stop");
 }
 async function load(h,domain,task,form,documents=false){
   try{
    const map=linkedProfiles&&domain==="researchmap.jp";
    let url=form|| (map?mapProfile(h):publicURL(h,domain,undefined,documents));
    for(let k=0;k<4&&url;k++){
      const u=new URL(url);
      if(!bots.has(u.origin))bots.set(u.origin,(async()=>{
        await pace(u,1600);
        let r;
        try{r=await request(u.origin+"/robots.txt",true)}
        catch(e){
          if(!["timeout","ECONNRESET","EAI_AGAIN"].includes(category(e)))throw e;
          await pace(u,4500);r=await request(u.origin+"/robots.txt",true);
        }
        if(r.status===404||r.status===410)return "";
        if(r.status!==200||typeof r.text!=="string"||/^\s*</.test(r.text)){
          robotErrors.set(u.origin,"robots"+r.status);return null;
        }
        return r.text
      })().catch(e=>{robotErrors.set(u.origin,"robots-"+category(e));return null}));
      const b=await bots.get(u.origin);
      const pol=b===null?null:policy(b,u.pathname+u.search);
      if(!pol?.allowed){if(task){task.denied=true;task.issue=robotErrors.get(u.origin)||"policy"}stats.denied++;return}
      await pace(u,pol.delay);stats.requests++;
      const pdf=documents&&/\.pdf$/i.test(decodeURIComponent(u.pathname));
      const r=await request(url,false,pdf);
      if(task&&r.status!==200)task.issue="http"+r.status;
      if([429,503].includes(r.status))paused.add(u.host);
      if(task&&[408,500,502,504].includes(r.status))task.transient=true;
      if([301,302,303,307,308].includes(r.status)){url=map?(mapProfile(r.location,url).replace(/\/$/,"")===url.replace(/\/$/,"")?mapProfile(r.location,url):""):publicURL(r.location,domain,url,documents);continue}
      if(pdf&&r.buffer?.subarray(0,5).toString()==="%PDF-"){
        return {url,buffer:r.buffer,checkedAt:Date.now()};
      }
      if(r.text){stats.html++;return {url,html:r.text,checkedAt:Date.now()}}
      break;
    }
   }catch(e){if(task){task.transient=true;task.issue=category(e)}}
   stats.failed++;
 }
 // Cache non-ac.jp directory pages for discovery. These are never proof URLs.
 const directories=new Map();
 function institute(k,t){
   if(!["mecha","system","electronics"].includes(k))return;
   const host="www.kait.jp",url="https://"+host+"/education/pg_"+k+"/academic/";
   if(!directories.has(k))directories.set(k,load("",host,t,url));
   return directories.get(k);
 }
 return {document:(h,d,t)=>load(h,d,t,"",true),read:(h,d,t)=>load(h,d,t,""),stats,institute,
   search:(d,name,t)=>load("",d,t,campusForm(d,name)),
   kaken:(id,t)=>/^\d{8}$/.test(id)?load("","nrid.nii.ac.jp",t,"https://nrid.nii.ac.jp/ja/nrid/10000"+id+"/"):undefined
 };
}
