import {mkdir,open,readdir,readFile} from "node:fs/promises";
import {join} from "node:path";
import {publicURL} from "./university-http.mjs";
import {digest,model} from "./professor-ai.mjs";


// USD 45 total for this campaign including existing holds. Never reopen or charge the earlier campaign.
// Keep a separate, immutable sequence of reservations shared across restarts.
export const paidEnd=Date.parse("2027-01-08T16:00:00Z");
const cap=45000000,price=20000;
export async function balance(root,report,stop,now=Date.now,minCount=0){
  const before=0;
  const status={before,cap,reserved:before,calls:0,held:true};
  const receipts=join(root,".faculty-refresh-20270101-receipts");
  const recovered=new Map();
  const events={requests:0,completed:0,failed:0,metered:0,estimatedMicros:0};
  const tokenOf=params=>digest(["person",params.input]);
  function countResult(token,row){
    if(typeof row.success!=="boolean")throw Error("receipt");
    if(row.success&&Array.isArray(row.urls))recovered.set(token,row.urls);
    if(row.success)events.completed++;else events.failed++;
    if(Number.isSafeInteger(row.estimate)&&row.estimate>=0){
      events.metered++;events.estimatedMicros+=row.estimate;
    }
  }
  async function mark(token,suffix,record){
    if(!seen.has(token))throw Error("receipt");
    const f=await open(join(receipts,token+suffix),"wx",0o600);
    try{await f.writeFile(JSON.stringify(record));await f.sync()}finally{await f.close()}
  }
  async function dispatch(params){
    if(!active())return false;
    try{
      await mark(tokenOf(params),".request",1);events.requests++;
      return active();
    }catch{status.held=true;return false}
  }
  async function settle(params,output,usage){
    const token=tokenOf(params);
    const tools=output?.filter(x=>x.type==="web_search_call")||[];
    const success=tools.some(t=>t.status==="completed");
    // Standard GPT-4.1 mini + fixed 8k search block. Conservative if input
    // usage includes tools. Never release holds on estimates.
    const estimate=tools.length===1&&Number.isSafeInteger(usage?.input_tokens)&&Number.isSafeInteger(usage.output_tokens)?
      Math.ceil(13200+0.4*usage.input_tokens+1.6*usage.output_tokens):null;
    // Only validated public university URLs can be reused after restart.
    const domain=params.input.match(/^site:([a-z0-9.-]+) /)?.[1];
    const links=(output||[]).flatMap(x=>[...(x.action?.sources||[]),...(x.content||[]).flatMap(y=>y.annotations||[])]);
    const urls=[...new Set(links.map(x=>publicURL(x.url,domain)).filter(Boolean))].slice(0,6);
    const row={success,estimate,urls};
    try{await mark(token,".result",row);countResult(token,row)}
    catch{status.held=true}
  }
  const metrics=()=>({...events,unknown:status.calls-events.requests,
    unconfirmed:events.requests-events.completed-events.failed,actualUsd:null,
    estimatedUsd:events.estimatedMicros/1e6});
  const dir=join(root,".faculty-refresh-20270101-cost"),seen=new Set();
  try{
    if(report.started!==1798744922987||report.sample!==11762||model!=="gpt-4.1-mini"||
      report.spend?.active!==false)throw Error("prior");
    await mkdir(dir,{recursive:true,mode:0o700});
    const count=(await readdir(dir)).length;
    if(count<minCount||count>Math.floor((cap-before)/price))throw Error("limit");
    for(let i=0;i<count;i++){
      const token=await readFile(join(dir,String(i)),"utf8");
      if(!/^[0-9a-f]{64}$/.test(token)||seen.has(token))throw Error("receipt");
      seen.add(token);
    }
    await mkdir(receipts,{recursive:true,mode:0o700});
    const files=new Set(await readdir(receipts));
    for(const token of seen){
      if(files.has(token+".request"))events.requests++;
      if(files.has(token+".result")){
        if(!files.has(token+".request"))throw Error("receipt");
        countResult(token,JSON.parse(await readFile(join(receipts,token+".result"),"utf8")));
      }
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
  const replay=(input,d)=>{
    const urls=recovered.get(tokenOf({input}));
    if(urls)return {status:"recovered",urls:urls.map(u=>publicURL(u,d)).filter(Boolean)};
  };
  return {status,available,active,reserve,dispatch,settle,metrics,replay,refresh:true};
}
