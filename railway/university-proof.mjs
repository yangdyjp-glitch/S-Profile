// Independent evidence review for the frozen December cohort. No network or DB calls.
import {createRequire} from "node:module";
import {nkey,campus} from "./university-cohort.mjs";
import {publicURL} from "./university-http.mjs";
import {deepPage} from "./university-faculty.mjs";
const {parse}=createRequire(import.meta.url)("next/dist/compiled/node-html-parser");
const role=/^(?:特任|専任|特別|特定|招聘)?(?:准教授|助教|教授|講師)$/u;
const disallow=/退官|名誉|前任|歴代|元教授|退職|学生一覧|追悼|卒業生|訃報|過去の|研究業績一覧|(?:emeritus|former|retired|alumni|obituary|past members)\b/i;
const skip=/\/(?:archives?|alumni|past|news|old|former|event|jobs?|20(?:0\d|1\d|2[0-5]))(?:[./_-]|$)/i;
const directory=/教員|研究者|所属|研究室|メンバー|教授|組織|スタッフ|研究科|研究部門|faculty|staff|people|members?|researchers?/i;
const more=/^(?:[ぁ-んァ-ン]|[a-zＡ-Ｚ]|[あかさたなはまやらわ]行|次のページ|次へ|次頁|所属一覧|研究者一覧|職員一覧|教員一覧|スタッフ紹介|研究室一覧|全教員|五十音順|組織別|専攻別|全て表示|もっと見る|教員データベース|教員検索|教員紹介|研究者検索|研究者総覧|学系別|staff list|faculty directory|faculty members|next|all faculty)$/i;
const clear=t=>String(t||"").replace(/\s+/g," ").trim();
const keyed=t=>nkey(clear(t).replace(/(?:特任|専任|特別|特定|招聘)?(?:准教授|助教|教授|講師)|先生$/gu,""));
export function inspectProof(page,c,task){
 const section=deepPage(page,c,task.linked||[],task.depth||0);
 const {url,html}=page;
 const root=parse(html,{comment:false,blockTextElements:{script:true,style:true,noscript:true}});
 const title=clear(root.querySelector("title")?.text);
 if(!title||disallow.test(title)||skip.test(url)||/認証|ログイン|captcha|forbidden|not found|access denied|404|403/i.test(title))return {matches:new Map(),next:new Map()};
 for(const e of root.querySelectorAll("script,style,noscript,footer,iframe,template,[hidden],svg"))e.remove();
 const heading=[title,...root.querySelectorAll("h1,h2,.researcher-name,.name-gng,.profile-name").slice(0,5).map(e=>clear(e.text))];
 const intro=root.structuredText.split(/\n/).map(clear).filter(Boolean).slice(0,110);
 if(directory.test(heading.join(" "))){
   for(const a of root.querySelectorAll("a[href]").slice(0,2400)){
     const label=clear(a.text);if(!label||label.length>70||disallow.test(label))continue;
     const u=publicURL(a.getAttribute("href"),c.domain,url);
     if(!u||u===url||skip.test(u)||section.next.has(u)||section.next.size>=750)continue;
     const name=keyed(label.split(/[（(]/)[0]);
     if(c.names.has(name)&&name.length>=3)section.next.set(u,{linked:[name],level:0,depth:1});
     else if(more.test(label)&&task.depth<4)section.next.set(u,{linked:[],level:2,depth:task.depth+1});
   }
 }
 // Some universities obfuscate addresses on a single faculty row. Require
 // one complete name cell, one exact role cell and a single institutional mail.
 if(directory.test(heading.join(" "))){
   for(const row of root.querySelectorAll("tr").slice(0,1600)){
     const label=clear(row.text);
     if(!label||label.length>420||disallow.test(label)||/卒業|兼任終了|募集|非常勤|歴史|職歴|経歴/.test(label))continue;
     const cells=row.childNodes.filter(x=>x.tagName==="TD"||x.tagName==="TH").map(e=>clear(e.text));
     const names=cells.map(nkey).filter(n=>c.names.has(n));
     const titles=cells.filter(t=>role.test(t));
     if(names.length!==1||titles.length!==1||c.names.get(names[0]).length!==1)continue;
     const item=c.names.get(names[0])[0];
     if(!item.unique||!item.mail||campus(item.mail)!==c.domain)continue;
     const emails=cells.map(t=>t.toLowerCase().normalize("NFKC").replace(/\s*(?:\[at\]|\(at\)|【at】|@)\s*/gi,"@").replace(/\s*(?:\[dot\]|\(dot\))\s*/gi,".")).filter(t=>t.includes("@"));
     if(emails.length!==1||emails[0]!==item.mail)continue;
     const old=section.matches.get(item.id);
     if(old&&old.values.title&&old.values.title!==titles[0]){section.matches.delete(item.id);continue}
     if(!old||old.method==="directory")section.matches.set(item.id,{name:names[0],values:{title:titles[0]},method:"directory",checkedAt:page.checkedAt,url,exactMail:true,isolated:true});
   }
 }
 for(const [id,ev] of section.matches){
   if(ev.method!=="profile")continue;
   ev.head=heading.some(h=>h.split(/[|｜【】\[\]（）:：／,、]| - | – | － /).some(t=>keyed(t)===ev.name));
   const pos=intro.findIndex(s=>keyed(s)===ev.name);
   const bio=pos===-1?[]:intro.slice(pos,pos+6);
   const local=bio.join(" ");
   const roles=new Set(local.match(/(?:特任|専任|特別|特定|招聘)?(?:准教授|助教|教授|講師)/g)||[]);
   const mail=local.toLowerCase().normalize("NFKC").replace(/\s*(?:\[at\]|\(at\)|@)\s*/gi,"@").replace(/\s*(?:\[dot\]|\(dot\))\s*/gi,".").match(/[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}/g)||[];
   const item=c.names.get(ev.name)?.find(x=>x.id===id);
   ev.exactMail=mail.length===1&&mail[0]===item?.mail;
   ev.mailConflict=mail.some(m=>m!==item?.mail);
   ev.active=ev.head&&roles.size===1&&roles.has(ev.values.title)&&!disallow.test(local)&&!/兼任終了|経歴|プロフィール更新停止|20(?:0\d|1\d|2[0-5])年度/.test(local);
 }
 return section;
}
export function consider(map,item,c,ev){
 if(!item||!item.unique||item.inferred||item.domain!==c.domain||campus(item.mail)!==c.domain||
    !item.mail||nkey(item.name)!==ev.name||ev.name.length<2||c.names.get(ev.name)?.length!==1||
    !publicURL(ev.url,c.domain)||!Number.isSafeInteger(ev.checkedAt))return;
 let hit=map.get(item.id);
 if(!hit){hit={pages:new Map(),titles:new Set(),profiles:new Set()};map.set(item.id,hit)}
 if(ev.mailConflict)hit.blocked=true;
 const title=ev.values?.title;
 if(title&&role.test(title))hit.titles.add(title);
 const ref=ev.values?.reference;
 if(ref&&publicURL(ref,c.domain))hit.profiles.add(ref);
 if(hit.pages.size<10)hit.pages.set(ev.url,ev);
}
export function decide(hit,item,c){
 if(!hit||hit.blocked||hit.titles.size!==1||hit.profiles.size>1||item.unique!==true||!item.mail||item.inferred)return;
 const pages=[...hit.pages.values()];
 const supports=pages.filter(ev=>role.test(ev.values?.title)&&ev.name===nkey(item.name));
 for(const ev of supports){
   const ref=ev.values.reference;
   const tied=!!ref&&item.urls.includes(ref)&&c.refs.get(ref)?.size===1&&c.refs.get(ref).has(item.id);
   const profile=ev.method==="profile"&&ev.active&&ref===ev.url;
   const pair=profile&&supports.find(x=>x.method==="directory"&&x.url!==ref&&x.values.reference===ref&&x.values.title===ev.values.title);
   if(!((profile&&(ev.exactMail||tied||pair))||(ev.method==="directory"&&ev.exactMail&&ev.isolated)))continue;
   const values={title:ev.values.title};
   if(profile)values.reference=ref;
   for(const key of ["field","keywords","major","labName","lab","faculty"]){
     if(profile&&ev.values[key]&&!pages.some(other=>other.values[key]&&other.values[key]!==ev.values[key]))values[key]=ev.values[key];
   }
   return {name:ev.name,method:ev.method,url:ev.url,checkedAt:ev.checkedAt,exactMail:ev.exactMail,values,
     basis:ev.exactMail?"mail":tied?"record":"directory",second:pair?.url};
 }
}
