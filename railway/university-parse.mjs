import {createRequire} from "node:module";
import {nkey} from "./university-cohort.mjs";
import {publicURL} from "./university-http.mjs";
const {parse}=createRequire(import.meta.url)("next/dist/compiled/node-html-parser");
const clean=s=>String(s||"").replace(/\s+/g," ").trim();
const txt=e=>clean(e?.textContent);
const pieces=e=>e?.structuredText?.split(/\n/).map(clean).filter(Boolean).slice(0,7).join("、")||"";
const role=/(?:特任|特命|客員|専任|特別|特定|招聘)?(?:准教授|助教|教授|講師)/;
const excluded=/ニュース|退職|名誉教授|元教授|卒業生|修了生|追悼|訃報|受賞|講演会|同窓会|学会報告|新聞記事|シンポジウム|プレスリリース|イベント|Not Found|403 Forbidden|no results|Access Denied|ログイン|ページが見つかり|エラー|アクセス制限|captcha|Cloudflare|Just a moment/i;
const navigation=/教員(?:一覧|紹介|検索|情報|組織|・研究室|データベース)|研究者(?:一覧|情報|総覧|紹介|検索|データベース)|研究室(?:情報|一覧|紹介|総覧)|スタッフ(?:一覧|紹介)?|構成員|メンバー|教職員|教授陣|faculty members|researchers|academic staff|^members$|^staff$|^研究室$|研究分野一覧|^研究組織$|教員を探す|教員を検索|所属別一覧|教員・スタッフ|研究者を探す/i;
const more=/^(?:次へ|次のページ|次の[0-9]+件|次\s*[>›]|next|次ページ|→|[0-9]{1,3})$/i;
const research=/^(?:専門(?:分野|領域)|研究(?:分野|領域|専門分野)|専攻分野|研究テーマ|研究キーワード|キーワード|専門|研究室(?:名|ホームページ|url|hp)?|所属(?:研究科|専攻|学部)?|専攻|職名|職位|氏名|教員名|名前|laboratory|research fields?|keywords?|research interests?)$/i;
const compact=v=>clean(v).replace(/[\s：:]+/g,"");
const label=v=>compact(v).toLowerCase();
function extract(pairs){
 const items={};
 for(let [k,value] of pairs){
  k=label(k);const v=clean(value);
  if(!research.test(k)||!v||v.length>145||/[<>{}@。!?]|(https?:|所属学会|教員一覧|学部生|詳しく|クリック|問い合わせ|略歴|受賞|^\d+$|プロフィール|履歴|卒業|修了|未定|参照|更新日|担当科目|はこちら|名誉|メール|現在の|情報公開)/i.test(v))continue;
  if(/^(?:研究分野|研究領域|研究専門分野|専門分野|専門領域|専門|専攻分野|researchfields?|researchinterests?)$/i.test(k)&&v.length<=100)
    items.field??=v.replace(/[\s/、,;]+$/g,"");
  if(/^(?:研究キーワード|キーワード|keywords?)$/i.test(k))items.keywords??=v;
  if(/^(?:所属.*|専攻)$/.test(k)){
   const a=[...new Set(v.split(/[\s/、,，;；]|大学院|研究科/).filter(t=>/^[\p{L}・ー]{2,35}専攻$/u.test(t)))];
   if(a.length===1)items.major??=a[0];
   if(/^(?:大学院)?[\p{L}・ー]{2,36}研究科$/u.test(v))items.faculty??=v;
  }
  if(/^研究室名?$/.test(k)&&/^[\p{L}\d・ー ]{1,40}研究室$/u.test(v))items.labName??=v;
  if(/^(職位|職名)$/.test(k)&&role.exec(v)?.[0]===v)items.title??=v;
 }
 return items;
}
const profileLine=s=>nkey(s).replace(/(特任|特命|客員|専任|特別|特定|招聘)?(?:准教授|助教|教授|講師)|氏名[:：]?|先生/g,"").replace(/[(（][ァ-ヶー 　a-z.-]+[）)]$/iu,"");
export function parseUniversity(page,domain,names,linked=new Set()){
 const {url,html,checkedAt}=page;
 const doc=parse(html,{comment:false,blockTextElements:{script:true,noscript:true,style:true,pre:false}});
 const title=txt(doc.querySelector("title")).slice(0,220);
 const out={evidence:[],next:[]};
 if(excluded.test(title)||/\/(?:news|events?|seminars?|press|awards?|publications|papers?|alumni|obituary|archives?)\//i.test(url))return out;
 for(const e of doc.querySelectorAll('script,style,noscript,svg,template,footer,iframe,form,[hidden],.breadcrumb'))e.remove();
 const heads=[title,...doc.querySelectorAll('h1,h2,h3,.name,.researcher-name,.prof-name').slice(0,16).map(txt).filter(s=>s.length<=76)];
 const strings=doc.structuredText.split(/\n+/).map(clean).filter(Boolean);
 const whole=nkey(strings.join(" ")),mail=whole.replace(/\[at\]|\(at\)|＠/g,"@");
 if(whole.length>350000)return out;
 const links=doc.querySelectorAll('a[href]').slice(0,1800);
 function link(e){return publicURL(e.getAttribute("href"),domain,url)}
 const labPage=/研究室|laboratory|\bLab\b|講座紹介/i.test(title)||heads.slice(1,4).some(h=>/^[\p{L}・ー]{1,45}研究室$/u.test(h));
 const directory=/教員|faculty|研究者|研究室|研究分野|教職員|教員検索|メンバー|スタッフ|members|研究科|職員名簿|researchers|大学院/i.test(title+" "+heads.slice(1,4).join(" "));
 const byName=new Map();
 for(const a of links){
  const s=txt(a);
  if(!s||s.length>82||excluded.test(s))continue;
  const h=link(a);
  if(!h||h===url)continue;
  const name=profileLine(s);
  if(names.has(name)){
    if(!byName.has(name))byName.set(name,new Set());
    byName.get(name).add(h);out.next.push([h,0,name]);
  }else if(navigation.test(s)||directory&&more.test(s))out.next.push([h,1]);
  else if(/^(?:研究|大学院|学部・大学院|学部・研究科|研究者・教員|研究活動|教員|組織|教員・研究者|研究情報|研究科紹介|研究内容|研究所紹介)$/.test(s))out.next.push([h,2]);
 }
 let pairs=[];
 for(const tr of doc.querySelectorAll("tr").slice(0,550)){
  const cells=tr.childNodes.filter(e=>/^(?:th|td)$/i.test(e.tagName));
  if(cells.length===2&&research.test(label(txt(cells[0]))))pairs.push([txt(cells[0]),pieces(cells[1])]);
 }
 for(const e of doc.querySelectorAll("dt,h2,h3,h4,h5").slice(0,180)){
  if(e.nextElementSibling&&research.test(label(txt(e))))pairs.push([txt(e),pieces(e.nextElementSibling)]);
 }
 const lines=[];
 for(let i=0;i<Math.min(strings.length,230);i++){
   const s=strings[i],m=s.match(/^([^：:]{1,20})[：:]\s*(.+)$/);
   if(m&&research.test(label(m[1])))pairs.push([m[1],m[2]]);
   if(s.length<=95)lines.push(s);
 }
 const named=new Set();
 for(const h of heads) {
  for(const t of h.split(/[|｜【】「」\[\]／:：,、]| - | – | － /)){
   const n=profileLine(t);
   if(names.has(n))named.add(n);
  }
 }
 for(const [tag,nm]of pairs)if(/^(?:氏名|教員名|名前)$/.test(label(tag))&&names.has(profileLine(nm)))named.add(profileLine(nm));
 if(!labPage&&named.size===0&&/研究者|教員|プロフィール|faculty|researcher|profile|教職員|研究員/i.test(title)&&!/一覧|名簿/.test(title)){
  for(const l of lines.slice(0,45)){const k=profileLine(l);if(names.has(k)&&nkey(title).includes(k))named.add(k)}
 }
 const candidates=new Set([...named,...byName.keys(),...linked]);
 if(directory||labPage)for(const name of names.keys())if(name.length>=3&&whole.includes(name))candidates.add(name);
 const units=doc.querySelectorAll("tr,li,dt,.name,.teacher,.member,.staff").slice(0,1600).map(e=>[txt(e),e]).filter(([s])=>s.length<=150&&s.length>1);
 for(const name of candidates){
  if(name.length<2||!names.has(name)||!whole.includes(name))continue;
  const main=named.size===1&&named.has(name)&&!labPage&&(!/教員一覧|教員検索|スタッフ一覧|メンバー|研究者一覧|所属別一覧|faculty list|members/i.test(title))&&(heads.slice(0,3).some(h=>nkey(h).includes(name))||byName.size<2);
  const rows=units.filter(([s])=>nkey(s).includes(name)&&!excluded.test(s));
  const isolated=rows.find(([,e])=>e.tagName==="TR"&&e.childNodes.some(a=>a.tagName&&profileLine(txt(a))===name))||rows.find(([s])=>profileLine(s)===name)||rows.find(([s])=>role.test(s)&&s.length<=78&&(s.split(/[\s|、:：]+/).some(token=>profileLine(token)===name)||s.split(role).some(token=>profileLine(token)===name)));
  const faculty=lines.find(s=>profileLine(s)===name&&role.test(s));
  const nameLink=byName.get(name)?.size===1;
  const group=(directory||labPage)&&!!(isolated||faculty||nameLink||rows.some(([,e])=>e.tagName==="TR"&&e.childNodes.some(a=>a.tagName&&profileLine(txt(a))===name)));
  if(!main&&!group)continue;
  const values=main?extract(pairs):{};
  if(main){
    const intro=lines.slice(0,55);
    const pos=intro.findIndex(s=>profileLine(s)===name);
    if(pos>=0){
      const bio=intro.slice(pos,pos+8);
      const aff=bio.filter(s=>!/[0-9]|経歴|略歴|兼務|学歴|修了|卒業/.test(s));
      const majors=[...new Set(aff.map(l=>l.match(/(?:^|\s|研究科)([\p{L}・ー]{2,32}専攻)(?=\s|$)/u)?.[1]).filter(v=>v&&!/研究科|大学/.test(v)))];
      if(majors.length===1)values.major??=majors[0];
      const titles=[...new Set(aff.map(l=>role.exec(l)?.[0]).filter(Boolean))];
      if(titles.length===1&&aff.some(l=>l===titles[0]||l.endsWith(" "+titles[0])))values.title??=titles[0];
    }
  }
  if(main)values.reference=url;
  if(labPage&&group){
    const labs=[...new Set(heads.flatMap(h=>h.split(/[|｜/／:：\[\]【】]| - /)).map(clean).filter(h=>/^[\p{L}・ー ]{1,36}研究室$/u.test(h)&&!/研究室一覧|所属研究室|各研究室|本研究室|研究室研究室/.test(h)))];
    if(labs.length===1&&/研究室|laboratory|\blab\b/i.test(title)&&!/(一覧|紹介一覧|研究室検索|研究室総覧|複数|名簿)/.test(title)){
      values.labName=labs[0];
      if(!/メンバー|構成員|members?|staff/i.test(title)&&!/\/(?:member|staff|people)/i.test(url))values.lab=url;
    }
  }
  if(isolated){
    const [word,e]=isolated;
    if(profileLine(word)===name&&role.test(word))values.title??=role.exec(word)[0];
    if(e.tagName==="TR"){
      const labels=e.closest("table")?.querySelector("tr")?.childNodes.filter(e=>e.tagName).map(txt)||[];
      const v=e.childNodes.filter(z=>z.tagName).map(txt);
      if(labels.length===v.length&&v.some(a=>profileLine(a)===name)&&labels.some(h=>/氏名|教員名|名前/.test(h))){
        for(const [key,val]of Object.entries(extract(labels.map((a,i)=>[a,v[i]]))))values[key]??=val;
      }
    }
  }
  if(main)for(const a of links){
    const h=link(a);
    if(!h||h===url)continue;
    if(/^(?:研究室(?:の)?(?:ホームページ|ウェブサイト|HP|公式サイト|サイト|URL)|laboratory website|lab website|研究室へ)$/i.test(clean(txt(a))))out.next.push([h,0,name]);
  }
  for(const item of names.get(name)){
    const exactMail=item.mail&&strings.some(s=>s.toLowerCase().replace(/\[at\]|\(at\)|＠/g,"@").split(/[^a-z0-9+_.@-]/).includes(item.mail));
    if(!item.unique&&!exactMail)continue;
    if(!main && !faculty && !isolated && !exactMail && !nameLink)continue;
    if(!main && !role.test(whole) && !exactMail)continue;
    if(!main&&!linked.has(name)&&!nameLink&&!faculty&&!exactMail&&!isolated)continue;
    if(name.length<3&&!exactMail&&!(main&&linked.has(name)))continue;
    out.evidence.push([item.id,{url,checkedAt,name,values,method:main?"profile":labPage?"lab":"directory",exactMail:!!exactMail}]);
  }
 }
 return out;
}
