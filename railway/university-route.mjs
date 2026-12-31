import {brotliDecompressSync} from "node:zlib";
import {guides} from "./university-worker.mjs";
import {nkey,webDomain,campus} from "./university-cohort.mjs";
import {schoolKey} from "./professor-names.mjs";
import {publicURL} from "./university-http.mjs";

const departments=[
 "https://www.eng.kyushu-u.ac.jp/research-education/academic-members/",
 "https://www.let.osaka-u.ac.jp/ja/academics/undergraduate/researcher_list",
 "https://www.sci.osaka-u.ac.jp/ja/outline/researcher-list/",
 "https://www.es.osaka-u.ac.jp/ja/department/laboratory/",
 "https://www.r-info.tohoku.ac.jp/ja/",
 "https://www.sris.tohoku.ac.jp/researchers/",
 "https://www.imr.tohoku.ac.jp/ja/organization/researchers/",
 "https://www.cc.tohoku.ac.jp/member/researchers/",
 "https://www.tmu.ac.jp/stafflist.html",
 "https://www.nitech.ac.jp/faculty/",
 "https://w-rdb.waseda.jp/search?l=ja&m=name",
 "https://www.u-tokyo.ac.jp/focus/ja/people/index.php?pageID=1&scrollTop=0",
 "https://kyouindb.iimc.kyoto-u.ac.jp/",
 "https://kdb.iimc.kyoto-u.ac.jp/search/group-search.html?lang=ja",
 "https://kuid-rm-web.ofc.kobe-u.ac.jp/search/group-search.html?lang=ja&st=researcher",
 "https://search.rdb.osaka-u.ac.jp/",
 "https://researchers.general.hokudai.ac.jp/search/group-search.html?lang=ja",
 "https://rdb.gunma-u.ac.jp/search/index.html?lang=ja",
 "https://researchers.kumamoto-u.ac.jp/",
 "https://researchers.ir.nagasaki-u.ac.jp/",
 "https://nrd.nagoya-cu.ac.jp/search/index.html?lang=ja",
 ...["hyoka.ofc.kyushu-u.ac.jp","w-rdb.waseda.jp","er-web.ynu.ac.jp","kyoiku-kenkyudb.omu.ac.jp",
 "www.k-ris.keio.ac.jp","researchers2.ao.ocha.ac.jp","researchers.office.ehime-u.ac.jp",
 "univdb.rikkyo.ac.jp","kugakujo.kansai-u.ac.jp","eradb-ref.yamanashi.ac.jp","profs.provost.nagoya-u.ac.jp",
 "researchers.adm.tottori-u.ac.jp","researchers.adm.niigata-u.ac.jp","soran.cc.okayama-u.ac.jp",
 "hri.ad.hit-u.ac.jp","univdb.iwate-u.ac.jp","researcher.yokohama-cu.ac.jp","c-research.chuo-u.ac.jp"]
 .map(host=>"https://"+host+"/search?m=affiliation&l=ja&s=1&pp=100")
];
const official=new Map(Object.entries({
 "神奈川工科大学":"kait.jp","湘南工科大学":"shonan-it","琉球大学":"u-ryukyu","文教大学":"bunkyo","法政大学":"hosei",
 "東京大学":"u-tokyo","東北大学":"tohoku","名古屋大学":"nagoya-u","九州大学":"kyushu-u","北海道大学":"hokudai",
 "京都大学":"kyoto-u","大阪大学":"osaka-u","東京都立大学":"tmu","熊本大学":"kumamoto-u","神戸大学":"kobe-u",
 "神户大学":"kobe-u","横浜国立大学":"ynu","横浜市立大学":"yokohama-cu","広島大学":"hiroshima-u","筑波大学":"tsukuba",
 "東京工業大学":"titech","東京科学大学":"isct","大阪公立大学":"omu","一橋大学":"hit-u","お茶の水女子大学":"ocha",
 "早稲田大学":"waseda.jp","慶應義塾大学":"keio","明治大学":"meiji","岡山大学":"okayama-u","千葉大学":"chiba-u",
 "埼玉大学":"saitama-u","新潟大学":"niigata-u","山口大学":"yamaguchi-u","金沢大学":"kanazawa-u","岩手大学":"iwate-u",
 "電気通信大学":"uec","群馬大学":"gunma-u","東京理科大学":"tus","関西大学":"kansai-u","立教大学":"rikkyo",
 "名古屋工業大学":"nitech","長崎大学":"nagasaki-u","中央大学":"chuo-u","上智大学":"sophia","東京農工大学":"tuat",
 "山形大学":"yamagata-u","東京海洋大学":"kaiyodai","九州工業大学":"kyutech","横滨国立大学":"ynu","山梨大学":"yamanashi"
}).map(([s,d])=>[schoolKey(s),d.includes(".")?d:d+".ac.jp"]));
export function schoolDomain(key){return official.get(key)||""}
export function entryPages(packed){
 if(!packed||packed.length>20000||!/^[a-zA-Z0-9+/=.]+$/.test(packed))throw Error("seeds");
 const extra=packed.split(".").flatMap(raw=>brotliDecompressSync(Buffer.from(raw,"base64"),{maxOutputLength:50000}).toString().trim().split(/\r?\n/));
 if(extra.length<800||extra.length>1100)throw Error("seeds");
 return [...new Set([...extra,...guides,...departments])];
}
export function newPlan(items,entries){
 // Derive missing school bindings only from consistent local institutional addresses.
 const schoolDomains=new Map();
 for(const it of items){
  const domain=campus(it.mail);
  if(!it.school||!domain)continue;
  if(!schoolDomains.has(it.school))schoolDomains.set(it.school,new Map());
  const counts=schoolDomains.get(it.school);
  counts.set(domain,(counts.get(domain)||0)+1);
 }
 const sites=new Map(),people=new Map();
 for(const it of items){
  const n=nkey(it.name),verified=official.get(it.school),votes=schoolDomains.get(it.school);
  const inferred=verified||(votes?.size===1&&[...votes.values()][0]>=4?[...votes.keys()][0]:"");
  const domain=it.domain||inferred;
  if(!domain||n.length<2||!it.school||!campus(domain))continue;
  if(verified&&it.domain&&verified!==it.domain&&
     !(verified==="waseda.jp"&&it.domain==="waseda.ac.jp")&&!(verified==="keio.ac.jp"&&it.domain==="keio.jp"))continue;
  if(!sites.has(domain))sites.set(domain,{domain,names:new Map(),refs:new Map(),todo:new Map(),levels:[[],[],[],[]],count:0});
  const c=sites.get(domain);
  let urls=[...new Set(it.urls.filter(h=>publicURL(h,domain)))];
  const item={...it,domain,urls,inferred:!it.domain};
  people.set(it.id,item);c.count++;
  if(!c.names.has(n))c.names.set(n,[]);
  c.names.get(n).push(item);
  for(const h of urls){
   if(!c.refs.has(h))c.refs.set(h,new Set());
   c.refs.get(h).add(it.id);
  }
 }
 const known=new Set();
 function enqueue(c,h,level,depth,linked=[]){
  const url=publicURL(h,c.domain);
  if(!url||url.includes(";")||/\/(?:logout|contact|inquiry|apply|recruit|alumni|former|past|archives|news|event|job|old)(?:[./_-]|$)/i.test(url))return;
  const old=c.todo.get(url);
  if(old){
   if(level<old.level){old.level=level;c.levels[level].push(url)}
   for(const n of linked)if(!old.linked.includes(n))old.linked.push(n);
   return;
  }
  if(known.has(url)||depth>7||c.todo.size>=Math.min(9000,120+c.count*14))return;
  if(level===3&&c.levels[3].length>Math.min(3500,60+c.count*5))return;
  known.add(url);
  const task={url,level,depth,linked:[...linked]};
  c.todo.set(url,task);c.levels[level].push(url);
 }
 for(const c of sites.values()){
  for(const [url,ids] of c.refs){
    const ns=[...new Set([...ids].map(id=>nkey(people.get(id).name)))];
    enqueue(c,url,ids.size>1?1:2,0,ns);
  }
  enqueue(c,"https://www."+c.domain+"/",1,0);
 }
 for(const h of entries){
  const c=sites.get(webDomain(h));if(c)enqueue(c,h,1,0);
 }
 return {sites,people,known,enqueue};
}
