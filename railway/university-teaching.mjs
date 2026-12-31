// Parallel discovery channel. No result here can set a professor's grade.
import {brotliCompressSync,brotliDecompressSync} from "node:zlib";
import {Worker} from "node:worker_threads";
import {createRequire} from "node:module";
import {schoolKey} from "./professor-names.mjs";
import {schoolDomain} from "./university-route.mjs";
import {nkey,webDomain} from "./university-cohort.mjs";
import {terms} from "./university-individual-search.mjs";
import {publicURL} from "./university-http.mjs";
import {directories} from "./university-public-index.mjs";
const {parse}=createRequire(import.meta.url)("next/dist/compiled/node-html-parser");
const distinct=a=>[...new Set(a.filter(Boolean))];
const historical=/退任|退職|退官|旧所属|前任|歴代|名誉|卒業|修了|学歴|経歴|訃報|元教授|過去|退学|alumni|former|emeritus|retired|archive|20(?:0\d|1\d|2[0-5])年度/i;
const titleRole=/^(?:特任|専任|特命|客員)?(?:准教授|教授|助教|講師|助教授)(?:$|[\p{L}]{0,10}(?:博士|修士)|[a-zA-Z(・、/（])/iu;
const heading=/教員一覧|教員紹介|教員情報|担当教員|指導教員|教員組織|研究指導|faculty members/i;
const directoryRoots={
  "kait.jp":["https://www.kait.jp/education/postgraduate/"],
  "shonan-it.ac.jp":["https://www.shonan-it.ac.jp/teachers/","https://www.shonan-it.ac.jp/teachers/graduate-machine/","https://www.shonan-it.ac.jp/teachers/graduate-electricity/"],
  "hosei.ac.jp":["https://www.hosei.ac.jp/gs/shakai/"],
  "bunkyo.ac.jp":["https://www.bunkyo.ac.jp/faculty/gs-info/"],
  "u-ryukyu.ac.jp":["https://rais.skr.u-ryukyu.ac.jp/wordpress/wp-content/uploads/jikanwari/R8-1/02daigakuin/04rikogaku/rikogaku_chinojoho_1.pdf"],
  "ynu.ac.jp":["https://www.iblaw.ynu.ac.jp/admission/requirements/req/2026/2026_req_m_02.pdf"]
};
export function unit(s){
  const dep=nkey(s).replace(/^大学院/,"").match(/^[\p{L}・ー]{1,45}?(?:研究科|学府|研究院|専攻|教育部|学位プログラム)/u)?.[0];
  return dep||"";
}
export function pdfPages(buffer){
  return new Promise(resolve=>{
    const w=new Worker(new URL("./pdf/text.mjs",import.meta.url),{workerData:buffer,
      resourceLimits:{maxOldGenerationSizeMb:128,stackSizeMb:4},stdout:true,stderr:true});
    w.stdout.resume();w.stderr.resume();
    const done=v=>{clearTimeout(timeout);resolve(v);void w.terminate()};
    const timeout=setTimeout(()=>done([]),12500);
    w.once("message",done);w.once("error",()=>done([]));w.once("exit",()=>{clearTimeout(timeout);resolve([])});
  });
}
// Parse embedded data, never execute remote JS. Keep each person's record separate.
export function embedded(root){
  const out=[];let budget=3500;
  function walk(obj,depth){
    if(!obj||typeof obj!=="object"||depth>12||--budget<0)return;
    if(typeof obj.name==="string"&&obj.name.length<90){
      const org=obj.affiliation?.name||obj.worksFor?.name||obj.department?.name||obj.department||obj.faculty;
      const title=obj.jobTitle||obj.position;
      if(typeof org==="string"&&typeof title==="string"&&org.length<120&&title.length<40)
        out.push([obj.name,org,title].map(nkey));
    }
    for(const child of Object.values(obj)){if(budget<0)break;walk(child,depth+1)}
  }
  for(const node of root.querySelectorAll('script[type="application/ld+json"],script[type="application/json"],script#__NEXT_DATA__').slice(0,16)){
    try{if(node.rawText.length<700000)walk(JSON.parse(node.rawText),0)}catch{/* incomplete data */}
  }
  return out;
}
export function parseCampus(page,d){
  const root=parse(page.html),people=embedded(root);
  const title=nkey(root.querySelector("title")?.text);
  const next=[],groups=[],sections=[];
  for(const e of root.querySelectorAll("script,style,noscript,iframe,template,[hidden],svg"))e.remove();
  for(const e of root.querySelectorAll("h2,h3,h4").slice(0,150)){
    const group=nkey(e.text);
    const context=nkey(e.parentNode?.text);
    if(group.includes("大学院")&&group.includes("研究科")&&context.length<350&&context.startsWith(group))
      groups.push({group,context});
  }
  for(const a of root.querySelectorAll("a[href]").slice(0,3500)){
    const label=nkey(a.text),href=a.getAttribute("href");
    if(label.length>90||historical.test(label)||!href||href.startsWith("#"))continue;
    const url=publicURL(href,d,page.url,true);
    if(!url||url===page.url)continue;
    if(/研究科|大学院|教員検索|研究者情報/.test(label)&&sections.length<150)sections.push({url,label});
    if(heading.test(label)||/大学院.*専攻|研究者一覧|教員名簿|時間割/.test(label))next.push({url,label});
  }
  for(const e of root.querySelectorAll("nav,footer,header"))e.remove();
  const lines=(root.querySelector("main")||root).structuredText.split(/\n/).map(nkey).filter(Boolean).slice(0,10000);
  return {title,groups,people,lines,next,sections,url:page.url,at:page.checkedAt};
}
export function inspect(doc,name,dep){
  const k=nkey(name);
  if(!k||!dep||historical.test(doc.title||"")||/\/(old|news|events?|archives?|alumni|20(?:0\d|1\d|2[0-5]))[./_-]/i.test(doc.url))return;
  if(doc.pages){
    for(const [i,page] of doc.pages.entries()){
      const text=nkey(page),head=text.slice(0,280);
      if(!head.includes(dep)||!heading.test(head)||!head.includes("2026年度"))continue;
      const line=page.split("\n").find(x=>nkey(x).includes(k));
      if(line&&!historical.test(line)&&/^\p{L}+$/u.test(k)&&new RegExp("[0-9]"+k+"[0-9]").test(nkey(line))&&/科目|時間割/.test(head))
        return {kind:"timetable",page:i+1,quote:head.slice(0,110)+" "+nkey(line).slice(0,130)};
    }
    return;
  }
  for(const [person,org,role] of doc.people){
    if(person===k&&org.includes(dep)&&titleRole.test(role)&&!historical.test(org+role))
      return {kind:"embedded",quote:[person,org,role].join(" ")};
  }
  const program=doc.title.match(/^([\p{L}ー]{2,30}専攻)教員一覧/u)?.[1];
  const roster=heading.test(doc.title)&&(doc.title.includes(dep)||
    (program&&doc.groups.some(g=>g.group.includes(dep)&&g.context.includes(program))));
  let weak;
  for(const [i,line] of doc.lines.entries()){
    if(!line.startsWith(k)||line.length>115)continue;
    const tail=line.slice(k.length),after=doc.lines[i+1]||"";
    const role=titleRole.test(tail)||(!tail&&titleRole.test(after));
    const subject=/^\([a-z .'-]+\)$/i.test(tail)&&after==="担当科目";
    if(!role&&!subject&&tail)continue;
    if(historical.test(line+after+doc.lines.slice(Math.max(0,i-1),i).join("")))continue;
    const quote=[doc.title.slice(0,110),line,after.slice(0,90)].join(" ");
    if(roster&&(role||subject))return {kind:"roster",quote};
    if(role&&heading.test(doc.title)&&after.startsWith(dep))return {kind:"staff-card",quote};
    const block=doc.lines.slice(i,i+14).join(" ").split(/学歴|経歴|論文|研究業績|受賞|略歴/)[0].slice(0,470);
    if(doc.title.includes(k)&&!historical.test(block)&&block.includes(dep)){
      if(block.split(/所属|専任|併任|現職/).slice(1).some(x=>x.includes(dep)&&/教授|助教|講師/.test(x)))
        return {kind:"profile",quote:block};
      weak={kind:"review",quote:block};
    }
  }
  return weak;
}
// Short-lived transport cache for public university directories. Build without
// a cohort or any expected names. Do not store markup, emails or profile IDs.
export async function collectDirectories(client,urls){
  const items=[];
  for(const url of distinct(urls)){
    const domain=webDomain(url);
    if(!domain||!directoryRoots[domain]?.includes(url)||/\.pdf$/i.test(url))throw Error("source");
    const page=await client.document(url,domain,{});
    if(!page?.html||page.url!==url)throw Error("source");
    const {title,lines,at}=parseCampus(page,domain);
    if(!heading.test(title)||lines.some(x=>/[@＠]|\[at\]|\(at\)/i.test(x)))throw Error("source");
    items.push({url,title,lines,at});
  }
  return brotliCompressSync(Buffer.from(JSON.stringify(items))).toString("base64");
}
export function cachedDirectories(value,now=Date.now()){
  const map=new Map();
  if(!value||value.length>64000)return map;
  try{
    const items=JSON.parse(brotliDecompressSync(Buffer.from(value,"base64"),{maxOutputLength:240000}));
    if(!Array.isArray(items)||items.length>24)return map;
    for(const {url,title,lines,at} of items){
      const domain=webDomain(url);
      if(!domain||!directoryRoots[domain]?.includes(url)||publicURL(url,domain)!==url||
        !Number.isSafeInteger(at)||at>now||now-at>86400000||
        typeof title!=="string"||!heading.test(title)||!Array.isArray(lines)||
        lines.some(x=>typeof x!=="string"||x.length>2000||/[@＠]/.test(x)))continue;
      map.set(url,{title,lines,url,at,people:[],groups:[],cached:true});
    }
  }catch{return new Map()}
  return map;
}
export function explorer(client,stop,search,judge,snapshots=new Map(),personal){
  const cache=new Map();
  function get(url,d){
    if(snapshots.has(url))return snapshots.get(url);
    if(!cache.has(url)){
      if(cache.size>=125)cache.delete(cache.keys().next().value);
      cache.set(url,(async()=>{
        const trace={};
        const p=await client.document(url,d,trace);
        if(!p||!publicURL(p.url,d,undefined,true))return {issue:trace.issue||"unreadable"};
        if(p.buffer)return {url:p.url,at:p.checkedAt,pages:await pdfPages(p.buffer)};
        return parseCampus(p,d);
      })().catch(()=>undefined));
    }
    return cache.get(url);
  }
  return async(row,p,trial=false)=>{
    const q=terms(row),dep=unit(row.faculty);
    const d=q&&schoolDomain(schoolKey(q.school))||p?.domain;
    const out={version:2,pages:0,official:[],pdf:0,dynamic:0};
    if(!q?.school||!d||!dep)return {...out,skip:"missingTarget"};
    const known=schoolDomain(schoolKey(q.school))===d;
    const initial=directoryRoots[d]||directories.filter(u=>webDomain(u)===d).slice(0,2);
    if(!initial.length&&known)initial.push("https://www."+d+"/");
    const seeds=distinct([...initial,...(p?.urls||[]).slice(0,2)]);
    const queue=seeds.slice().sort((a,b)=>Number(snapshots.has(b))-Number(snapshots.has(a))),seen=new Set();
    async function visit(max){
      while(queue.length&&seen.size<max&&!stop()){
        const url=publicURL(queue.shift(),d,undefined,true);
        if(!url||seen.has(url))continue;
        seen.add(url);
        const doc=await get(url,d);
        if(!doc||doc.issue){out.issue??=doc?.issue||"parse";continue}
        out.pages++;
        if(doc.pages?.length)out.pdf++;
        if(doc.people?.length)out.dynamic++;
        if(!doc.pages&&doc.lines.some(x=>x.includes(nkey(q.name)))&&(!p?.domain||p.domain===d))out.official.push(doc.url);
        if(!directoryRoots[d]&&seen.size<4){
          const direct=doc.sections?.filter(a=>a.label.includes(dep))||[];
          const other=doc.sections?.filter(a=>/^大学院(一覧|紹介|案内)?$/.test(a.label))||[];
          queue.unshift(...distinct([...direct,...other].map(a=>a.url)).filter(u=>!seen.has(u)).slice(0,2));
        }
        if(initial.includes(url)||(!directoryRoots[d]&&seen.size<5)){
          for(const a of doc.next||[]){
            if(d==="kait.jp"&&!/\/pg_[a-z_]+\/academic\//.test(a.url))continue;
            if(d==="shonan-it.ac.jp"&&!a.label.includes(dep))continue;
            if(queue.length<28)queue.push(a.url.replace(/\/index\.html$/,"/"));
          }
        }
        const proof=inspect(doc,q.name,dep);
        if(!proof||(!known&&!doc.title?.includes(nkey(q.school))))continue;
        const item={cached:!!doc.cached,kind:proof.kind,url:doc.url,at:doc.at,page:proof.page};
        if(proof.kind==="review")out.candidate=item;
        else out.teaching=item;
        if(judge&&(trial||proof.kind==="review")){
          const decision=await judge(q,dep,proof.quote);
          if(decision)out.ai=decision;
          if(decision==="contradicted"){delete out.teaching;out.candidate=item;continue}
        }
        if(out.teaching)return;
      }
    }
    await visit(directoryRoots[d]?9:5);
    if(!out.teaching&&search&&!stop()){
      const result=await search(q,dep,d,trial);
      if(result){
        out.web=result.status;out.jglobal=result.jglobal;out.webLinks=result.urls.length;
        queue.unshift(...result.urls);await visit(seen.size+4);
        // A shared roster is preferable. Only search a name on the university's
        // domain if the department pass yielded no usable page for this person.
        if(!trial&&personal&&!stop()&&result.status==="ok"&&!out.teaching&&
           !out.official.length&&!out.candidate&&p?.domain===d&&p.name===row.name&&
           p.rawSchool===row.school&&p.faculty===row.faculty&&p.mail===row.mail&&p.mailUnique){
          const more=await personal(q,dep,d);
          if(more){
            out.personalWeb=more.status;
            out.jglobal=distinct([...(out.jglobal||[]),...(more.jglobal||[])]);
            out.webLinks=distinct([...result.urls,...more.urls]).length;
            queue.unshift(...more.urls);await visit(seen.size+4);
          }
        }
      }
    }
    out.official=distinct(out.official).slice(0,4);
    return out;
  };
}
