import {createRequire} from "node:module";
import {nkey} from "./university-cohort.mjs";
import {publicURL} from "./university-http.mjs";
import {parseUniversity} from "./university-parse.mjs";
import {keywordsOf} from "./professor-keywords.mjs";
const {parse}=createRequire(import.meta.url)("next/dist/compiled/node-html-parser");
const text=e=>(e?.text||"").replace(/\s+/gu," ").trim();
const role=/(?:特任|特命|客員|専任|特別|特定|招聘|卓越)?(?:准教授|助教|教授|講師)/u;
const discard=/名誉|前任|退職|元教授|兼任終了|卒業|修了|退官|移籍|過去の|歴代|亡く|追悼|訃報|旧メンバー|旧職員|学生一覧|退任|退所|旧スタッフ|退室|異動|募集|同窓|alumni|former|emeritus|past members|obituary|archive|シンポジウム|受賞|論文一覧|イベント|講演会|プレスリリース|エラー|not found|captcha|access denied|ログイン|202[0-5]年度|20[01]\d年度/i;
const organization=/研究者|教員|教職員|研究員|研究室|研究科|講座|研究グループ|スタッフ|研究所|メンバー|構成員|faculty|researchers|people|members|staff|laboratory/i;
const nav=/教員|研究者|教職員|教授陣|スタッフ|メンバー|構成員|研究室|研究グループ|分野一覧|研究組織|所属別|氏名別|五十音|研究分野別|研究部門|氏名順|人名検索|研究科一覧|組織一覧|ラボ一覧|教職員|研究チーム|研究員一覧|^職員一覧|members?|faculty|laboratories|researchers|directory|academic staff|^staff$|^people$/i;
const broad=/専攻$|学系$|研究所$|研究科$|学部$|学科$|講座$|^学部・大学院$|^研究組織$|^研究活動$|^研究紹介$|^大学院$|^組織$|^研究内容$|^学部・研究科$|^研究$|^about us$|^departments?$/i;
const skipPath=/\/(?:news|event[s]?|press|seminar[s]?|interview[s]?|publications?|jobs?|syllabus|recruit|calendar|archives?|awards?|blog|alumni|announcements?|past|former|obituary|20(?:0\d|1\d|2[0-5]))(?:[./_-]|$)|\/(?:ex_teachers|past_members|old_members)|;jsessionid/i;
const personal=/\/(?:k0001_\d+|html\/[\d\w-]+_ja|profile\/(?:ja\.)?[a-z0-9_-]+|researcher\/[0-9]+|stafflist\/data\/\w+\/[0-9]+|(?:ja|jp)\/[0-9a-f]{12,}|person\.php\?person_id=\d+)(?:\.html?)?(?:\/)?$/i;
const tagName=s=>nkey(s.trim().replace(/[(（][ァ-ヶーA-Za-z 　.-]+[）)]$/u,"").replace(/[(（]?(?:特任|特命|専任|特別|特定|招聘|客員)?(?:准教授|助教|教授|講師)[）)]?/gu,"").replace(/^[・■●]|先生$/g,""));
const pieces=e=>(e?.structuredText||"").split(/\n+/).map(s=>s.trim()).filter(Boolean);
const acceptable=s=>s&&s.length<=142&&!/[<>@?。]|所属学会|講演|Tel:|Fax:|こちら|プロフィール|メール|卒業|学位|受賞|更新|募集|連絡先|担当科目|https?:/i.test(s);
const normalized=s=>s.trim().replace(/[\s：:]+/g,"");
function extra(v,label,raw){
 const k=normalized(label),s=raw.trim();
 if(!acceptable(s)||discard.test(s))return;
 if(/^(研究分野|専門分野|専門領域|研究領域|専門|専門研究分野|研究テーマ|researchfields?|researchinterests?)$/i.test(k)&&s.length<=100)v.field??=s;
 if(/^(キーワード|研究キーワード|keywords?)$/i.test(k))v.keywords??=keywordsOf(s);
 if(/^(研究室|研究室名)$/.test(k)&&/^[\p{L}・ー\d ]{1,40}研究室$/u.test(s))v.labName??=s;
 if(/^(所属|所属研究科|専攻|所属専攻|所属・職名|研究科)$/.test(k)){
  const major=[...s.matchAll(/(?:^|研究科|[\s／/])([\p{L}・ー]{2,32}専攻)(?=$|[\s/／])/gu)].map(m=>m[1]);
  if(major.length===1&&!/大学|学部|研究科/.test(major[0]))v.major??=major[0];
  if(/^(大学院)?[\p{L}・ー]{2,34}研究科$/u.test(s))v.faculty??=s.replace(/^大学院/,"");
 }
}
function roleOf(s){
 const roles=new Set(s.match(new RegExp(role.source,"gu"))||[]);
 return roles.size===1?[...roles][0]:"";
}
function mailIn(s,item){
 return !!item.mail&&s.toLowerCase().replace(/\s*(?:\[at\]|\(at\)|＠)\s*/g,"@").split(/[^a-z0-9+_.@-]/).includes(item.mail);
}
const score=e=>(e.method==="profile"?14:e.method==="lab"?4:0)+Object.keys(e.values).length*2+(e.exactMail?5:0);
export function combine(a,b) {
 if(!a)return b;
 if(!b)return a;
 const [main,alt]=score(b)>score(a)?[b,a]:[a,b];
 const merged={...main,values:{...main.values},proof:{...main.proof}};
 for(const [k,v] of Object.entries(alt.values)){
  if(!merged.values[k]&&v&&k!=="title"&&k!=="faculty"&&k!=="major"){
   merged.values[k]=v;merged.proof[k]=alt.proof?.[k]||alt.url;
  }
 }
 return merged;
}
export function deepPage(page,campus,related=[],depth=0){
 const {url,checkedAt,html}=page,{domain,names}=campus;
 const matches=new Map(),next=new Map();
 const out={matches,next};
 if(skipPath.test(url))return out;
 const root=parse(html,{comment:false,blockTextElements:{script:true,style:true,noscript:true}});
 const base=publicURL(root.querySelector("base[href]")?.getAttribute("href"),domain,url)||url;
 const link=e=>publicURL(e?.getAttribute("href"),domain,base);
 const title=text(root.querySelector("title"));
 if(!title||discard.test(title)||/403|認証|ERROR|表示できません|ページが見つかり/i.test(title))return out;
 for(const e of root.querySelectorAll("script,style,noscript,input,button,select,textarea,iframe,svg,footer,[hidden],.breadcrumb,template"))e.remove();
 const head=[title,...root.querySelectorAll("h1,h2,h3,.name,.researcher-name,.name-gng").slice(0,10).map(text)].join(" ");
 const staff=organization.test(head),labPage=/研究室|Laboratory|\bLab\b/i.test(title);
 const ambiguous=new Set(),refSeen=new Map();
 function follow(h,level,n="",cost=1){
  if(!h||h===url||skipPath.test(h)||depth+cost>7||next.size>=650)return;
  const prior=next.get(h);
  if(!prior)next.set(h,{level,depth:depth+cost,linked:n?[n]:[]});
  else{prior.level=Math.min(prior.level,level);if(n&&!prior.linked.includes(n))prior.linked.push(n)}
 }
 function offer(n,values,method,section){
  if(!names.has(n)||discard.test(section))return;
  for(const it of names.get(n)){
   if(it.saved)continue;
   const exactMail=mailIn(section,it);
   const tied=values.reference&&it.urls.includes(values.reference)&&campus.refs.get(values.reference)?.size===1;
   if((!it.unique||n.length<3||it.inferred&&n.length<4)&&!exactMail&&!tied)continue;
   if(!Object.keys(values).length)continue;
   const e={name:n,values,method,checkedAt,url,exactMail};
   if(values.reference){
     if(refSeen.has(n)&&refSeen.get(n)!==values.reference)ambiguous.add(n);
     refSeen.set(n,values.reference);
   }
   matches.set(it.id,combine(matches.get(it.id),e));
  }
 }
 const links=root.querySelectorAll("a[href]").slice(0,3500);
 for(const a of links){
  const h=link(a);if(!h||skipPath.test(h))continue;
  if(personal.test(h)&&staff&&a.querySelector(".card-body .name")){
   const n=tagName(text(a.querySelector(".card-body .name")));
   const t=text(a.querySelector(".position"));
   if(names.has(n)&&t&&roleOf(t)===t&&!discard.test(text(a))){
    const v={reference:h,title:t};
    extra(v,"研究分野",text(a.querySelector(".field")));
    offer(n,v,"directory",text(a));follow(h,0,n);
   }
   continue;
  }
  const s=text(a)||a.getAttribute("title")||text(a.querySelector("img"))||a.querySelector("img")?.getAttribute("alt")||"";
  if(!s||s.length>130||discard.test(s))continue;
  const n=tagName(s);
  if(names.has(n)){
   follow(h,0,n);
   if(staff&&personal.test(h)&&!personal.test(url)&&!discard.test(text(a.closest("tr,li,p")||a))&&
     /教員|研究者一覧|研究者検索|研究者総覧|所属別|研究グループ|スタッフ|構成員|組織|faculty|研究室一覧/i.test(head))
     offer(n,{reference:h},"directory",s);
   continue;
  }
  if(/^(?:次へ|次のページ|次の[0-9]+件|次\s*[>›»＞]|Next|[>›»]|次ページ)$/i.test(s)||a.getAttribute("rel")==="next"){
    if(staff||/\/search|people|affiliation/.test(url))follow(h,1,"",0);
  }else if(staff&&/^\d{1,3}$/.test(s)&&/[?&](?:p|pageid|page)=/i.test(h))follow(h,2,"",0);
  else if(nav.test(s)&&s.length<=50)follow(h,2);
  else if(broad.test(s)&&s.length<=35)follow(h,3);
  else if(staff&&s.length<38&&/\/(?:staff|faculty|member|people|laboratory|labs?|teacher|professor)s?\//i.test(h)&&!personal.test(h))follow(h,3);
 }
 const lines=pieces(root);
 const namedHead=new Set();
 for (const str of [title,...root.querySelectorAll("h1,h2,.researcher-name,.name-gng").slice(0,5).map(text)]){
  for(const part of str.split(/[\[【】\]（）:：|｜／,、]| - | – | － /)){
    const n=tagName(part);
    if(names.has(n))namedHead.add(n);
  }
 }
 // Limit a personal-page match to an exact heading or a structured researcher ID.
 if(!root.querySelector(".card-body.result")&&!/\/search(?:[/?#.]|$)/i.test(url)&&
    !/一覧|教員検索|研究者検索|名簿|メンバー|スタッフ紹介|members|staff list|講座一覧/i.test(title)){
  const candidates=new Set(namedHead);
  if(personal.test(url))for(const s of lines.slice(0,80))if(names.has(tagName(s)))candidates.add(tagName(s));
  if(candidates.size===1){
   const n=[...candidates][0],small=new Map([[n,names.get(n)]]);
   const pos=lines.slice(0,85).findIndex(s=>tagName(s)===n);
   const intro=lines.slice(Math.max(0,pos),Math.max(0,pos)+8).join(" ");
   const looksPersonal=personal.test(url)||(namedHead.has(n)&&!labPage&&
     (nkey(title).includes(n)||tagName(text(root.querySelector("h1")))===n||/個人|プロフィール|研究者詳細|faculty profile/i.test(title))&&
     (related.includes(n)||role.test(intro)||/個人|教員紹介|プロフィール|研究者詳細|研究者情報|教員データ|研究者総覧|faculty profile/i.test(title)));
   if(looksPersonal&&pos!==-1&&!discard.test(intro)&&!discard.test(lines.slice(Math.max(0,pos-1),pos+3).join(" "))){
    const original=parseUniversity(page,domain,small,new Set(related)).evidence.find(([,e])=>e.method==="profile");
    const v={...original?.[1]?.values,reference:url};
    const titleRole=roleOf(lines.slice(pos,pos+5).filter(s=>s.length<=48&&!/経歴|学歴|卒業|採用|受賞|過去/.test(s)).join(" "));
    if(titleRole&&!v.title)v.title=titleRole;
    const labLinks=links.filter(a=>/^(研究室(?:ウェブサイト|のホームページ|ホームページ|サイト|HP|URL)|Laboratory website|lab website)$/i.test(text(a))).map(link).filter(h=>h&&h!==url);
    if(new Set(labLinks).size===1&&labLinks[0].startsWith("https://"))v.lab=labLinks[0];
    if(v.lab)follow(v.lab,0,n);
    if(v.title||original||personal.test(url))offer(n,v,"profile",intro);
   }
  }
 }
 if(staff||role.test(head)||/\/(?:staff|faculty|members?|people|teachers?|researchers?|laboratory|lab)(?:[./_-]|$)/i.test(url)){
  const nodes=root.querySelectorAll("tr,.card-body.result,.teacherList li,.staff-item,.member-item,.researcher,.info_wrap,li,dt,dd,p,h2,h3,h4,h5,.name,.position,.member,.staff,.professor,.faculty,.teacher,.prof-name,.researcher-name,.person,.laboratory_staff-person").slice(0,3500);
  for(const e of nodes){
    const line=text(e);
    if(line.length<2||line.length>420||discard.test(line))continue;
    const card=e.querySelector(".name-gng a"),row=e.tagName==="TR",cells=row?e.childNodes.filter(z=>/^(TD|TH)$/.test(z.tagName)):[];
    const v={},labels=row?e.closest("table")?.querySelector("tr")?.childNodes.filter(z=>/^(TD|TH)$/.test(z.tagName)).map(text)||[]:[];
    let name=card?tagName(text(card)):"",a=card;
    const single=e.querySelector(".name");
    if(!name&&single)name=tagName(text(single));
    if(!name&&row){
     const exact=cells.filter(c=>names.has(tagName(text(c))));
     if(exact.length!==1)continue;
     name=tagName(text(exact[0]));a=exact[0].querySelector("a[href]");
    }
    if(!name&&line.length<90&&role.test(line)){
     name=tagName(line);
     a=e.querySelector("a[href]");
     if(!names.has(name)&&a&&names.has(tagName(text(a)))&&e.querySelectorAll("a[href]").length===1)name=tagName(text(a));
    }
    if(!names.has(name))continue;
    const heading=e.closest("section")?.querySelector("h2,h3,h4");
    if(heading&&discard.test(text(heading)))continue;
    const t=roleOf(line);
    const ref=link(a);
    if(ref&&personal.test(ref)){v.reference=ref;follow(ref,0,name)}
    if(!t&&!v.reference)continue;
    if(t&&((card||single)&&text(e.querySelector(".name-title,.position"))===t||
      (!row&&tagName(line)===name)||row&&cells.some(c=>text(c)===t)))v.title=t;
    if(card){
      extra(v,"研究分野",[...new Set(text(e.querySelector(".kaknh-bnrui")).split("、"))].join("、"));
      extra(v,"所属",text(e.querySelector(".org-cd")));
    }
    if(row&&cells.length===labels.length&&labels.some(l=>/^(氏名|教員名|名前|研究者氏名)$/.test(normalized(l)))){
      cells.forEach((c,i)=>{
        extra(v,labels[i],text(c));
        if(normalized(labels[i])==="研究分野-キーワード"){
          const rowText=text(c);
          const [f,k]=rowText.startsWith("- ")?["",rowText.slice(2)]:rowText.split(" - ");
          extra(v,"研究分野",f.replace(/ -$/,""));
          if(k)extra(v,"キーワード",k);
        }
        if(/^研究室(?:サイト|ホームページ|HP)?$/.test(normalized(labels[i]))&&c.querySelectorAll("a[href]").length===1){
          const site=link(c.querySelector("a[href]"));
          if(site&&site!==ref&&!personal.test(site))v.lab=site;
        }
      });
    }
    if(t&&card&&text(e.querySelector(".name-title"))!==t)delete v.title;
    const group=e.closest(".teacherList");
    if(group&&v.reference&&group.querySelectorAll(".teacherList__title a[href]").length===1){
      const l=group.querySelector(".teacherList__title a[href]"),h=link(l);
      if(h&&h!==v.reference&&text(l).includes("研究室サイト"))v.lab=h;
    }
    if(labPage&&t&&tagName(line)===name){
      const label=title.split(/[|｜／:：]/).map(s=>s.trim()).find(s=>/^[\p{L}・ー ]{2,38}研究室$/u.test(s)&&!/(各研究室|本研究室|研究室一覧)/.test(s));
      if(label)v.labName=label;
    }
    offer(name,v,labPage?"lab":"directory",line);
  }
 }
 for(const [id,e]of matches)if(ambiguous.has(e.name)&&!e.exactMail)matches.delete(id);
 return out;
}
