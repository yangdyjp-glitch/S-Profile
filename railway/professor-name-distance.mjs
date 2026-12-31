// Read-only follow-up on the "different" bucket only. These are spelling
// comparisons, never person identifiers. No names, links or mailboxes in logs.
import {inspect,personKey,cleanName} from "./professor-address.mjs";
import {sortCatalog} from "./professor-pages.mjs";
import {compact} from "./professor-ai.mjs";
import {Converter} from "opencc-js";
const han=/^\p{Script=Han}+$/u;
const latin=/^[\p{Script=Latin}\p{M}.'’-]+$/u;
const fold=s=>s.normalize("NFD").replace(/\p{M}/gu,"").replace(/[.'’\-]/gu,"");
let tw;
const alt=s=>(tw??=Converter({from:"tw",to:"cn"}))(s);
const common=s=>s.replace(/(\p{Script=Han})々/gu,"$1$1").replace(/𠮷/gu,"吉")
  .replace(/[神神]/gu,"神").replace(/德/gu,"徳").replace(/[塚塚]/gu,"塚").replace(/[羽羽]/gu,"羽");
const possible=s=>s.replace(/[齋齊斎斉斋齐]/gu,"齐").replace(/[島嶋嶌岛]/gu,"岛")
  .replace(/[冨富]/gu,"富").replace(/[舘館馆]/gu,"馆").replace(/[竜龍龙]/gu,"龙")
  .replace(/[濵浜濱滨]/gu,"滨").replace(/[榮栄荣]/gu,"荣").replace(/[峰峯]/gu,"峰")
  .replace(/[澤沢泽]/gu,"泽").replace(/[崎埼碕﨑]/gu,"崎").replace(/[桝枡]/gu,"枡")
  .replace(/[ヶケ]/gu,"ケ").replace(/[廣広广]/gu,"广").replace(/[斉齊齐]/gu,"齐");
function entry(row,state){
  const {profile:p,sources}=row;
  const raw=personKey(p.name),core=common(raw);
  const plain=core.replace(/^(?:特聘|特任|特命|特定|客座|客員|名誉|准|副|助理|助|兼任|講師|讲师|专任|専任|教授|导师|博士)+/u,"")
    .replace(/(?:特聘|特任|特命|特定|客座|客員|名誉|講師|讲师|研究員|研究员|准教授|副教授|教授|导师|博士|先生|老师|老師|助教|教員|教员|教授職)+$/u,"");
  const variant=alt(plain),canon=possible(variant);
  const latinKey=latin.test(raw)?fold(raw):"";
  const tokens=latinKey?cleanName(p.name).toLowerCase().split(/[\s,]+/u).map(fold).filter(Boolean).sort().join(" "):"";
  const sourceSheets=new Set(),aliases=new Set();
  for(const s of sources){
    if(s.removed||s.unavailable)continue;
    sourceSheets.add(JSON.stringify([s.file,s.sheet]));
    for(const [,file,sheet] of s.copies||[])sourceSheets.add(JSON.stringify([file,sheet]));
    const key=personKey(s.name);
    if(key)aliases.add(key);
  }
  const link=state.people.get(p.id)?.academicReview?.url;
  return {raw,core,plain,variant,canon,latinKey,tokens,sourceSheets,aliases,link,faculty:compact(p.faculty),lab:p.lab};
}
function overlaps(a,b){for(const k of a)if(b.has(k))return true;return false}
function similarity(x,y){
  const a=Array.from(x),b=Array.from(y);
  let prev=Array.from({length:b.length+1},(_,i)=>i);
  for(let i=1;i<=a.length;i++){
    const cur=[i];
    for(let j=1;j<=b.length;j++)cur[j]=Math.min(prev[j]+1,cur[j-1]+1,prev[j-1]+Number(a[i-1]!==b[j-1]));
    prev=cur;
  }
  return 1-prev[b.length]/Math.max(a.length,b.length);
}
export function comparison(a,b){
  if(a.raw===b.raw||a.core===b.core)return "glyph";
  if(a.plain&&a.plain===b.plain)return "title";
  if(a.variant&&a.variant===b.variant)return "traditional";
  if(a.canon&&a.canon===b.canon)return "possibleGlyph";
  if(a.latinKey&&(a.latinKey===b.latinKey||a.tokens===b.tokens))return "latin";
  if(overlaps(a.aliases,b.aliases))return "sourceAlias";
  const x=a.canon,y=b.canon;
  if(!x||!y)return "unclear";
  if(x.includes(y)||y.includes(x))return "short";
  const u=Array.from(x),v=Array.from(y);
  if(u.length===v.length){
    if(u.filter((c,i)=>c!==v[i]).length===1)return "one";
    if([...u].sort().join("")===[...v].sort().join(""))return "reordered";
  }else{
    const [lo,hi]=u.length<v.length?[u,v]:[v,u];
    if(hi.length===lo.length+1&&hi.some((_,i)=>hi.slice(0,i).concat(hi.slice(i+1)).join("")===lo.join("")))return "missing";
  }
  if(han.test(x)&&han.test(y)){
    if(!u.some(c=>v.includes(c)))return "disjoint";
    if(u.length>=3&&v.length>=3 && x.slice(0,2)===y.slice(0,2))return "prefix";
  }
  if(similarity(x,y)>=0.65)return "near";
  return "different";
}
const inc=(o,k,n=1)=>o[k]=(o[k]||0)+n;
const strong=new Set(["glyph","title","traditional","latin","sourceAlias"]);
const far=new Set(["disjoint","different"]);
export function reviewGroups(duplicates,state,collect){
  const stats={groups:0,profiles:0,pairs:0,groupTypes:{},pairTypes:{},details:{},nearTypes:{},breakdown:{},sizes:{},max:0,substitutions:{}};
  for(const {reason,rows} of duplicates){
    if(reason!=="different")continue;
    const items=rows.map(row=>entry(row,state)),n=items.length;
    stats.groups++;stats.profiles+=n;stats.max=Math.max(n,stats.max);
    inc(stats.sizes,n===2?"two":n<=5?"threeToFive":n<=10?"sixToTen":"overTen");
    const kinds=new Set(),co=new Set();
    let hasFar=false,hasNear=false,hasStrong=false;
    for(let i=0;i<n;i++)for(let j=i+1;j<n;j++){
      const a=items[i],b=items[j],k=comparison(a,b);
      kinds.add(k);stats.pairs++;inc(stats.pairTypes,k);
      if(far.has(k))hasFar=true;
      else if(strong.has(k))hasStrong=true;
      else hasNear=true;
      const d=stats.details[k]??={sheet:0,faculty:0,lab:0,url:0,distinctUrl:0};
      if(overlaps(a.sourceSheets,b.sourceSheets)){d.sheet++;co.add(k)}
      if(a.faculty&&a.faculty===b.faculty)d.faculty++;
      if(a.lab&&a.lab===b.lab)d.lab++;
      if(a.link&&b.link)d[a.link===b.link?"url":"distinctUrl"]++;
      if(k==="one"&&han.test(a.canon)&&han.test(b.canon)){
        const u=Array.from(a.canon),v=Array.from(b.canon),pos=u.findIndex((c,t)=>c!==v[t]);
        if(pos>=0)inc(stats.substitutions,[u[pos],v[pos]].sort().join("/"));
      }
    }
    const category=kinds.size===1&&kinds.has("disjoint")?"disjoint":
      hasFar?(hasNear||hasStrong?"mixed":"different"):hasNear?"uncertain":"variants";
    if(category==='uncertain'&&n===2)collect?.(rows,[...kinds][0],co.size>0);
    inc(stats.groupTypes,category);
    const part=stats.breakdown[category]??={profiles:0,oneSheet:0,disjoint:0,onlyTwo:0,matchLink:0};
    part.profiles+=n;
    if(co.size)part.oneSheet++;
    if(kinds.has('disjoint'))part.disjoint++;
    if(n===2)part.onlyTwo++;
    const links=items.map(r=>r.link).filter(Boolean);
    if(links.length>=2&&new Set(links).size===1)part.matchLink++;
    if(!hasFar)for(const k of kinds)inc(stats.nearTypes,k);
    if(hasFar)inc(stats,"containsFar");
    if(hasStrong)inc(stats,"containsVariant");
    if([...co].some(k=>far.has(k)))inc(stats,"farInOneSheet");
    if(kinds.has("disjoint"))inc(stats,"containsDisjoint");
  }
  return stats;
}
export function review(state,store,info,collect){
  const {duplicates}=inspect(sortCatalog({...state}),store);
  const {details,substitutions,...summary}=reviewGroups(duplicates,state,collect);
  info("name-comparison",{seq:state.seq,...summary});
  info("name-evidence",{seq:state.seq,details});
  // Frequency counts of isolated substitution characters, unlinked to persons.
  info("name-glyphs",{seq:state.seq,substitutions});
}
