// Exclusive recovery for the interrupted, read-only comparison on the production volume.
import {open, readFile, rename, stat, unlink} from "node:fs/promises";
import {createCipheriv,createDecipheriv,randomBytes} from "node:crypto";
import {serialize,deserialize} from "node:v8";
import {join} from "node:path";
import {setTimeout as wait} from "node:timers/promises";

const lease=120000;
async function get(path){
  try{return await readFile(path)}catch(e){if(e.code!=="ENOENT")throw e}
}
async function create(path,bytes){
  const out=await open(path,"wx",0o600);
  try{await out.writeFile(bytes);await out.sync()}finally{await out.close()}
}
// Each generation has its own exclusive ticket. A paused owner cannot renew an expired ticket.
export async function acquire(dir,start,cutoff,closed){
  const marker=JSON.parse(await readFile(join(dir,".faculty-compare-20261229-v1"),"utf8"));
  if(marker.start!==start||marker.cutoff!==cutoff||marker.claimed<start||!(marker.claimed<start+21600000))throw Error("scope");
  return lock(join(dir,".faculty-compare-20261229-recovery"),start,cutoff,closed);
}
// A new namespace cannot reopen a completed comparison or use its old key.
export async function acquireProof(dir,start,cutoff,closed){
  const previous=Number(await get(join(dir,".faculty-compare-20261229-recovery.done")));
  if(!(previous>0&&previous<start))throw Error("missing-receipt");
  return lock(join(dir,".faculty-proof-20261230-v1"),start,cutoff,closed);
}
export async function acquireDetails(dir,start,cutoff,closed){
  return lock(join(dir,".faculty-detail-v3-20261231"),start,cutoff,closed);
}
export async function acquirePending(dir,start,cutoff,closed){
  return lock(join(dir,".faculty-pending8-20261231"),start,cutoff,closed);
}
export async function acquirePerson100(dir,start,cutoff,closed){
  return lock(join(dir,".person100-20261231-v1"),start,cutoff,closed);
}
export function acquireIndividual(dir,start,cutoff,closed){
  return lock(join(dir,".individual-v1"),start,cutoff,closed);
}
export function acquireRefresh(dir,start,cutoff,closed){
  return lock(join(dir,".faculty-refresh-20270101"),start,cutoff,closed);
}
export function acquireFour(dir,start,cutoff,closed){
  return lock(join(dir,".faculty-four-v1"),start,cutoff,closed);
}
async function lock(base,start,cutoff,closed){
  if(Date.now()<start||Date.now()>=cutoff||closed())return;
  const file=base+".bin";
  if(await get(base+".done"))return;
  let ticket,expires;
  for(let i=0;i<100&&!closed()&&Date.now()<cutoff;i++){
    const name=base+".lock-"+i;
    const now=Date.now();
    try{await create(name,Buffer.alloc(0));ticket=name;expires=now+lease;break}
    catch(e){if(e.code!=="EEXIST")throw e}
    const first=(await stat(name)).mtimeMs;
    if(first+lease>Date.now()){
      await wait(Math.max(1,first+lease-Date.now()+500));
      if(closed()||await get(base+".done")||(await stat(name)).mtimeMs+lease>Date.now())return;
    }
  }
  if(!ticket||await get(base+".done"))return;
  const valid=()=>Date.now()<expires&&Date.now()<cutoff;
  const keyPath=base+".key";
  let key=await get(keyPath);
  const bytes=await get(file);
  if(!key){
    if(bytes||ticket!==base+'.lock-0')throw Error("checkpoint");
    key=randomBytes(32);await create(keyPath,key);
  }
  let state;
  if(bytes){
    const decipher=createDecipheriv("aes-256-gcm",key,bytes.subarray(0,12));
    decipher.setAuthTag(bytes.subarray(12,28));
    state=deserialize(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]));
    if(state.start!==start||state.cutoff!==cutoff)throw Error("scope");
  }
  async function save(data){
    if(!valid())throw Error("lease");
    const now=Date.now();
    const iv=randomBytes(12),enc=createCipheriv("aes-256-gcm",key,iv);
    const body=Buffer.concat([enc.update(serialize({start,cutoff,...data})),enc.final()]);
    const tmp=ticket+".tmp";
    await create(tmp,Buffer.concat([iv,enc.getAuthTag(),body]));
    if(!valid())throw Error("lease");
    await rename(tmp,file);
    const f=await open(ticket,"r+");
    try{
      if(!valid())throw Error("lease");
      await f.utimes(now/1000,now/1000);
      expires=now+lease;
    }finally{await f.close()}
  }
  async function finish(){
    if(!valid())throw Error("lease");
    await create(base+".done",Buffer.from(String(Date.now())));
    await unlink(keyPath);
    await unlink(file);
  }
  return {state,save,finish,valid};
}

// Snapshot only the active queue and evidence, never the roster, mail or HTML.
export function pack(session,stage,summary,active){
  const {plan,entries,pending,recovery,...data}=session;
  const todo=active?[...plan.sites.values()].flatMap(c=>[...c.todo.values()].map(t=>[c.domain,t])):[];
  return {stage,summary,active,todo,data};
}
export function restore(session,state){
  const {plan}=session;
  Object.assign(session,state.data);
  plan.known.clear();
  for(const c of plan.sites.values()){c.todo.clear();c.levels=[[],[],[],[]]}
  for(const [domain,t] of state.todo){
    const c=plan.sites.get(domain);
    if(!c)throw Error("scope");
    plan.enqueue(c,t.url,t.level,t.depth,t.linked);
    if(!c.todo.has(t.url))throw Error("scope");
  }
  for(const url of session.attempted)plan.known.add(url);
}
