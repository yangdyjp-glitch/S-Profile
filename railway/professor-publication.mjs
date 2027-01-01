import {channel} from "./faculty-channel.mjs";
import {displayName} from "./professor-display-name.mjs";
import {directory} from "./professor-store.mjs";

// A separate view of the same immutable IDs. Source imports, contact history and keys are unaffected.
export const official=p=>Boolean(p&&!p.merged&&p.academicReview?.url);
// Keep official() as the academic evidence marker used by review and merge
// safeguards. All user-facing publication and recommendation paths use listed().
export function listed(person,p,rules){
  if(!official(person)||!["legacy","confirmed"].includes(p.identityState))return false;
  const {homepage,route}=channel(p,person,rules);
  if(homepage)p.personalHomepage=homepage;
  p.personalRoute=route;
  return route!=="missing";
}
export function formalList(state,store,enabled=true,stats=null) {
  const list=directory(state,store);
  if(!enabled)return list;
  const visible=[];
  for(const item of list){
    const person=state.people.get(item.profile.id);
    if(!person||person.merged||listed(person,item.profile,state.rules)===(enabled==="pending"))continue;
    const {value,kind}=displayName(item.profile.name,item.sources);
    if(stats)stats[kind]=(stats[kind]||0)+1;
    item.profile.name=value;
    if(kind==="review"||kind==="unsupported")item.profile.needsNameReview=true;
    visible.push(item);
  }
  return visible;
}
export function publicationAudit(state,store){
  const names={};
  const visible=formalList(state,store,true,names);
  const ids=new Set(visible.map(x=>x.profile.id));
  const pendingNames={};
  const other=formalList(state,store,"pending",pendingNames);
  const waiting=new Set(other.map(x=>x.profile.id));
  let pending=0,merged=0,verified=0;
  for(const [id,p] of state.people){
    if(p.merged){merged++;continue}
    if(ids.has(id)){
      if(!official(p)||waiting.has(id))throw Error("publication");
      verified++;
    }else{
      if(ids.has(id)||!waiting.has(id))throw Error("leak");
      pending++;
    }
  }
  if(ids.size!==verified||visible.length!==verified)throw Error("publication");
  if(waiting.size!==pending||other.length!==pending||pending+verified+merged!==state.people.size)throw Error("publication");
  return {all:state.people.size,verified,pending,merged,names,pendingNames};
}
