import {mapProfile,publicURL} from "./university-http.mjs";
import {webDomain} from "./university-cohort.mjs";
import {keyOf} from "./professor-email-type.mjs";
import {binding} from "./faculty-identity.mjs";

// A profile URL must identify an individual. A shared roster, lab site or a
// source used only to prove employment does not in itself provide a homepage.
const owners=new WeakMap();
const normalized=url=>url.replace(/\/$/,"").toLowerCase();
export function profileLink(raw,individual=false){
  if(!raw)return "";
  const map=mapProfile(raw);
  if(map&&!/^https:\/\/researchmap\.jp\/(?:public|researchers?|users?|about|home|index|portal|members?|news)\/?$/i.test(map))return map;
  const page=publicURL(raw,webDomain(raw));
  if(!page)return "";
  const u=new URL(page);
  const path=decodeURIComponent(u.pathname).replace(/\/$/,"").replace(/\.(?:s?html?|aspx?|php|jsp)$/i,"");
  if(!path&&!u.search)return "";
  if([...u.searchParams.keys()].some(k=>/^(?:page|pageid|q|start|scrolltop)$/i.test(k)))return "";
  const last=path.split("/").pop();
  if(/(?:list|index|directory|roster|members|overview|laboratory|contact|[-_]lab)$/i.test(last)&&!/^\/~[\w-]+\/index$/i.test(path))return "";
  if(/^(?:list|stafflist|directory|roster|laborator(?:y|ies)|labs?|contact|faculty[-_]list|教員一覧|研究室一覧|教員名簿|時間割)$/i.test(last)||
    /\/(?:news|events?|archives?|alumni|admission|timetable)(?:\/|$)/i.test(path))return "";
  if([...u.searchParams].some(([k,v])=>/^(?:researcher_id|person_id|teacher|uid|rid|person|pid|id)$/i.test(k)&&v&&
    /researcher|teacher|faculty|profile|staff|detail|person|member|kuid|researchmap|soran|research|professor/i.test(u.hostname+path)))return page;
  if(/^\/~[\w-]+(?:\/(?:profile|index))?$/i.test(path))return page;
  if(/^(?:index|members?|staff|faculty|teachers?|profiles?|people|researchers?|search|home|top|about|professors?)$/i.test(last))return "";
  if(individual||
    /\/(?:staff|faculty|teachers?|profiles?|people|researchers?|members?|professors?|person|教員)(?:\/detail)?\/[a-z0-9_.\p{L}-]{2,}$/iu.test(path)||
    /\/(?:html|detail|researcher)\/[a-z0-9_-]{5,}(?:_ja|_en)?$/i.test(path))return page;
  return "";
}
function pages(p,person,extra){
  const check=person.identityCheck;
  const current=check?.state==="confirmed"&&check.binding===binding(p);
  const candidates=[current&&check.kind==="profile"&&profileLink(check.url,true),
    current&&profileLink(check.homepage,true),current&&profileLink(extra,true),
    profileLink(p.reference),!check&&profileLink(person.academicReview?.url)];
  return candidates.filter(url=>url&&normalized(url)!==normalized(p.lab||""));
}

// Share known duplicate URLs with detail reads and paged indexes.
export function registerProfiles(state,rows,extra=new Map()){
  if(!state.rules)return;
  const shared=new Map();
  for(const {profile:p} of rows){
    for(const url of pages(p,state.people.get(p.id),extra.get(p.id))){
      const key=normalized(url);
      if(!shared.has(key))shared.set(key,p.id);
      else if(shared.get(key)!==p.id)shared.set(key,null);
    }
  }
  owners.set(state.rules,{shared,extra});
}

export function channel(p,person,rules){
  const index=owners.get(rules);
  const homepage=pages(p,person,index?.extra.get(p.id)).find(url=>{
    const owner=index?.shared.get(normalized(url));
    return owner===undefined||owner===p.id;
  });
  const email=!!keyOf(p.publicEmail)||p.emailType==="personal"&&["verified","unverified"].includes(p.emailState)&&
    !!keyOf(p.email)&&!/[.]{2}|^\.|\.@|@[-.]|\.invalid$/i.test(p.email);
  return {homepage,route:email?(homepage?"both":"email"):(homepage?"homepage":"missing")};
}
