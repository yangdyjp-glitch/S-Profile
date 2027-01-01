import {setTimeout as wait} from "node:timers/promises";
import {digest} from "./professor-ai.mjs";

// A redeploy can re-submit the same batch. Completed free results remain on
// the worker and paid reservations remain exclusively on the original volume.
export function bridge(secret,stop,http=fetch){
  if(!secret||secret.length<48)return;
  async function post(payload){
    const response=await http("http://faculty-refresh.railway.internal:8787/free",{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(8000),
      headers:{Authorization:"Bearer "+secret,"Content-Type":"application/json"},
      body:JSON.stringify(payload)
    });
    if(!response.ok){await response.body?.cancel();throw Error("worker")}
    return response.json();
  }
  const wire=({id,signature,name,school,faculty,major,domain,links,confirmed,verifiedProfile,
    ambiguous,mail,priority,gaps})=>({id,signature,name,school,faculty,major,domain,links,confirmed,
    verifiedProfile,ambiguous,mail,priority,gaps});
  return {
    prime:jobs=>post({jobs:jobs.map(wire)}),
    async get(job){
      const j=wire(job),key=digest(j);
      const until=Date.now()+240000;
      let missing=false;
      while(!stop()&&Date.now()<until){
        const row=await post({key,...(missing?{jobs:[j]}:{})});
        if(row.missing&&!missing){missing=true;continue}
        if(row.pending){await wait(1500);continue}
        const r=row.result;
        if(!r||r.id!==j.id||r.signature!==j.signature||!Array.isArray(r.hits))throw Error("worker");
        return r;
      }
      throw Error("timeout");
    }
  };
}
