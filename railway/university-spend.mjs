// One campaign only. Reserve the worst-case cost before sending each request.
// The receipt sequence survives deploys and is independent of the 45s checkpoint.
import {mkdir,open,readdir,readFile} from "node:fs/promises";
import {join} from "node:path";
import {digest,model} from "./professor-ai.mjs";

export const until=Date.parse("2027-01-01T07:10:00Z");
const since=Date.parse("2026-12-31T21:10:00Z");
const cap=20000000, prior=900000; // micro USD including the existing $0.89
// $0.01 tool + 8k search tokens + <= 2k prompt tokens + <=350 output.
// Judge allows <= 3k input and 32 output. Leave room for request overhead.
const price={search:15000,person:15000,judge:1400};
export async function campaign(dir,started,previous,now=Date.now){
  const path=join(dir,".individual-spend-20270101");
  const status={until,cap,prior,reserved:prior,search:0,person:0,judge:0,held:false};
  const seen=new Set();
  function apply(kind,id){
    status[kind]++;status.reserved+=price[kind];seen.add(id);
  }
  try{
    if(started!==1798744922987||model!=="gpt-4.1-mini"||!previous||
       previous.search<64||previous.judge<38)throw Error("scope");
    await mkdir(path,{recursive:true,mode:0o700});
    const files=await readdir(path);
    if(files.length>14000)throw Error("count");
    for(let i=0;i<files.length;i++){
      const line=await readFile(join(path,String(i)),"utf8");
      const match=/^(search|person|judge) ([a-f0-9]{64})$/.exec(line);
      if(!match||seen.has(match[2]))throw Error("invalid");
      apply(match[1],match[2]);
    }
    if(status.search+status.person<previous.search-64||status.judge<previous.judge-38||
       status.reserved>cap)throw Error("inconsistent");
  }catch{status.held=true}
  const active=()=>!status.held&&now()>=since&&now()<until;
  function available(kind){
    return active()&&Object.hasOwn(price,kind)&&status.reserved+price[kind]<=cap&&
      (kind!=="person"||status.person<380);
  }
  let pending=Promise.resolve();
  function reserve(kind,params){
    const id=digest([kind,params.input]);
    pending=pending.then(async()=>{
      if(!available(kind)||seen.has(id)||
         Buffer.byteLength(params.input)+Buffer.byteLength(params.instructions)>(kind==="judge"?2500:1500)||
         params.max_output_tokens>(kind==="judge"?32:350))return false;
      // Exclusive creation fences a stale worker racing the replacement worker.
      const file=await open(join(path,String(seen.size)),"wx",0o600);
      try{await file.writeFile(kind+" "+id);await file.sync()}finally{await file.close()}
      apply(kind,id);
      return active();
    }).catch(()=>{status.held=true;return false});
    return pending;
  }
  return {status,active,available,reserve};
}
