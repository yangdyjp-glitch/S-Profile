import { compact, digest } from "./professor-ai.mjs";
import { schoolKey } from "./professor-names.mjs";
import { summarize, shared } from "./professor-records.mjs";

export const wave = "catalog:university:20261228";
export function campus(value) {
  const h = String(value || "").toLowerCase();
  return h.match(/(?:^|[.@])([a-z0-9-]+\.ac\.jp|kait\.jp|waseda\.jp|keio\.jp|isct\.ac\.jp|titech\.ac\.jp)$/)?.[1] || "";
}
export function webDomain(s) {
  try {return campus(new URL(s).hostname)} catch {return ""}
}
export const personKey = (p) => digest([p.school,p.name,p.email].map(compact));
export const nkey = (v) => compact(v).replace(/[・·]/g, "").replaceAll("髙","高").replaceAll("﨑","崎");
export function cohort(state) {
  const groups=new Map(), index=new Map(), counts=new Map(), domains=new Map();
  for(const row of state.sources.values()){
    if(row.removed||!row.catalog)continue;
    if(!groups.has(row.professor))groups.set(row.professor,[]);
    groups.get(row.professor).push(row);
  }
  let already=0, internal=0, other=0, links=0, reference=0, labs=0;
  for(const [id,person] of state.people){
    const rows=groups.get(id);
    if(!rows?.length||person.merged||person.manual)continue;
    rows.sort((a,b)=>b.modified.localeCompare(a.modified)||a.file.localeCompare(b.file)||a.sheet.localeCompare(b.sheet)||a.row-b.row);
    const p=summarize(person,rows,new Map()).profile;
    const school=schoolKey(p.school), key=school+"|"+nkey(p.name);
    counts.set(key,(counts.get(key)||0)+1);
    if(person.academicReview?.url){already++; continue}
    if(person.academicReview)internal++; else other++;
    const urls=[...new Set(rows.flatMap(s=>[s.reference,s.lab,s.reviewUrl]).filter(u=>webDomain(u)))];
    const domain=campus(p.email)||webDomain(urls[0]);
    if(domain) domains.set(domain,(domains.get(domain)||0)+1);
    if(urls.length)links++;
    if(rows.some(r=>webDomain(r.reference)))reference++;
    if(rows.some(r=>webDomain(r.lab)))labs++;
    index.set(id,{id,key,school,rawSchool:p.school,major:p.major,field:p.field,keywords:p.keywords,lab:p.lab,labName:p.labName,name:p.name,faculty:p.faculty,mail:shared(p.email)?"":compact(p.email),domain,urls,prior:!!person.academicReview,identity:personKey(p)});
  }
  for(const item of index.values())item.unique=counts.get(item.key)===1;
  const top=[...domains.entries()].filter(([,v])=>v>=25).sort((a,b)=>b[1]-a[1]);
  const summary={targets:index.size,already,internal,other,links,reference,labs,unique:[...index.values()].filter(s=>s.unique).length,domains:domains.size};
  return {index,summary,top};
}

export async function inventory(db,state,info){
  const out=cohort(state);
  info("university-scope",out.summary);
  for(let i=0;i<out.top.length;i+=40)info("university-schools",{offset:i,groups:out.top.slice(i,i+40)});
  const existing=await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(wave).first();
  if(existing)return { ...out,ids:new Map(JSON.parse(existing.data)) };
  const {targets,already,internal,other}=out.summary;
  if(targets!==22629||already!==2588||internal!==6700||other!==15929)throw Error("scope");
  const ids=new Map([...out.index].map(([id,v])=>[id,v.identity]));
  await db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,0,?) ON CONFLICT(id) DO NOTHING").bind(wave,JSON.stringify([...ids])).run();
  return {...out,ids};
}
