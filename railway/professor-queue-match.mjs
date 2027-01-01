import {personal} from "./professor-email-type.mjs";
import { personKey } from "./professor-address.mjs";
import { schoolLabel } from "../lib/profile/universities.mjs";
import { compact, digest } from "./professor-ai.mjs";
import { emailOf, shared } from "./professor-records.mjs";

export const restricted = p => ["暂停联系","停止联系"].includes(p.status);
function index(map,key,p) {
  const group = map.get(key);
  if (group) group.push(p);
  else map.set(key,[p]);
}

export function queueMatches(profiles, visible, rules) {
  const byAddress = new Map(), byIdentity = new Map();
  const identity = p => JSON.stringify([compact(schoolLabel(p.school,p.email)), personKey(p.name) || compact(p.name)]);
  function register(p) {
    if (p.email) index(byAddress, compact(p.email), p);
    if (p.school && p.name) index(byIdentity, identity(p), p);
  }
  for (const p of profiles) register(p);

  function find(p) {
    const address = compact(p.email);
    const sameMail = byAddress.get(address) || [];
    const samePerson = byIdentity.get(identity(p)) || [];
    const matches = sameMail.filter(item => samePerson.includes(item));
    if (sameMail.some(restricted)) return {reason:"此邮箱关联已限制联系的档案，请由管理员核对"};
    if (!personal(p.email,rules)) return {reason:"请核实教授个人邮箱，共用或待核地址不能自动匹配"};
    if (matches.length === 1 && sameMail.length===1 && (!matches[0].emailType||matches[0].emailType==="personal")) return {reuse:matches[0]};
    if (!sameMail.length && !samePerson.length) return {};
    const reason = matches.length===1 ? "该地址归属待核，请选择正确档案" : matches.length ? "同校同名且邮箱相同的档案有多份"
      : sameMail.length ? "同一邮箱对应的姓名或学校不同" : "同校同名，但邮箱不同";
    const related = matches.length ? matches : [...new Set([...sameMail,...samePerson])];
    const candidates = [];
    for (const item of related) {
      if (item.emailState==="conflict" || !visible(item) || restricted(item) || !emailOf(item.email) || shared(item.email) || !personal(item.email,rules) ||
          byAddress.get(compact(item.email))?.some(restricted)) continue;
      const {id,name,school,faculty,email,title,labName} = item;
      const card = {id,name,school,faculty,email,title,labName};
      candidates.push({...card,version:digest([p,card])});
    }
    return {reason,candidates};
  }
  return {register,find};
}
