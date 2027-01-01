import {compact} from "./professor-ai.mjs";
export function emailOf(raw) {
  const a = String(raw || "").trim();
  return a.length <= 254 && /^[^\s@<>,;:]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(a)
    ? a.replace(/@.+$/, (x) => x.toLowerCase())
    : "";
}
export const shared = (email) =>
  /^(?:info|office|lab|contact|admin|support|admissions?|secretar\w*|inquiry|group|staff|team|research|mail|www|webmaster|no-?reply|kyomu|jimu|apply|[a-z0-9._-]+[-_.]lab)(?:[+._-].*)?@/i.test(
    email,
  );

const databases=new WeakMap();
export const rulesFor=db=>databases.get(db);
export const setRules=(db,rules)=>databases.set(db,rules);
export const keyOf=v=>emailOf(String(v||"").normalize("NFKC").replace(/[\u200b\ufeff]/g,"").trim()).toLowerCase();
const office=/(?:^|[-_.])(?:office|jimu|kyou?mu|admiss\w*|secretar\w*|koho|nyuu?shi|support|gakumu|gakusei|soumu|ryugaku(?:sei)?|daigakuin|admission|registrar|kokusai)(?:[-_.+]|$)|(?:office|jimu|kyomu|gakumu|secretary)$/;
const team=/(?:^|[-_.])(?:labs?|laboratory|kenkyu|group|team|seminar|zemi|k[o]uza)(?:[-_.+]|$)|lab$/;
const other=/(?:^|[-_.])(?:info|admin|staff|contact|desk|center|inquir\w*|master|help|web|ml|apply|noreply|no-reply|mail|general|public)(?:[-_.+]|$)/;
export function mailbox(email,rules){
  const mail=keyOf(email);
  if(!mail)return ["pending","邮箱缺失或格式无效"];
  const reviewed=rules?.get(mail);
  if(reviewed)return reviewed;
  const local=mail.split("@")[0];
  if(office.test(local))return ["office","根据学校事务地址格式推定"];
  if(team.test(local))return ["lab","根据研究室或团队地址格式推定"];
  if(shared(mail)||other.test(local)||/^\d+$/.test(local))
    return ["pending","疑似公共或职能地址，归属待核"];
  return ["personal","根据地址格式和档案信息推定，未验证投递"];
}
export const personal=(email,rules)=>mailbox(email,rules)[0]==="personal";
export function annotate(rows,rules){
  const owners=new Map();
  for(const {profile:p} of rows){
    const mail=keyOf(p.email);
    if(!mail)continue;
    if(!owners.has(mail))owners.set(mail,new Set());
    owners.get(mail).add(compact(p.school)+"|"+compact(p.name));
  }
  for(const {profile:p} of rows){
    const mail=keyOf(p.email);
    let [type,basis,owner]=mailbox(mail,rules);
    if(type==="personal"){
      if(!compact(p.name)||!compact(p.school)||/教員一覧|教務|担当者|研究室|事務室|各位|担当教員|^不明$/.test(p.name))
        [type,basis]=["pending","教师姓名或学校待核"];
      else if(owners.get(mail)?.size>1||owner&&owner!==p.id)
        [type,basis]=["pending","同一邮箱对应多个身份，需独立核实"];
    }
    p.emailType=type;p.emailBasis=basis;
  }
  return rows;
}
