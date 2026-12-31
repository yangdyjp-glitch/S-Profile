// Discovery only. No roster uploads, cookies, accounts, email fields or profile writes.
import {setTimeout as wait} from "node:timers/promises";
import {createRequire} from "node:module";
import {nkey} from "./university-cohort.mjs";
import {publicURL,mapProfile,campusForm} from "./university-http.mjs";
import {nameOf,scan} from "./university-pending-scan.mjs";
import {university} from "../lib/profile/universities.mjs";
import {evaluate} from "./university-four.mjs";
const {parse}=createRequire(import.meta.url)("next/dist/compiled/node-html-parser");
const unique=a=>[...new Set(a.filter(Boolean))];
const safe=s=>/^[\p{L}\p{M} .・·’'-]{2,70}$/u.test(s)&&!/(?:研究室|教務|事務|窓口|不明|未設定|待核|担当者|教授$)/.test(s);
const kana=s=>String(s||"").normalize("NFKC").replace(/\s+/gu," ").trim();
export function terms(r){
  const original=kana(r.name);
  if(/[@＠<>\\]|https?:|(?:\[\s*at\s*\]|\(\s*at\s*\))/i.test(original))return;
  // Search-only presentation variants. The original identity and four checks are immutable.
  const raw=original.replace(/[\u200B-\u200D\uFEFF]/gu,"").replace(/[‐‑‒–—]/gu,"-")
    .replace(/^(?:氏名|教員名|名前|name)\s*:\s*/i,"").replace(/^(?:Dr\.|Prof\.)\s*/i,"")
    .replace(/(?:准教授|教授|講師|先生|助教|博士|老师|老師)$/,"").trim()
    .replace(/^([\p{Script=Latin} .’'-]+),\s*([\p{Script=Latin} .’'-]+)$/u,"$1 $2")
    .replace(/\s*[(【\[]\s*[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Latin}・ー .’'-]{1,70}\s*[)】\]]$/u,"")
    .replace(/^[●■・※\s]+|[,、:・\s]+$/gu,"").trim();
  if(!safe(raw)||!/\p{L}/u.test(raw)||/姓名待核|未確認|匿名|待确认|不詳/.test(raw))return;
  const schoolName=kana(university(r.school)?.ja||r.school);
  const school=safe(schoolName)&&/(大学|學|学院|高専|研究|univ|college|institute|学園|学校|大學|大$)/i.test(schoolName)?schoolName:"";
  const name=/\p{Script=Han}/u.test(raw)?raw.replaceAll(" ",""):raw;
  const alt=name.replace(/[髙﨑澤邊邉齋齊國廣櫻濱德龍]/g,c=>("高崎沢辺辺斎斉国広桜浜徳竜")["髙﨑澤邊邉齋齊國廣櫻濱德龍".indexOf(c)]);
  return {name,raw,school,alt};
}
// Independent serial lines per service. Honour Retry-After and suspend unhealthy sources.
function serial(origin,delay,stop){
  let tail=Promise.resolve(),next=0,failures=0,cool=0;
  return (path,params)=>{
    const job=tail.then(async()=>{
      if(stop()||Date.now()<cool)return;
      await wait(Math.max(0,next-Date.now()));
      if(stop())return;
      try{
        const u=new URL(path,origin);u.search=new URLSearchParams(params);
        const r=await fetch(u,{redirect:"error",signal:AbortSignal.timeout(15000),
          headers:{"User-Agent":"SProfileAcademic/1.0 (https://github.com/yangdyjp-glitch/S-Profile; faculty verification)","Accept":"application/json"}});
        if(!r.ok){
          const after=r.headers.get("retry-after")||"";
          if([403,429,503].includes(r.status))cool=Math.max(Date.now()+(r.status===403?21600000:300000),
            Date.now()+(Number(after)||0)*1000,Date.parse(after)||0);
          await r.body?.cancel();throw Error("unavailable");
        }
        const chunks=[];let bytes=0;
        for await(const chunk of r.body){
          if((bytes+=chunk.length)>3000000)throw Error("size");
          chunks.push(chunk);
        }
        const doc=JSON.parse(Buffer.concat(chunks));
        if(doc.error)throw Error("service");
        failures=0;return doc;
      }catch{if(++failures>=4){cool=Math.max(cool,Date.now()+300000);failures=0}}
      finally{next=Date.now()+delay}
    });
    tail=job.catch(()=>{});return job;
  };
}
export function sources(stop){
  const wd=serial("https://www.wikidata.org",3200,stop);
  const cr=serial("https://api.crossref.org",1800,stop);
  const wiki=q=>wd("/w/api.php",{format:"json",maxlag:5,...q});
  return {
    async authors({raw,school}){
      const a=await cr("/works",{"query.author":raw,...(school?{"query.affiliation":school}:{}),rows:8,select:"author,DOI"});
      if(!Array.isArray(a?.message?.items))return;
      const found=[];
      for(const work of a.message.items){
        for(const p of work.author||[]){
          if(![p.name,(p.family||"")+(p.given||""),(p.given||"")+(p.family||"")].some(x=>x&&nkey(x)===nkey(raw)))continue;
          if(/^10\.\d+\/[^\s<>"@]{1,160}$/i.test(work.DOI))found.push({doi:work.DOI,school:!!school&&!!p.affiliation?.some(x=>nkey(x.name).includes(nkey(school)))});
        }
      }
      return found.slice(0,3);
    },
    async identities({name,alt}){
      const search=search=>wiki({action:"wbsearchentities",language:/\p{Script=Han}/u.test(search)?"ja":"en",uselang:"ja",search,limit:6,type:"item"});
      let a=await search(name);
      if(!Array.isArray(a?.search))return;
      if(!a.search.length&&alt!==name)a=(await search(alt))||a;
      const ids=unique((a.search||[]).filter(x=>/^Q\d+$/.test(x.id)&&[x.label,x.match?.text].some(label=>label&&[nkey(name),nkey(alt)].includes(nkey(label)))).map(x=>x.id)).slice(0,3);
      if(!ids.length)return [];
      const b=await wiki({action:"wbgetentities",ids:ids.join("|"),props:"claims|labels",languages:"en|ja"});
      return ids.map(id=>{
        const e=b?.entities?.[id],values=k=>(e?.claims?.[k]||[]).map(v=>v.mainsnak?.datavalue?.value).filter(x=>typeof x==="string");
        return {id,roman:e?.labels?.en?.value?.slice(0,70),site:values("P856").slice(0,3),
          map:values("P5029").find(s=>/^[a-zA-Z0-9_.-]{2,80}$/.test(s)),
          nrid:values("P9776").find(s=>/^\d{8}$/.test(s))};
      });
    }
  };
}
const prior=/退職|退官|訃報|過去の所属|旧教員|卒業生|歴代|名誉|former|retired|alumni|emeritus/i;
export function links(page,keys,domain,all=false){
  const root=parse(page.html);
  for(const e of root.querySelectorAll("script,style,noscript,nav,footer,iframe,template,[hidden]"))e.remove();
  const text=nkey(root.structuredText);
  const match=keys.some(k=>k&&text.includes(k));
  const refs=[],maps=[];
  if(match&&!prior.test(root.querySelector("title")?.text||"")){
    for(const a of root.querySelectorAll("a[href]").slice(0,3500)){
      const label=kana(a.text),h=a.getAttribute("href")?.replaceAll("&amp;","&");
      if(!h||prior.test(label))continue;
      const exact=keys.includes(nameOf(label))||keys.includes(nameOf(a.querySelector(".name,.researcher-name")?.text||""));
      if(exact||all){
        const url=publicURL(h,domain,page.url);
        if(url&&url!==page.url&&(exact||/研究室|ホームページ|公式サイト|個人ページ|大学|プロフィール|homepage|laboratory|website|profile/i.test(label)||!h.startsWith("/")))refs.push(url);
        const map=mapProfile(h.replace(/\?lang=(ja|en)$/,""),page.url);
        if(map)maps.push(map);
      }
    }
  }
  return {match,refs:unique(refs),maps:unique(maps)};
}
export async function examine(row,base,client,api,stop,extra){
  const q=terms(row)||base?.searchAlias;
  const result={id:row.id,number:row.number,original:row.scope,attempts:[],leads:[],read:0,grade:"—",best:0,scope:"unmatched"};
  if(!q)return {...result,scope:"manual",reason:"invalidQuery"};
  const p=base?{...base,hits:[],read:0,failed:0,denied:0}:null;
  const unchanged=!!p&&row.name===p.name&&row.school===p.rawSchool&&row.faculty===p.faculty&&row.mail===p.mail;
  const d=p?.domain||"",keys=unique([nameOf(q.name),nameOf(q.alt)]);
  const refs=[],maps=[],done=new Set();
  const campus=async (what,fetchPage,all=false,proof=false)=>{
    if(stop())return;
    const trace={};let page;
    try{
      page=await fetchPage(trace);
      if(!page){result.attempts.push({source:what,state:trace.denied?"denied":"failed"});return}
      const data=links(page,keys,d,all);
      result.attempts.push({source:what,url:page.url,state:data.match?"candidate":"read",at:page.checkedAt});
      if(what==="form"||what==="directory")result.formRead=true;
      if(data.match)result.leads.push(what);
      refs.push(...data.refs);maps.push(...data.maps);
      if(proof&&unchanged&&publicURL(page.url,d)){
        // Re-use the original scanner on the untouched university page only.
        const site={domain:d,four:true,ids:new Map([[p.id,p]]),names:base.siteNames,faculties:new Set()};
        const state=scan(site,page,{labs:[]},(u,k,id,kind)=>{
          if(id===p.id&&u)(kind==="map"?maps:refs).push(u);
        },(who,h)=>{if(who.id===p.id)p.hits.push(h)});
        if(state==="read"){p.read++;result.read++}
      }
    }catch{result.attempts.push({source:what,state:"parseError"})}
  };
  const byName=async()=>{
    if(!unchanged)return;
    if(q.school==="神奈川工科大学"&&client.institute){
      for(const k of ["mecha","electronics","system"]){
        await campus("directory",t=>client.institute(k,t));
        if(result.leads.includes("directory"))break;
      }
    }
    if(!d)return;
    if(d==="shonan-it.ac.jp"&&nkey(row.faculty).includes("工学研究科")){
      for(const k of ["machine","electricity"]){
        await campus("directory",t=>client.read("https://www.shonan-it.ac.jp/teachers/graduate-"+k+"/",d,t));
        if(result.leads.includes("directory"))break;
      }
    }
    const searchDomain=d==="keio.jp"?"keio.ac.jp":d==="waseda.ac.jp"?"waseda.jp":d;
    if(campusForm(searchDomain,q.name)){
      await campus("form",t=>client.search(searchDomain,q.name,t));
      if(result.formRead&&!refs.length&&q.alt!==q.name)await campus("form",t=>client.search(searchDomain,q.alt,t));
    }
    if(d==="tmu.ac.jp")await campus("directory",t=>client.read("https://www.tmu.ac.jp/stafflist.html",d,t));
  };
  const [works,ids]=await Promise.all([api.authors(q),api.identities(q),byName()]);
  if(stop())throw Error("lease");
  result.crossref=works!==undefined;result.wikidata=ids!==undefined;
  result.queried=!!(result.crossref||result.wikidata||result.formRead&&result.attempts.some(x=>x.source==="form"&&x.url));
  if(works?.length){result.works=works;result.leads.push("author")}
  if(ids?.length){
    result.identities=ids.map(({site,...rest})=>rest);result.leads.push("identity");
    for(const v of ids){
      refs.push(...v.site.map(u=>publicURL(u,d)));
      if(v.map)maps.push(mapProfile("https://researchmap.jp/"+v.map));
      if(v.nrid)await campus("kaken",t=>client.kaken(v.nrid,t),true);
    }
  }
  if(unchanged){
    // A romanized alias can locate a page, never replace the original name in scan().
    const roman=ids?.length===1?ids[0].roman:"";
    if(!refs.some(Boolean)&&result.formRead&&roman&&safe(roman)&&/^[A-Za-z .’-]+$/.test(roman)&&
        !keys.includes(nameOf(roman))&&campusForm(d,roman)){
      keys.push(nameOf(roman));
      await campus("form",t=>client.search(d,roman,t));
    }
    maps.push(p.hint);
    for(const u of unique(maps).filter(u=>mapProfile(u)).slice(0,2))await campus("researchmap",t=>client.read(u,"researchmap.jp",t),true);
    if(extra?.official?.length)refs.unshift(...extra.official);
    refs.push(p.home,p.lab,...p.urls);
    for(let i=0;i<refs.length&&done.size<6&&i<80&&!stop();i++){
      const u=publicURL(refs[i],d);
      if(!u||done.has(u))continue;
      done.add(u);await campus("campus",t=>client.read(u,d,t),false,true);
    }
    if(p.hits.length){
      Object.assign(result,evaluate(p),{scope:"matched",evidence:p.hits.slice(0,12)});
    }else result.reason="noUniversityEvidence";
  }else result.reason="changedOrRemoved";
  result.leads=unique(result.leads);
  if(!result.queried)result.searchFailure=true;
  result.checkedAt=Date.now();
  return result;
}
