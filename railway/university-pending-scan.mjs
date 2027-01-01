// Public campus indexes are parsed once per page. No profile data in search queries.
import {createRequire} from "node:module";
import {schoolKey} from "./professor-names.mjs";
import {personal as individual} from "./professor-email-type.mjs";
import {nkey,campus} from "./university-cohort.mjs";
import {publicURL,mapProfile} from "./university-http.mjs";
import {currentAffiliation,profileAffiliation} from "./university-affiliation.mjs";
import {supplement} from "./university-review-links.mjs";
import {labFieldCandidate} from "./university-lab-field.mjs";
import {classify} from "./university-pilot.mjs";
const {parse}=createRequire(import.meta.url)("next/dist/compiled/node-html-parser");
const clean=s=>String(s||"").normalize("NFKC").replace(/\s+/gu," ").trim();
const role=/(?:特任|特定|客員|特命|専任)?(?:准教授|助教|教授|講師)|\b(?:(?:associate|assistant|full) )?(?:professor|lecturer)\b/gi;
export const nameOf=s=>nkey(clean(s).replace(/^(氏名|教員名|名前|name)\s*:?\s*/i,"").replace(role,"").replace(/^Dr\.\s*|先生$|\s*\([ァ-ヶーA-Za-z .-]+\)$/gi,"").replace(/^[・:■●]+|[,、:]+$/g,""));
const past=/訃報|退職|退官|前任|元教授|卒業生|修了生|歴代|名誉|旧教員|過去の|20(?:0\d|1\d|2[0-5])年度|former|emeritus|retired|obituary|alumni|past members/i;
const nav=/研究者(?:検索|情報|総覧|一覧|紹介)|教職員|教員(?:組織|紹介|検索|一覧|情報|名簿)|研究室(?:一覧|紹介)|スタッフ|メンバー|構成員|所属別|研究組織|学部・大学院|研究科一覧|faculty|researchers|^members$|^people$|^staff|^次へ|^次の|^next\b/i;
const list=/一覧|名簿|名録|スタッフ|教員検索|研究者検索|構成員|メンバー|members|staff list|faculty directory/i;
const bad=/captcha|access denied|forbidden|not found|認証が必要|ページが見つかり|just a moment/i;
const uniq=a=>[...new Set(a.filter(Boolean))];
const faculty=s=>nkey(s).replace(/^大学院/,"");
const cut=/^(?:研究業績|学歴|経歴|受賞|論文|略歴|職歴|履歴|過去|publications|education|career)/i;
// Only decode explicit separators and single-address mailto links. No
// synthesis from a name, a missing domain, image pixels or an address pattern.
function refreshMail(value){
  return clean(value).toLowerCase().replace(/[\u200b\u200c\u200d\ufeff]/gu,"")
    .replace(/\s*(?:\[|\(|【|〔|〈|<|\{)\s*(?:at(?:\s*mark)?|アット(?:マーク)?|@)\s*(?:\]|\)|】|〕|〉|>|\})\s*/giu,"@")
    .replace(/\s*(?:\[|\(|【|〔|〈|<|\{)\s*(?:dot|ドット|\.)\s*(?:\]|\)|】|〕|〉|>|\})\s*/giu,".")
    .replace(/\s*(?:アットマーク|@)\s*/gu,"@")
    .replace(/(?<=[a-z0-9_-])\s+at\s+(?=[a-z0-9-]+(?:\.|\s+dot\s+))/gi,"@")
    .replace(/(?<=[a-z0-9-])\s+dot\s+(?=[a-z0-9-])/gi,".")
    .replace(/(@[a-z0-9-]+(?:\s*\.\s*[a-z0-9-]+)+)/gi,v=>v.replace(/\s/g,""));
}
const mailPattern=/(?<![a-z0-9._+@%-])[a-z0-9_+-]+(?:\.[a-z0-9_+-]+)*@(?:[a-z0-9-]+\.)+[a-z]{2,}(?![a-z0-9@_-]|\.[a-z0-9])/gi;
function addressLink(href){
  try{
    const v=decodeURIComponent(href.slice(7).split("?")[0]).trim();
    return v.match(mailPattern)?.[0]===v?v:"";
  }catch{return ""}
}
const mailLabel=/^(?:電子メール|メール|e[- ]?mail|電子郵便)(?:アドレス| address)?\s*:?$/i;
const sharedContact=/共用|共同アドレス|事務|広報|教務|窓口|代表|秘書|入試|共通メール|研究室(?:宛|共通|連絡先|メール)|office|secretar|admission|(?:lab(?:oratory)?|group|team)\s*(?:contact|e-?mail)/i;
// Inherit only an exact unit caption or adjacent heading, never a page-wide guess.
function withUnit(row,p,lines){
  const dep=faculty(p.faculty);
  if(!p.refresh||!dep||!/(研究科|研究院|学府|学院|専攻|教育部)$/.test(dep)||
      /研究科|研究院|学府|学院|専攻|教育部|学術院|学位プログラム|graduate school/i.test(lines.join(" ")))return lines;
  const box=row.closest("table,ul,ol");
  if(!box||box.querySelector("[rowspan],th[colspan]")||box.tagName==="TABLE"&&box.querySelector("h1,h2,h3,h4,h5,h6"))return lines;
  const caption=box.querySelector("caption"),prev=box.previousElementSibling;
  const labels=[caption,(/^H[1-6]$/i.test(prev?.tagName)?prev:null)].filter(Boolean).map(x=>clean(x.text));
  if(labels.length!==1||faculty(labels[0]).replace(/(?:所属)?教員(?:一覧|紹介|名簿)?$/,"")!==dep)return lines;
  return [labels[0],...lines];
}
function attributedName(s){
  // Keep the full written name. Never match a reading alone or a substring.
  return nameOf(s.replace(/\s*\([\p{Script=Hiragana}\p{Script=Katakana}ー・\s]{2,40}\)\s*$/u,""));
}
function evidence(p,page,kind,lines,ref,emails){
  const text=lines.join(" ");
  if(text.length>1600||past.test(text))return;
  const block=clean([text,...emails].join(" ")).toLowerCase();
  const m=p.refresh?refreshMail(block):block
    .replace(/\s*(?:\[at\]|\(at\)|【at】|アットマーク|@)\s*/gi,"@")
    .replace(/\s*(?:\[dot\]|\(dot\)|【dot】)\s*/gi,".");
  const addresses=uniq(m.match(p.refresh?mailPattern:/[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}/g)||[]);
  if(p.refresh&&addresses.length){page.mailInBlock=true;page.mailOnPage=true}
  const exactMail=!!p.mail&&addresses.length===1&&addresses[0]===p.mail&&p.campusMail;
  const dep=faculty(p.faculty);
  const department=dep.length>=4&&nkey(text).includes(dep);
  // An education entry, old affiliation or departmental contact cannot establish current teaching.
  const currentUnit=department&&/(?:研究科|研究院|学府|学院|学術院|教育部|専攻|学位プログラム|graduate school)/i.test(dep)
    &&!/(?:卒業|修了|出身|学歴|最終学歴|取得学位|博士課程在籍|元所属|旧所属|退任|離任|経歴|履歴|education:|alumnus|formerly|graduated)/i.test(text);
  const personal=!(p.refresh&&sharedContact.test(text))&&!/(?:お問い合わせ先|事務室|事務局|教務係|秘書室|代表アドレス|共通メール|laboratory office)/i.test(text);
  const titles=uniq(text.match(role)||[]);
  const h={kind,url:page.url,ref,at:page.checkedAt,exactMail,department,currentUnit,personal,
    schoolShown:!!p.school&&!!page.schoolText?.includes(p.school),
    role:titles.length===1?titles[0]:"",ambiguous:titles.length>1,
    mailConflict:!!p.mail&&addresses.length>0&&!exactMail};
  // Only the private refresh job collects labelled fields from an exact profile.
  if(p.refresh&&addresses.length){
    const addr=addresses[0];
    const reason=addresses.length!==1?"multiple":
      !personal||/共同/.test(text)||!individual(addr)?"shared":
      !p.domain||campus(addr)!==p.domain?"domain":
      h.mailConflict?"conflict":
      kind==="directory"&&p.faculty&&!currentUnit?"unit":
      !(exactMail||emails.length===1||/(?:メール|e[- ]?mail|電子郵便)/i.test(text)||kind==="directory"&&currentUnit)?"label":
      !h.role&&!h.ambiguous&&exactMail&&currentUnit&&p.confirmed&&
        lines.some(s=>faculty(clean(s).replace(/^所属\s*:?\s*/,""))===dep)?"contactOnly":
      !h.role||h.ambiguous?"role":"candidate";
    (page.mailFlags??={})[reason]=true;
    if(reason==="candidate")h.address=addr;
    else if(reason==="contactOnly")h.contactOnly=true;
    else h.exactMail=false;
  }
  if(p.refresh&&kind==="profile"&&h.role&&!h.ambiguous){
    h.noOtherUnit=!/(研究科|研究院|学府|学院|学術院|教育部|専攻|学位プログラム|graduate school|退任|離任|元所属)/i.test(text);
    const affiliation=profileAffiliation(lines,{school:p.rawSchool,faculty:p.faculty,major:p.major});
    if(affiliation){h.faculty=affiliation.faculty;h.major=affiliation.major}
    const labels=lines.map((line,i)=>{
      const label=line.match(/^(研究キーワード|研究分野|専門分野)\s*[:：]?\s*(.*)$/u);
      return label&&(label[2]||lines[i+1]);
    }).filter(s=>s&&/^[\p{L}\p{M}・、 ,ー／()（）-]{2,100}$/u.test(s)&&
      !/学歴|教授|助教|講師|大学|所属|経歴|論文|キーワード|専門分野|研究分野|連絡|電子|メール|研究室|業績|受賞|担当科目|学会/.test(s));
    if(labels.length===1)h.keywords=labels[0];
  }
  if(!p.major&&department&&!h.mailConflict){
    const expected={...p,school:p.rawSchool};
    const a=profileAffiliation(lines,expected)||lines.map(s=>currentAffiliation(s,expected)).find(Boolean);
    if(a)h.major=a.major;
  }
  return h;
}
export function scan(site,page,task,add,record){
  const {url,html}=page;
  const root=parse(html,{comment:false,blockTextElements:{script:true,style:true,noscript:true}});
  for(const el of root.querySelectorAll("script,style,noscript,footer,iframe,template,[hidden],svg,nav"))el.remove();
  if(site.refresh)for(const el of root.querySelectorAll("aside,[aria-hidden=true],ruby rt,ruby rp"))el.remove();
  const title=clean(root.querySelector("title")?.text);
  if(bad.test(title))return "denied";
  if(past.test(title)||/\/(?:news|past|archive[s]?|old|former|events?|alumni|20(?:0\d|1\d|2[0-5]))(?:[./_-]|$)/i.test(url))return "skipped";
  const body=root.querySelector("main")||root;
  if(site.refresh)page.mailOnPage=!!refreshMail(body.structuredText).match(mailPattern)||body.querySelectorAll("a[href]").some(a=>/^mailto:/i.test(a.getAttribute("href")));
  if(page.mailOnPage&&site.refresh){
    const content=nkey(body.structuredText);
    if([...site.names.keys()].some(name=>name&&content.includes(name)))page.mailFlags={nameSeen:true};
  }
  if(site.four){
    page.schoolText=schoolKey([title,...root.querySelectorAll("header,h1,h2").slice(0,12).map(e=>clean(e.text).slice(0,180))].join(" "));
    const pattern=/アットマークと\s*([a-z0-9.-]+\.jp)\s*を補/gi;
    const suffix=uniq([...clean(body.text).matchAll(pattern)].map(m=>m[1].toLowerCase()));
    if(suffix.length===1&&suffix[0]===site.domain)page.explicitSuffix=suffix[0];
  }
  const key=site.refresh?attributedName:nameOf;
  const lookup=s=>s&&s.length<=100?site.names.get(key(s)):undefined;
  const href=a=>publicURL(a.getAttribute("href"),site.domain,url);
  const mails=node=>node.querySelectorAll("a[href]").map(a=>a.getAttribute("href")||"")
    .filter(s=>/^mailto:/i.test(s)).map(s=>s.slice(7).split("?")[0]);
  const links=root.querySelectorAll("a[href]").slice(0,3000);
  const names=new Set();
  for(const a of links){
    const label=clean(a.text);
    if(!label||label.length>100||past.test(label))continue;
    const who=lookup(label),u=href(a);
    if(!u||u===url)continue;
    if(who){
      for(const p of who){names.add(p.key);add(u,0,p.id)}
    }else if(nav.test(label)||(list.test(title)&&/^\d{1,3}$/.test(label))||site.faculties.has(faculty(label)))add(u,3);
  }
  const heads=[title,...body.querySelectorAll("h1,h2,.name-gng,.profile-name,.researcher-name,.faculty-name,.researcher_name"+(site.refresh?",[itemprop=name],.teacher-name":"")).slice(0,15).map(e=>clean(e.text))];
  const subjects=uniq(heads.flatMap(h=>h.split(/[|｜【】\[\]:：／]| - | – /).flatMap(s=>lookup(s)||[])));
  if(subjects.length&&new Set(subjects.map(p=>p.key)).size===1&&(!names.size||(names.size===1&&names.has(subjects[0].key)))&&!list.test(title)){
    const lines=body.structuredText.split(/\n/).map(clean).filter(Boolean).slice(0,160);
    for(const p of subjects){
      const pos=lines.findIndex(s=>key(s)===p.key);
      if(pos<0)continue;
      const block=lines.slice(pos,pos+28);
      const end=block.findIndex((s,i)=>i>0&&(cut.test(s)||(lookup(s)&&nameOf(s)!==p.key)));
      const current=block.slice(0,end<0?undefined:end);
      if(p.refresh){
        const boundary=current.findIndex((s,i)=>i>0&&/^(?:関連教員|メンバー|スタッフ|教員一覧|共同研究者|研究室一覧|大学院生|学生一覧|関連研究者|他の教員|共同担当|members|staff|students|related researchers)/i.test(s));
        if(boundary>0)current.length=boundary;
        if(body.querySelectorAll("h1").length>1||
           body.querySelectorAll(".person,.member-item,.staff-item,.teacher-card,.faculty-item,.profile-card,.teacher-item,.faculty-card,.staff-card,.member-card,.researcher-item,.teacher-list li,.faculty-list li,.staff-list li").length>1||
           body.querySelectorAll("[itemprop=name],.teacher-name,.profile-name,.researcher-name,.faculty-name").length>1)continue;
        const headers=new Set(body.querySelectorAll("h2,h3,h4,h5,h6").map(n=>clean(n.text)));
        const limit=current.findIndex((s,i)=>{
          if(!i||!headers.has(s)||key(s)===p.key)return false;
          const field=faculty(s.replace(role,"").replace(/^所属\s*:?\s*/,"").trim());
          if(!field||field===faculty(p.faculty))return false;
          return !/^(?:所属|職名|氏名|職位|肩書|現職|連絡先|連絡先情報|お問い合わせ|基本情報|教員情報|プロフィール|研究分野|専門分野|研究テーマ|研究キーワード|電子メール|メール(?:アドレス)?|e[- ]?mail(?: address)?|contact(?: information| details)?|affiliation|position|profile|research interests)\s*:?$/i.test(s);
        });
        if(limit>0)current.length=limit;
      }
      const local=body.querySelectorAll("a[href]").filter(a=>{
        if(!/^mailto:/i.test(a.getAttribute("href")))return false;
        const label=clean(a.text);
        if(!p.refresh)return label&&current.includes(label);
        const cell=a.closest("dd,td");
        const before=cell?.previousElementSibling;
        if(before&&/^(TH|DT|TD)$/i.test(before.tagName)&&mailLabel.test(clean(before.text))&&
           !clean(cell.text)&&cell.querySelectorAll("a[href]").length===1&&
           current.includes(clean(before.text))&&lines.filter(s=>s===clean(before.text)).length===1)return true;
        if(label&&current.includes(label)&&lines.filter(s=>s===label).length===1)return true;
        const box=a.closest("tr,li,p,dd,div");
        const line=clean(box?.text);
        return !!line&&line.length<180&&/(?:メール|e-?mail|電子郵便)/i.test(line)&&
          current.some(s=>s===line)&&lines.filter(s=>s===line).length===1;
      });
      const mail=local.map(a=>p.refresh?addressLink(a.getAttribute("href")):a.getAttribute("href").slice(7).split("?")[0]).filter(Boolean);
      const h=evidence(p,page,"profile",current,url,mail);
      if(!h)continue;
      record(p,h);
      if(!p.unique||p.inferred||h.mailConflict)continue;
      const profiles=uniq(links.map(a=>mapProfile(a.getAttribute("href"))));
      if(profiles.length===1)add(profiles[0],1,p.id,"map");
      for(const a of links){
        const s=clean(a.text);
        if(/^(?:.{0,35}研究室(?:ホームページ|サイト|HP|URL)?|laboratory(?: website)?|lab website)$/i.test(s)&&!s.includes("一覧"))add(href(a),1,p.id,"lab");
        if(/^(?:プロフィール|研究者詳細|個人ホームページ|研究者情報|教員紹介|faculty profile|profile)$/i.test(s))add(href(a),1,p.id);
      }
    }
  }
  const rows="tr,.staff-item,.member-item,.researcher,.person,.teacherList li,.card-body.result,.faculty-item"+(site.refresh?",.teacher-card,.profile-card,.teacher-item,.faculty-card,.staff-card,.member-card,.researcher-item,.teacher-list li,.faculty-list li,.staff-list li,[itemtype$=\'/Person\']":"");
  for(const row of body.querySelectorAll(rows).slice(0,1800)){
    if(site.refresh&&(row.querySelector(rows)||row.querySelectorAll(".name,.name-gng,.researcher-name,.profile-name,.teacher-name,.faculty-name,[itemprop=name]").length>1||row.querySelectorAll("h2,h3,h4").length>1))continue;
    if(row.text.length>650||past.test(row.text)||site.refresh&&
      ((clean(row.text).match(role)||[]).length>1||row.querySelectorAll("a[href]").filter(a=>/^[\p{Script=Han}]{1,4} [\p{Script=Han}]{1,4}$/u.test(clean(a.text))).length>1))continue;
    const labels=row.querySelectorAll("td,th,.name,.researcher-name,.name-gng,a"+(site.refresh?",h2,h3,h4,dt,.profile-name,.teacher-name,.faculty-name,[itemprop=name]":""));
    const ps=uniq(labels.flatMap(n=>lookup(clean(n.text))||[]));
    if(!ps.length||new Set(ps.map(p=>p.key)).size!==1||row.querySelectorAll(".name,.name-gng").length>1)continue;
    const lines=row.structuredText.split(/\n/).map(clean).filter(Boolean);
    const anchors=row.querySelectorAll("a[href]").filter(a=>lookup(clean(a.text)));
    const ref=anchors.length===1?href(anchors[0]):"";
    for(const p of ps){
      const addresses=p.refresh?row.querySelectorAll("a[href]").map(a=>a.getAttribute("href")).filter(s=>/^mailto:/i.test(s)).map(addressLink).filter(Boolean):mails(row);
      if(page.explicitSuffix&&p.mail&&row.querySelectorAll("td").length>=2){
        const last=clean(row.querySelectorAll("td").at(-1).text).toLowerCase();
        if(/^[a-z0-9._+-]+$/.test(last)&&last+"@"+page.explicitSuffix===p.mail)addresses.push(p.mail);
      }
      const h=evidence(p,page,"directory",withUnit(row,p,lines),ref,addresses);
      if(h)record(p,h);
    }
  }
  for(const id of task.labs){
    const p=site.ids.get(id);
    if(!p||!p.unique||p.inferred||p.field||p.keywords)continue;
    const a=labFieldCandidate({...p,lab:url,verifiedLabLink:true},page);
    if(a)p.labHint=a;
  }
  return "read";
}
export function checkMap(p,page){
  const a=supplement(p,page);
  if(a?.major&&!p.major)p.mapMajor={major:a.major,url:page.url};
  return !!a;
}
export function rating(p){
  const detail={points:[0,0,0,0,0,0]};
  const r=classify(p,p.hits,detail);
  if(!p.hits.length&&p.unique&&!p.inferred&&!p.read){
    r.reason=p.denied?"restricted":p.failed?"unreachable":"noHit";
  }
  if(p.unique&&!p.inferred&&!r.flags.includes("conflict")&&p.hits.some(h=>h.exactMail||h.department)){
    const choices=p.hits.filter(h=>h.major);
    if(p.mapMajor)choices.push(p.mapMajor);
    if(uniq(choices.map(h=>h.major)).length===1)Object.assign(detail,{major:choices[0].major,majorURL:choices[0].url});
    if(p.labHint)Object.assign(detail,{field:p.labHint.field,labName:p.labHint.labName,labURL:p.labHint.url});
  }
  return {...r,...detail};
}
