import {brotliDecompressSync} from "node:zlib";
import {digest} from "./professor-ai.mjs";
import {schoolKey} from "./professor-names.mjs";
import {wave,cohort,nkey,webDomain} from "./university-cohort.mjs";
import {publicURL} from "./university-http.mjs";
import {saveGroup} from "./university-save.mjs";
import {summarizeRuns} from "./university-worker.mjs";

const supported={
 "hit-u.ac.jp":["一橋大学"],"iwate-u.ac.jp":["岩手大学"],
 "u-tokyo.ac.jp":["東京大学"],
 "yokohama-cu.ac.jp":["横浜市立大学"],
 "chuo-u.ac.jp":["中央大学"],
 "niigata-u.ac.jp":["新潟大学","新泻大学"],
 "kagoshima-u.ac.jp":["鹿児島大学","鹿儿岛大学"],
 "okayama-u.ac.jp":["岡山大学"]
};
const role=/^(?:特任|特命|客員|専任|特定|客員特任|特別|招聘)?(?:教授|准教授|助教|講師)$/;
export function unpackDirectory(env,now=Date.now()){
 const n=Number(env.UNIVERSITY_IMPORT_N);
 if(!Number.isInteger(n)||n<1||n>35)throw Error("size");
 const p=Array.from({length:n},(_,i)=>env["UNIVERSITY_IMPORT_"+i]||"").join("");
 if(!/^[A-Za-z0-9+/=]{1,750000}$/.test(p)||digest(p)!==env.UNIVERSITY_IMPORT_TAG)throw Error("digest");
 const rows=JSON.parse(brotliDecompressSync(Buffer.from(p,"base64"),{maxOutputLength:6000000}).toString());
 if(!Array.isArray(rows)||rows.length>18000)throw Error("size");
 const idx=new Map();
 for(const [checkedAt,url,raw,title,field,major,faculty,reference,labName,lab,keywords] of rows){
  const name=nkey(raw),d=webDomain(url);
  if(!Object.hasOwn(supported,d)||publicURL(url,d)!==url||!Number.isSafeInteger(checkedAt)||
     checkedAt>now||now-checkedAt>3*86400000||name.length>48||name.length<2||/[<>@\x00-\x1f]/.test(name))throw Error("row");
  const values={};
  if(role.test(title))values.title=title;
  if(field&&field.length<=104)values.field=field;
  if(keywords&&keywords.length<=130)values.keywords=keywords;
  if(/^[\p{L}・ー]{2,35}専攻$/u.test(major))values.major=major;
  if(/^[\p{L}・ー]{2,42}研究科$/u.test(faculty))values.faculty=faculty;
  if(reference&&publicURL(reference,d)===reference&&reference!==lab)values.reference=reference;
  if(labName&&/^[\p{L}・ー ]{1,42}研究室$/u.test(labName))values.labName=labName;
  if(lab&&publicURL(lab,d)===lab)values.lab=lab;
  if(!Object.keys(values).length)continue;
  const r={name,url,checkedAt,method:reference===url?"profile":"directory",values,domain:d};
  for(const school of new Set(supported[d].map(schoolKey))){
    const key=school+"|"+name;
    if(!idx.has(key))idx.set(key,[]);
    idx.get(key).push(r);
  }
 }
 return {idx,count:rows.length};
}
export function lookup(item,idx){
 const hits=idx.get(item.key);
 if(!hits||hits.length===0||(!item.unique&&item.name.length<3))return;
 const refs=new Set(hits.map(z=>z.values.reference).filter(Boolean));
 if(refs.size>1||new Set(hits.map(z=>z.values.title).filter(Boolean)).size>1)return;
 if(item.domain&&item.domain!==hits[0].domain)return;
 const ref=[...refs][0],exact=ref&&item.urls.includes(ref);
 if((!item.unique||hits[0].name.length<3)&&!exact)return;
 if(!item.domain&&hits[0].name.length<4&&!exact)return;
 const e=hits.find(v=>v.method==="profile")||hits.find(v=>v.values.reference)||hits[0];
 const values={...e.values},proof={};
 for(const t of hits){
   for(const [k,v]of Object.entries(t.values)){
     if(!values[k]&&t.checkedAt===e.checkedAt){values[k]=v;proof[k]=t.url}
   }
 }
 return {item:{...item,domain:e.domain},evidence:{...e,values,proof}};
}
export async function supplement(db,state,env,info){
 const tag=env.UNIVERSITY_IMPORT_TAG;
 if(!/^[a-f0-9]{64}$/.test(tag||""))return;
 const prefix=wave+":supplement:"+tag,done=prefix+":done";
 if(await db.prepare("SELECT id FROM professor_runs WHERE id=?").bind(done).first())return;
 const saved=await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(wave).first();
 const receipt=await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(wave+":complete").first();
 if(!receipt||!saved)throw Error("scope");
 const ids=new Map(JSON.parse(saved.data)),base=JSON.parse(receipt.data);
 if(ids.size!==22629||base.processed!==22629||base.confirmed!==3830)throw Error("scope");
 const {idx,count}=unpackDirectory(env);
 const {index}=cohort(state);
 const pending=[];
 const previous=async()=> (await db.prepare("SELECT data FROM professor_runs WHERE id LIKE ?").bind(prefix+":group:%").all()).results.map(r=>JSON.parse(r.data));
 const complete=new Set((await previous()).flatMap(g=>g.outcome.map(x=>x[0])));
 for(const [id,item] of index){
   if(complete.has(id)||ids.get(id)!==item.identity)continue;
   const result=lookup(item,idx);
   if(result)pending.push(result);
 }
 info("supplement-scope",{rows:count,matches:pending.length,resume:complete.size});
 for(let i=0;i<pending.length;i+=120){
   const group=pending.slice(i,i+120);
   await saveGroup(db,ids,group,"supplement:"+tag+":group:"+digest(group.map(x=>x.item.id)),info);
 }
 const jobs=await previous(),sum=summarizeRuns(jobs);
 const all=new Set(jobs.flatMap(g=>g.outcome.filter(t=>t[1]==="verified").map(t=>t[0])));
 const verified=(await db.prepare("SELECT id,data FROM professor_people").all()).results.filter(r=>all.has(r.id)&&JSON.parse(r.data).academicReview?.checkedAt).length;
 if(verified!==sum.verified||sum.verified+base.confirmed>ids.size)throw Error("readback");
 const first=(await db.prepare("SELECT data FROM professor_runs WHERE id LIKE ?").bind(wave+":first:%").all()).results;
 const reasons={};
 for (const row of first)for(const [id,why] of JSON.parse(row.data).outcome)
   if(why!=="verified"&&!all.has(id))reasons[why]=(reasons[why]||0)+1;
 const final={...sum,confirmed:verified,totalVerified:verified+base.confirmed,pending:ids.size-verified-base.confirmed,remain:reasons};
 await db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,0,?)").bind(done,JSON.stringify(final)).run();
 info("supplement-complete",final);
}