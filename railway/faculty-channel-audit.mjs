import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {registerProfiles} from "./faculty-channel.mjs";
import {listed,official} from "./professor-publication.mjs";
import {webDomain} from "./university-cohort.mjs";
import {nameOf} from "./university-pending-scan.mjs";
import {schoolKey} from "./professor-names.mjs";
import {schoolDomain} from "./university-route.mjs";

// Use saved name-matched profile fragments only, never arbitrary search URLs.
export async function channelAudit(state,rows,root){
  const extra=new Map();
  if(root){
    try{
      const report=JSON.parse(await readFile(join(root,"s-profile",".individual-v1.json"),"utf8"));
      if(report.report.started!==1798744922987||report.report.sample!==11762)throw Error("scope");
      const byId=new Map(rows.map(({profile:p})=>[p.id,p]));
      for(const row of report.rows){
        const p=byId.get(row.id);
        if(!p||!row.evidence||nameOf(p.name)!==nameOf(row.name)||p.school!==row.school||
          p.faculty!==row.faculty||state.people.get(p.id)?.identityCheck?.number!==row.number)continue;
        const domain=schoolDomain(schoolKey(p.school));
        const hit=row.evidence.find(h=>h.kind==="profile"&&!h.ambiguous&&webDomain(h.url)&&
          (domain?webDomain(h.url)===domain:h.schoolShown));
        if(hit)extra.set(p.id,hit.url);
      }
    }catch{console.warn("faculty-channel saved profiles unavailable")}
  }
  registerProfiles(state,rows,extra);
  const result={active:rows.length,reviewed:0,formal:0,pending:0,blocked:0,groups:{}};
  for(const {profile:p} of rows){
    const person=state.people.get(p.id);
    if(!official(person))continue;
    result.reviewed++;
    const visible=listed(person,p,state.rules);
    if(visible)result.formal++;
    else result.blocked++;
    const group=person.identityCheck?.batch;
    const k=["priority","other","prior","final"].find(k=>group==="identity-independent-20270101-"+k)||"legacy";
    const counts=result.groups[k]??={total:0,listed:0,email:0,homepage:0,both:0,missing:0,stale:0};
    counts.total++;
    if(visible)counts.listed++;
    counts[p.personalRoute||"stale"]++;
  }
  result.pending=result.active-result.formal;
  return result;
}
