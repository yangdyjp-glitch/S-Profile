import {mkdir,open,readdir,readFile} from "node:fs/promises";
import {join} from "node:path";
import {digest,model} from "./professor-ai.mjs";


// New independent USD 20 allowance. Never reopen or charge the earlier campaign.
// Keep a separate, immutable sequence of reservations shared across restarts.
export const paidEnd=Date.parse("2027-01-08T16:00:00Z");
const cap=20000000,price=20000;
export async function balance(root,report,stop,now=Date.now){
  const before=0;
  const status={before,cap,reserved:before,calls:0,held:true};
  const dir=join(root,".faculty-refresh-20270101-cost"),seen=new Set();
  try{
    if(report.started!==1798744922987||report.sample!==11762||model!=="gpt-4.1-mini"||
      report.spend?.active!==false)throw Error("prior");
    await mkdir(dir,{recursive:true,mode:0o700});
    const count=(await readdir(dir)).length;
    if(count>Math.floor((cap-before)/price))throw Error("limit");
    for(let i=0;i<count;i++){
      const token=await readFile(join(dir,String(i)),"utf8");
      if(!/^[0-9a-f]{64}$/.test(token)||seen.has(token))throw Error("receipt");
      seen.add(token);
    }
    status.calls=seen.size;status.reserved=before+seen.size*price;status.held=false;
  }catch{status.held=true}
  const active=()=>!stop()&&!status.held&&now()>=Date.parse("2027-01-01T09:10:00Z")&&now()<paidEnd;
  const available=kind=>active()&&kind==="person"&&status.reserved+price<=cap;
  let pending=Promise.resolve();
  function reserve(kind,params){
    pending=pending.then(async()=>{
      if(!available(kind)||params.max_tool_calls!==1||params.max_output_tokens>350||
        !params.input||/[@＠\r\n]/.test(params.input)||Array.from(params.input).length>100||
        Buffer.byteLength(params.input)+Buffer.byteLength(params.instructions)>1500)return false;
      const token=digest([kind,params.input]);
      if(seen.has(token))return false;
      const file=await open(join(dir,String(seen.size)),"wx",0o600);
      try{await file.writeFile(token);await file.sync()}finally{await file.close()}
      seen.add(token);status.calls++;status.reserved+=price;
      return active();
    }).catch(()=>{status.held=true;return false});
    return pending;
  }
  return {status,available,active,reserve,refresh:true};
}
