import { cleanName, personKey } from "./professor-address.mjs";

// Compare explicit spellings. Never guess how a kanji name is pronounced.
const syllables = new Map();
for (const row of [
  "アイウエオ a i u e o", "カキクケコ ka ki ku ke ko", "ガギグゲゴ ga gi gu ge go",
  "サシスセソ sa shi su se so", "ザジズゼゾ za ji zu ze zo", "タチツテト ta chi tsu te to",
  "ダヂヅデド da ji zu de do", "ナニヌネノ na ni nu ne no", "ハヒフヘホ ha hi fu he ho",
  "バビブベボ ba bi bu be bo", "パピプペポ pa pi pu pe po", "マミムメモ ma mi mu me mo",
  "ヤユヨ ya yu yo", "ラリルレロ ra ri ru re ro", "ワヲン wa wo n"
]) {
  const [kana,...latin]=row.split(" ");
  [...kana].forEach((c,i)=>syllables.set(c,latin[i]));
}
function roman(kana) {
  let result="", double=false;
  for(const c of kana) {
    if(c==="ッ"){double=true;continue;}
    if(c==="ー") continue;
    if("ャュョ".includes(c)&&result.endsWith("i")){
      result=result.slice(0,-1)+(/(?:sh|ch|j)i$/.test(result)?"":"y")+"auo"["ャュョ".indexOf(c)];
      continue;
    }
    const s=syllables.get(c);
    if(!s)return "";
    result+=(double?s[0]:"")+s;
    double=false;
  }
  return result;
}
const latin=s=>s.normalize("NFD").replace(/[\p{M}.'’-]/gu,"").replace(/ou|oo/g,"o").replace(/uu/g,"u");
export function spellings(raw){
  const keys=new Set(), weak=new Set(), scripts=new Set();
  const name=cleanName(raw);
  const parts=[name.replace(/\([^()]*\)/gu,""),...Array.from(name.matchAll(/\(([^()]+)\)/gu),m=>m[1])];
  for(const part of parts.slice(0,4)){
    const tokens=part.trim().split(/[\s,・·]+/u).filter(Boolean);
    const key=personKey(tokens.join(""));
    if(!key)continue;
    const kind=/^[\p{Script=Han}々]+$/u.test(key)?"han":/^[ァ-ヺー]+$/u.test(key)?"kana":/^[\p{Script=Latin}\p{M}.'’-]+$/u.test(key)?"latin":"mixed";
    scripts.add(kind);
    const abbreviated=kind==="latin"&&tokens.some(t=>latin(t).length<2);
    const orders=[key];
    if(tokens.length===2)orders.push(personKey(tokens[1]+tokens[0]));
    for(const value of orders.filter(Boolean)){
      if(!abbreviated)keys.add(value);
      const sound=kind==="kana"?roman(value):kind==="latin"?value:"";
      if(sound&&!abbreviated&&latin(sound).length>=4)keys.add("r:"+latin(sound));
    }
    if(kind==="latin"&&tokens.length===2){
      const words=tokens.map(t=>latin(t.toLowerCase()));
      for(const [a,b] of [words,[words[1],words[0]]])if(a.length>=3&&b)weak.add(a+"."+b[0]);
    }
  }
  return {keys,weak,scripts};
}
const overlaps=(a,b)=>[...a].some(k=>b.has(k));
export function compareNames(a,b){
  if(!a.scripts.size||!b.scripts.size)return "unknown";
  // A shared reading must not hide two different written names.
  for(const script of ["han","latin","kana"]){
    if(!a.scripts.has(script)||!b.scripts.has(script))continue;
    const re=script==="han"?/\p{Script=Han}/u:script==="kana"?/[ァ-ヺ]/u:/^\p{Script=Latin}/u;
    if([...a.keys].some(k=>re.test(k)&&b.keys.has(k)))return "full";
    if(script==="latin"&&[...a.keys].some(k=>k.startsWith("r:")&&b.keys.has(k)))return "full";
    if(script==="latin"&&(!a.keys.size||!b.keys.size)&&overlaps(a.weak,b.weak))return "initial";
    return "different";
  }
  if(!a.keys.size||!b.keys.size)return "unknown";
  if(overlaps(a.keys,b.keys))return "full";
  if(overlaps(a.scripts,b.scripts)||(!a.scripts.has("han")&&!b.scripts.has("han")))return "different";
  return "cross";
}
