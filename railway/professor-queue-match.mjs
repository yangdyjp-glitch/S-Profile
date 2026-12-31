import { Converter } from "opencc-js";
import { schoolLabel } from "../lib/profile/universities.mjs";
import { compact, digest } from "./professor-ai.mjs";
import { displayName } from "./professor-display-name.mjs";
import { emailOf, shared } from "./professor-records.mjs";

// Compare spelling only within an institution. Never change stored names or
// infer an English transliteration, and never join on the folded name alone.
let convert;
const glyphs = new Map();
function spelling(name) {
  const raw = compact(displayName(name).value || name);
  if (!/^[\p{Script=Han}々]{2,16}$/u.test(raw)) return compact(name);
  return Array.from(raw, ch => {
    if (!glyphs.has(ch)) {
      const value = ch === "髙" ? "高" : ch === "﨑" ? "崎" : ch === "邉" ? "边" : ch;
      glyphs.set(ch, (convert ??= Converter({from:"jp",to:"cn"}))(value));
    }
    return glyphs.get(ch);
  }).join("");
}

export const restricted = p => ["暂停联系","停止联系"].includes(p.status);
function index(map,key,p) {
  const group = map.get(key);
  if (group) group.push(p);
  else map.set(key,[p]);
}

export function queueMatches(profiles, visible) {
  const byAddress = new Map(), byIdentity = new Map();
  const identity = p => JSON.stringify([compact(schoolLabel(p.school,p.email)), spelling(p.name)]);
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
    if (matches.length === 1) return {reuse:matches[0]};
    if (!sameMail.length && !samePerson.length) return {};
    const reason = matches.length ? "同校同名且邮箱相同的档案有多份"
      : sameMail.length ? "同一邮箱对应的姓名或学校不同" : "同校同名，但邮箱不同";
    const related = matches.length ? matches : [...new Set([...sameMail,...samePerson])];
    const candidates = [];
    for (const item of related) {
      if (!visible(item) || restricted(item) || !emailOf(item.email) || shared(item.email) ||
          byAddress.get(compact(item.email))?.some(restricted)) continue;
      const {id,name,school,faculty,email,title,labName} = item;
      const card = {id,name,school,faculty,email,title,labName};
      candidates.push({...card,version:digest([p,card])});
    }
    return {reason,candidates};
  }
  return {register,find};
}
