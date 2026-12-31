import {allowed} from "./professor-address-audit.mjs";
import {parseCatalog} from "./professor-catalog.mjs";
import {sourceRows,directory} from "./professor-store.mjs";
import {address,personKey,groupBox,inspect,institution} from "./professor-address.mjs";
import {sortCatalog} from "./professor-pages.mjs";
import {compact,digest} from "./professor-ai.mjs";

let cache;
export function cellEvidence(){return cache}
const broken=n=>/\[object\s+Object\]/i.test(n);
export async function checkCells(state,store,books,read,closed){
  const rows=directory(state,store);
  const bad=new Map(rows.filter(r=>broken(r.profile.name)).map(r=>[r.profile.id,r]));
  const tasks=new Map(), files=new Map(books.map(f=>[f.id,f]));
  const stats={profiles:bad.size,history:0,unavailable:0,rows:0,failed:0,found:0,miss:0,recovered:0,matched:0,other:0,solo:0,conflict:0,links:0,faculty:0,major:0};
  const notes=new Map(),matches=new Map(), totals=new Map();
  for(const s of sourceRows(state)){
    if(!bad.has(s.professor)||!broken(s.name))continue;
    stats.rows++;
    totals.set(s.professor,(totals.get(s.professor)||0)+1);
    const f=files.get(s.file);
    if(s.file?.startsWith("history:")){stats.history++;continue}
    if(!f||!f.version||f.version!==state.files.get(f.id)?.version){stats.unavailable++;continue}
    if(!tasks.has(f))tasks.set(f,[]);
    tasks.get(f).push(s);
  }
  const queue=[...tasks];
  stats.files=queue.length;
  async function worker(){
    while(queue.length&&!closed()){
      const [file,targets]=queue.pop();
      try{
        const seen=new Map();
        const {records}=await parseCatalog(await read(file),(sheet,row,v)=>seen.set(JSON.stringify([sheet,row]),v));
        const index=new Map(records.map(r=>[JSON.stringify([r.sheet,r.row]),r]));
        for(const s of targets){
          const r=index.get(JSON.stringify([s.sheet,s.row]));
          const cell=seen.get(JSON.stringify([s.sheet,s.row]));
          if(!notes.has(s.professor))notes.set(s.professor,[]);
          notes.get(s.professor).push(cell&&address(cell.email)===address(s.email)&&cell.school===s.school&&cell.faculty===s.faculty?cell.name:"");
          if(!r||!address(r.email)||address(r.email)!==address(s.email)||r.school!==s.school||r.faculty!==s.faculty||!personKey(r.name.replace(/[（(][ァ-ヿー\s]+[）)]$/u,""))){stats.miss++;continue}
          if(!matches.has(s.professor))matches.set(s.professor,[]);
          matches.get(s.professor).push(r.name.replace(/[（(][ァ-ヿー\s]+[）)]$/u,"").trim());
          stats.found++;
        }
      }catch{stats.failed++}
    }
  }
  await Promise.all([worker(),worker(),worker()]);
  const repairs=new Map();
  for(const [id,{profile:p,sources}] of bad){
    const mail=address(p.email), names=matches.get(id)||[];
    const peers=rows.filter(r=>r.profile.id!==id&&mail&&address(r.profile.email)===mail);
    const other=peers.length===1&&!groupBox(mail)&&institution(p)===institution(peers[0].profile)?peers[0]:null;
    if(other){
      const same=k=>sources.some(a=>a[k]&&other.sources.some(b=>compact(b[k])===compact(a[k])));
      if(same("reference")||same("lab"))stats.links++;
      if(same("faculty"))stats.faculty++;
      if(same("major"))stats.major++;
    }
    if(!names.length||names.length!==totals.get(id)||new Set(names.map(personKey)).size!==1){stats.conflict++;continue}
    stats.recovered++;
    const target=other&&personKey(other.profile.name)===personKey(names[0])?other.profile.id:null;
    if(target)stats.matched++;else if(!peers.length)stats.solo++;else stats.other++;
    repairs.set(id,{name:names[0],target});
  }
  return {stats,repairs,notes};
}
export async function reviewCells({db,state,store,env,info,books,read,closed}){
  if(!allowed(env)||closed())return;
  state=sortCatalog({...state});
  const {stats,duplicates}=inspect(state,store);
  duplicates.sort((a,b)=>address(a.rows[0].profile.email).localeCompare(address(b.rows[0].profile.email)));
  const fingerprint=digest(duplicates.map(g=>g.rows.map(({profile:p})=>[p.id,p.name,p.school,address(p.email)])));
  if(fingerprint!=="ea9019850dd2f1b31eeb18c0080530e1419662741073b0f1364490e974407812"||state.seq!==859)return;
  const {stats:cells,repairs,notes}=await checkCells(state,store,books,read,closed);
  if(!closed()&&!cells.failed)cache={seq:state.seq,fingerprint,repairs,notes};
  if(!closed())info("cell-review-preview",{seq:state.seq,active:stats.active,groups:stats.groups,fingerprint,cells,proof:digest([...repairs])});
}
