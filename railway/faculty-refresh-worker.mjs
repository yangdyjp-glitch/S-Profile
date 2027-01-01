// Private one-campaign worker. Holds at most two batches in memory. Never
// receives database credentials, the OpenAI key, or a writable roster.
import {createServer} from "node:http";
import {timingSafeEqual} from "node:crypto";
import {pathToFileURL} from "node:url";
import {freeJob} from "./faculty-refresh.mjs";
import {reader} from "./university-http.mjs";
import {sources} from "./university-individual-search.mjs";
import {paidEnd} from "./faculty-refresh-budget.mjs";
import {digest} from "./professor-ai.mjs";

export function pool(run,stop){
  const tasks=new Map(),todo=[];
  let running=0;
  function pump(){
    while(!stop()&&todo.length&&running<5){
      const entry=todo.shift();
      running++;
      Promise.resolve().then(()=>run(entry.job)).then(result=>{entry.result=result})
        .catch(()=>{entry.error=true}).finally(()=>{running--;pump()});
    }
  }
  return function handle({jobs=[],key}){
    if(stop()||!Array.isArray(jobs)||jobs.length>180)throw Error("batch");
    for(const job of jobs){
      const id=digest(job);
      if(tasks.has(id))continue;
      if(tasks.size>=360){
        const old=[...tasks].find(([,v])=>v.result||v.error);
        if(!old)throw Error("busy");
        tasks.delete(old[0]);
      }
      const entry={job};
      tasks.set(id,entry);todo.push(entry);
    }
    pump();
    if(!key)return {queued:todo.length,running};
    const item=tasks.get(key);
    if(!item)return {missing:true};
    if(item.error)return {failed:true};
    return item.result?{result:item.result}:{pending:true};
  };
}

export function server(secret,handle){
  if(!secret||secret.length<48)throw Error("configuration");
  const expected=Buffer.from("Bearer "+secret);
  return createServer(async(req,res)=>{
    const send=(code,data)=>{res.writeHead(code,{"Content-Type":"application/json","Cache-Control":"no-store"});res.end(JSON.stringify(data))};
    if(req.url==="/healthz"&&req.method==="GET")return send(200,{ok:true});
    const auth=Buffer.from(req.headers.authorization||"");
    if(req.url!=="/free"||req.method!=="POST"||auth.length!==expected.length||
       !timingSafeEqual(auth,expected))return send(403,{});
    try{
      const chunks=[];let size=0;
      for await(const part of req){
        if((size+=part.length)>2000000)return send(413,{});
        chunks.push(part);
      }
      send(200,handle(JSON.parse(Buffer.concat(chunks))));
    }catch{send(400,{})}
  });
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const stop=()=>Date.now()>=paidEnd;
  const client=reader(stop,2500,true),academic=sources(stop);
  let completed=0;
  const handle=pool(async job=>{
    const r=await freeJob(job,client,stop,academic);
    if(++completed===1||completed%50===0)console.log("faculty-worker-free",{completed});
    return r;
  },stop);
  const app=server(process.env.FACULTY_REFRESH_KEY,handle);
  app.listen(Number(process.env.PORT||8787),"::",()=>console.log("faculty-worker-ready"));
  setInterval(()=>{if(stop())process.exit(0)},60000).unref();
}
