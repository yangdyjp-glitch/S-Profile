// Explicit one-time export of twenty academic search inputs to the authorised reviewer.
// No DB writes, external fetching, student fields, private IDs or plaintext rows in logs.
import {readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {randomBytes,createCipheriv,publicEncrypt} from "node:crypto";
import {deflateRawSync} from "node:zlib";
import {prepare} from "./university-pending8.mjs";
import {publicURL} from "./university-http.mjs";
const recipient="MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEAtiY3/uqM0bCK3+ryfkmIQ1Y8z1tkC80ntEekNlCleTBSMt/pZdfIdA94I3lqUiHD/7zLvIXp6pY01KhKqcGAeKgF7qPYcY5gw3W2FTaOxbQmgIjsK3TzWZJ7XNimQNPYsP7e5I9aRsRQ6wEUA7wxx9HT89PuMRglADJ0QiEMiqWLfq3jBT6lBn4HEwrENDr64It2Cq7hyvhBT7X/6o4J/uWjftKr7Aonw2PWRmVTyvsebQNOSOcVMIdZmJQJnp7FjWW/FIK9tXEcgNs/h73r10h4soHKsfaF7CuJnXI1xjVEI6uiUe6lOGjAR8f54sOhKqiE/0Py8naMRb8hYTegLHlx21kfZmBhU4RRhMf7ZTCwiybVsy+7lRGBqEyvJwbt0VWE0pMXV+8QiJgIQEkHZfkKmp5xlKjP9w8Nh8JHyseaW/8aQl2UYAd++iXW5L91Qdb6JZO9kXcE2IO3fERylE/VPNJD3D8AYIbyefCmXw6oPmjNni0JS+PQcNZQZ8ytAgMBAAE=";
export function select20(index,prior){
  const {report:f,rows}=prior;
  if(!f.final||f.started!==1798696135053||f.at!==1798696633533||f.detailRows!==100||rows.length!==100||
    new Set(rows.map(r=>r.id)).size!==100||new Set(rows.map(r=>r.number)).size!==100)throw Error("baseline");
  const groups={B:[],name:[],school:[],difficult:[]};
  for(const r of rows){
    const p=index.get(r.id);
    if(!p||!p.domain||p.inferred||!p.campusMail||!p.name||!p.mail||p.name!==r.name||
        p.rawSchool!==r.school||p.mail!==r.mail||p.faculty!==r.faculty||
        !/^[\w.+-]+@[\w.-]+\.(?:ac\.jp|jp)$/i.test(p.mail)||
        [r.name,r.school,r.faculty].some(s=>!s||s.length>150||/[@<>\n\r]/.test(s)))continue;
    let key;
    if(r.group==="B"&&r.reason==="observation")key="difficult";
    else if(!p.unique||!p.mailUnique||r.flags.includes("conflict"))continue;
    else if(r.group==="B"&&r.previousGrade==="B")key="B";
    else if(r.group==="name"&&r.scope==="matched"&&!r.points[2])key="name";
    else if(r.group==="school"&&r.scope==="indexOnly")key="school";
    if(!key)continue;
    const urls=[...new Set([r.bestURL,p.home,p.lab].map(u=>publicURL(u,p.domain)).filter(Boolean))].slice(0,2);
    groups[key].push({n:r.number,g:key,name:p.name,school:p.rawSchool,faculty:p.faculty,mail:p.mail,urls,primary:p.mailUnique});
  }
  const chosen=[];
  for(const [key,items] of Object.entries(groups)){
    items.sort((a,b)=>Number(b.primary)-Number(a.primary)||a.n-b.n);
    const unique=items.filter((item,i)=>items.findIndex(x=>x.school===item.school)===i);
    const pick=[...new Set([...unique,...items])].slice(0,5);
    if(pick.length!==5)throw Error("quota-"+key);
    chosen.push(...pick.map(({primary,...r})=>r));
  }
  return chosen;
}
export function seal(rows){
  const secret=randomBytes(32),iv=randomBytes(12);
  const cipher=createCipheriv("aes-256-gcm",secret,iv);
  const data=Buffer.concat([cipher.update(deflateRawSync(JSON.stringify(rows))),cipher.final()]);
  const wrapped=publicEncrypt({key:Buffer.from(recipient,"base64"),type:"spki",format:"der",oaepHash:"sha256"},secret);
  secret.fill(0);
  return Buffer.concat([wrapped,iv,cipher.getAuthTag(),data]).toString("base64").match(/.{1,950}/g);
}
export async function sample20({state,store,env,closed,info}){
  const active=()=>!closed()&&Date.now()>=Date.parse("2026-12-31T06:11:00Z")&&Date.now()<Date.parse("2026-12-31T06:29:00Z")&&
    env.RAILWAY_PROJECT_ID==="f8bde49b-2021-4838-9812-bbca7f46d1cf"&&env.RAILWAY_ENVIRONMENT_ID==="b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe"&&
    env.RAILWAY_SERVICE_ID==="6698fe26-d4b6-4535-b3a1-ae908005cf70"&&!!env.RAILWAY_VOLUME_MOUNT_PATH;
  if(!active())return;
  const root=join(env.RAILWAY_VOLUME_MOUNT_PATH,"s-profile");
  const prior=JSON.parse(await readFile(join(root,".person100-20261231-v1.json"),"utf8"));
  const rows=select20(prepare(state,store,[]).index,prior);
  const parts=seal(rows);
  if(!active()||rows.length!==20)return;
  try{await writeFile(join(root,".review20-20261231-v1.once"),String(Date.now()),{flag:"wx",mode:0o600})}
  catch(e){if(e.code==="EEXIST")return;throw e}
  parts.forEach((part,i)=>info("review20-sealed",{i,n:parts.length,part}));
  info("review20-ready",{at:Date.now(),sample:20,written:0});
}
