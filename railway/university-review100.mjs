// Explicit one-time export of one hundred academic search inputs to the authorised reviewer.
// No DB writes, external fetching, student fields, private IDs or plaintext rows in logs.
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {randomBytes,createCipheriv,publicEncrypt} from "node:crypto";
import {deflateRawSync} from "node:zlib";
import {prepare} from "./university-pending8.mjs";
import {publicURL} from "./university-http.mjs";
import {digest} from "./professor-ai.mjs";
const recipient="MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEA04KDnCUNgzOkqc53WBEkZ5h8jUuN+FcDqXhzCh8jkIeGa9O5i7Ur8kB7zCji4yC9xcwkmkA+OUZlE8Zj/877NM1SMwxnl3OmS1H4OTM8tZ8OIW+S/3g5GUa+Y9UpHMSdnTdIzanW7WJ/46hybFc2Lz4q+kPpUU6ml5yBoFhKH2TdEP3xjt0pAokA5EnG/Jp0d9Ez9t28YFkeGLpgXZyT4WaXemfW0lMwJ+c9Q37omJ4XZwqIiwCwHGR7ISl8sAx79ltZK5Rj4wfjrI4r22LfYEVZ79OsrOpfk9/0IeWkwu0exXkBv2cp+iFuVonLPom+FrlFiy+1KbMSImUGRyC338V6lUyeIArPnDbR+vZTQ9KmgeEY7hUntXGCkV8orci78l7xAgfGGBUnTffvTsohufHyNHvt1vOiR0pBdlm/fbirdc9M8Iq/NzfIv8btlwzHBiqT9f1MosX1xBVhyFE44ks/U9WbwIPQJbsg2Y0xNaxu66/FXVgnWjsxoXhosgIPAgMBAAE=";
export function select100(index,prior,old){
  const {report:f,rows}=prior;
  if(!f.final||!f.queueDrained||f.started!==1798664980843||f.at!==1798667562091||
     rows.length!==f.detailRows||rows.length!==f.sample||new Set(rows.map(r=>r.id)).size!==rows.length||
     !old.report.final||old.report.started!==1798696135053||old.report.at!==1798696633533||
     old.rows.length!==100||new Set(old.rows.map(r=>r.id)).size!==100)throw Error("baseline");
  const seen=new Set(old.rows.map(r=>r.id)),mail=new Set(old.rows.map(r=>r.mail));
  const names=new Set(old.rows.map(r=>index.get(r.id)?.identity));
  const groups={B:[],name:[],school:[],difficult:[],linked:[]};
  for(const r of rows){
    const p=index.get(r.id);
    if(!p||seen.has(p.id)||names.has(p.identity)||mail.has(p.mail)||!p.domain||p.inferred||
       !p.campusMail||!p.name||!p.faculty||p.name!==r.name||p.rawSchool!==r.school||
       p.mail!==r.mail||p.faculty!==r.faculty||!Number.isSafeInteger(r.number)||r.number<1||
       !/^[\w.+-]+@[\w.-]+\.(?:ac\.jp|jp)$/i.test(p.mail)||
       [r.name,r.school,r.faculty].some(s=>!s||s.length>150||/[@<>\n\r]/.test(s))||
       r.flags.includes("conflict")||["S","A"].includes(r.grade))continue;
    let g;
    if(!p.unique||!p.mailUnique){if(r.grade!=="B")continue;g="difficult"}
    else if(r.grade==="B")g="B";
    else if(r.scope==="matched"&&!r.points[2])g="name";
    else if(r.scope==="indexOnly")g="school";
    else if(r.scope==="linked")g="linked";
    if(!g)continue;
    groups[g].push({p,r,g,rank:digest("review100v1:"+p.id)});
  }
  const out=[];
  function add(g,count){
    const schools=new Map();
    for(const v of groups[g].sort((a,b)=>Number(b.p.mailUnique)-Number(a.p.mailUnique)||a.rank.localeCompare(b.rank))){
      const d=v.p.domain;if(!schools.has(d))schools.set(d,[]);schools.get(d).push(v);
    }
    while(count&&schools.size){
      for(const [d,a] of schools){
        const {p,r}=a.shift();if(!a.length)schools.delete(d);
        if(seen.has(p.id)||names.has(p.identity)||mail.has(p.mail))continue;
        const urls=[...new Set([r.bestURL,p.home,p.lab].map(u=>publicURL(u,p.domain)).filter(u=>u&&u.length<=360&&!/[?#@]/.test(u)))].slice(0,2);
        out.push({n:r.number,g,name:p.name,school:p.rawSchool,faculty:p.faculty,mail:p.mail,urls});
        mail.add(p.mail);names.add(p.identity);seen.add(p.id);
        if(!--count)break;
      }
    }
  }
  for(const g of ["B","name","school","difficult"])add(g,25);
  for(const g of ["linked","name","school"])add(g,100-out.length);
  if(out.length!==100||new Set(out.map(p=>p.n)).size!==100)throw Error("quota");
  return out;
}
export function seal(rows){
  const secret=randomBytes(32),iv=randomBytes(12);
  const cipher=createCipheriv("aes-256-gcm",secret,iv);
  const data=Buffer.concat([cipher.update(deflateRawSync(JSON.stringify(rows))),cipher.final()]);
  const wrapped=publicEncrypt({key:Buffer.from(recipient,"base64"),type:"spki",format:"der",oaepHash:"sha256"},secret);
  secret.fill(0);
  return Buffer.concat([wrapped,iv,cipher.getAuthTag(),data]).toString("base64").match(/.{1,950}/g);
}
export async function sample100({state,store,env,closed,info}){
  const active=()=>!closed()&&Date.now()>=Date.parse("2026-12-31T07:08:00Z")&&Date.now()<Date.parse("2026-12-31T07:26:00Z")&&
    env.RAILWAY_PROJECT_ID==="f8bde49b-2021-4838-9812-bbca7f46d1cf"&&env.RAILWAY_ENVIRONMENT_ID==="b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe"&&
    env.RAILWAY_SERVICE_ID==="6698fe26-d4b6-4535-b3a1-ae908005cf70"&&!!env.RAILWAY_VOLUME_MOUNT_PATH;
  if(!active())return;
  const root=join(env.RAILWAY_VOLUME_MOUNT_PATH,"s-profile");
  const old=JSON.parse(await readFile(join(root,".person100-20261231-v1.json"),"utf8"));
  const prior=JSON.parse(await readFile(join(root,".faculty-pending8-20261231.json"),"utf8"));
  const rows=select100(prepare(state,store,[]).index,prior,old);
  const parts=seal(rows);
  if(!active()||rows.length!==100)return;
  try{await writeFile(join(root,".review100-20261231-v1.once"),String(Date.now()),{flag:"wx",mode:0o600})}
  catch(e){if(e.code==="EEXIST")return;throw e}
  parts.forEach((part,i)=>info("review100-sealed",{i,n:parts.length,part}));
  info("review100-ready",{at:Date.now(),sample:100,written:0});
}
