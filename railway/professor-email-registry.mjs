import {digest} from "./professor-ai.mjs";
import {directory,snapshot,readChanges} from "./professor-store.mjs";
import {sortCatalog} from "./professor-pages.mjs";
import {auditMailboxes} from "./professor-mailbox-review.mjs";
import {keyOf,mailbox,setRules} from "./professor-email-type.mjs";

const batch="shared-review-20270101-v1";
const receipt="faculty-contact-types-20270101-v1";
const cohort="11cc20824c5f6b6f7acc7d96c172870525964d311414c022f03fa048904f1ac3";
const office=new Set([3,6,11,15,24,28,43,48,55,56,57,70,72,75]);
const pending=new Set([4,9,17,19,20,21,25,27,32,45,49,50,66,68,69,76,77,81,82,83]);
const individual=new Set([51,67,78]);
const restricted=new Map([[31,"研究推进或招聘联系"],[38,"仅限网站内容咨询"],[44,"对外宣传或采访联系"]]);
export function reviewedType(n){
  if(restricted.has(n))return ["pending",restricted.get(n)+"，不作个人邮箱"];
  if(pending.has(n))return ["pending","多人使用或归属证据不足，不作个人邮箱"];
  if(office.has(n))return ["office","院系事务、入试或留学生咨询窗口"];
  if(individual.has(n))return ["personal","已核对公开署名及校方联系资料"];
  return ["lab","研究室、教室或专业的对外联系地址"];
}
function readOriginal(state,changes){
  const old={...state,rules:undefined};
  for(const k of ["people","sources","choices","files"])old[k]=new Map(state[k]);
  for(const {k,id,old:before} of readChanges(changes)){
    if(before)old[k].set(id,before);else old[k].delete(id);
  }
  return sortCatalog(old);
}
export function recoverRules(before,after,events,store){
  const groups=auditMailboxes(before,store).groups.filter(g=>g.type==="多人共用待查");
  if(digest(groups.map(g=>[g.mail,String(g.people.length)]))!==cohort)throw Error("scope");
  const rules=new Map();
  const owners=new Map();
  for(const {profile:p} of directory(after,store)){
    const key=keyOf(p.email);
    if(!owners.has(key))owners.set(key,[]);
    owners.get(key).push(p.id);
  }
  const record=(key,entry)=>{
    if(entry[0]==="personal"){
      const ids=owners.get(key)||[];
      if(ids.length!==1)return rules.set(key,["pending","原个人联系地址的归属已变化"]);
      entry=[...entry,ids[0]];
    }
    rules.set(key,entry);
  };
  for(const [i,g] of groups.entries())record(g.mail,reviewedType(i+1));
  for(const e of events){
    if(e.kind.includes("更新共用地址")){
      record(e.next,reviewedType(e.n));
      rules.set(e.old,["pending","原地址已更正，勿用旧地址联系"]);
    }else if(e.kind.includes("核正个人邮箱")){
      record(e.next,["personal","依据公开名录或署名资料更正，未验证投递"]);
    }
  }
  return rules;
}

// The public build contains only the ordering and a digest of the complete
// approved cohort. Recover it once from private history, never from live ranks.
export async function initMailboxTypes(db){
  const store={professorEvidence:()=>[]};
  const read=async id=>JSON.parse((await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(id).first())?.data||"null");
  const saved=await read(batch);
  if(!saved)return;
  const state=sortCatalog(await snapshot(db));
  let rules=new Map();
  try{
    const cached=await read(receipt);
    if(cached?.digest===cohort)rules=new Map(cached.entries);
    else{
      const event=await db.prepare("SELECT changes FROM professor_events WHERE batch=?").bind(batch).first();
      if(!event)throw Error("scope");
      rules=recoverRules(readOriginal(state,event.changes),state,saved.events,store);
      const data=JSON.stringify({digest:cohort,entries:[...rules]});
      await db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,0,?) ON CONFLICT(id) DO NOTHING").bind(receipt,data).run();
    }
  }catch(e){
    console.warn("faculty-email-types hold",e.message==="scope"?"scope":"checkpoint");
  }
  const rows=directory(state,store),counts={},seen=new Map();
  for(const {profile:p} of rows){
    const mail=keyOf(p.email);
    if(!mail)continue;
    seen.set(mail,(seen.get(mail)||0)+1);
  }
  const reviewed=rules.size;
  for(const [mail,[type,,owner]] of rules){
    if(type==="personal"&&owner&&!rows.some(({profile:p})=>p.id===owner&&keyOf(p.email)===mail))
      rules.set(mail,["pending","原个人邮箱已变更，请重新确认归属"]);
  }
  for(const [mail,count] of seen){
    if(count<2)continue;
    const [type]=mailbox(mail,rules);
    if(type==="personal")rules.set(mail,["pending","同一邮箱关联多个档案，归属待核"]);
  }
  setRules(db,rules);
  state.rules=rules;
  const current=directory(state,store);
  for(const {profile:p} of current)counts[p.emailType]=(counts[p.emailType]||0)+1;
  console.info("faculty-email-types ready",JSON.stringify({reviewed,active:rows.length,counts}));
  const {channelAudit}=await import("./faculty-channel-audit.mjs");
  console.info("faculty-channel coverage",JSON.stringify(await channelAudit(state,current,process.env.RAILWAY_VOLUME_MOUNT_PATH)));
}
