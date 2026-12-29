import { model, newText, compact } from "./professor-ai.mjs";

// Keep the correspondent, mentioned adviser and application stage independent.
// A title in a subject or a quoted letter is never a direct salutation.
const role = /(?:研究生|入学試験|入試|留学生|大学院|出願|教務|学務|学生支援|総務|事務|国際交流|入学|入学者選抜|招生|教务|事务)(?:係|課|室|局|部|チーム|グループ)?(?:ご?担当(?:者)?)?|秘書|事務局/u;
const kanji = "[一-龯々ぁ-んァ-ヶー]{1,10}?";
const addressee = new RegExp("^(?:[、:・, ]*)("+kanji+"(?: +"+kanji+")?) *(?:様|さま|殿|御中)[、,。]*$","u");
const self = new RegExp("^(?:[、:・, ]*の? *)("+kanji+"(?: +"+kanji+")?) *(?:と申します|です|でございます|[。.]?$)","u");
const markers = /(?:ご?担当|事務|教務|学務|係|課|秘書|招生|教务|事务)/u;
const stages = {
  出愿手续: /出願(?:手続|書類|要項|方法|期間|登録|料|準備|受付)|願書|出愿(?:手续|材料)|application procedure/gi,
  内诺沟通: /内[諾诺]|受け?入れ?承諾|受入許可/g,
  面谈: /面談|面接|面试|面谈|interview/gi,
  套磁: /研究生として|研究指導|受け入れのお願い|受入れのお願い|入学希望|套磁/g,
};
export function party(m, dir) {
  const text = newText(m.body.slice(0,16000)).normalize("NFKC");
  const lines = text.split("\n").map(s=>s.trim()).filter(Boolean);
  const outgoing = dir === "out";
  const head = lines.slice(0,6).join("\n").split(/お世話|初めまして|突然の|はじめまして|您好/)[0];
  const zone = outgoing ? head : [...lines.slice(0,8),...lines.slice(-6)].join("\n");
  const school = m.identity.school || zone.match(/(?:^|[\s、,])([一-龯ァ-ヶー]{1,24}大学)(?!院)/u)?.[1] || "";
  const names = new Set();
  const rows=zone.split("\n");
  for (const [index,line] of rows.entries()) {
    const r = [...line.matchAll(new RegExp(role,"gu"))].find(hit=>markers.test(hit[0]));
    if (!r || line.length>110) continue;
    const tail = line.slice(r.index+r[0].length).trim();
    const person = (tail || (outgoing && rows[index+1]) || "").match(outgoing?addressee:self)?.[1];
    if (person && !/先生|教授|担当|事務|様|^者$|^御中$/.test(person)) names.add(person);
  }
  const conflict = names.size>1 || (outgoing && (m.identity.addressed || /先生|教授|老师/u.test(head)));
  return {text,school,officeName:names.size===1?[...names][0]:"",staffSeen:names.size>0,conflict};
}

function teachers(text) {
  const names = new Set();
  for (const hit of text.matchAll(/(?:^|[ \n、,「(／/：:])([一-龯々ァ-ヶー]{1,8}?)\s*(?:准教授|教授|先生|老师|老師)/gu)) {
    if (!/大学|研究科|学部|担当|指導|各位|主任|事務|教務/.test(hit[1])) names.add(hit[1]);
  }
  return [...names];
}
export function facts(m,dir,history=[],notes=[]) {
  const p=party(m,dir);
  const subject=m.subject.normalize("NFKC");
  const title=teachers(subject), body=teachers(p.text);
  const candidates=[...new Set([...title,...body])];
  const oldNames=[...new Set(history.flatMap(h=>teachers(h.subject.normalize("NFKC"))))];
  const professor=candidates.length===1?candidates[0]:!candidates.length&&oldNames.length===1?oldNames[0]:"";
  const roleConflict=p.conflict || candidates.length>1 || !!(professor && (compact(professor)===compact(p.officeName) ||
    oldNames.some(n=>n!==professor)));
  const signs = Object.entries(stages).flatMap(([stage,re])=>{
    const hits=[...new Set(p.text.match(re)||[])];
    return hits.length?[{stage,hits:hits.slice(0,4)}]:[];
  });
  // Only an explicit school-scoped human note can supply an acceptance clue.
  // Keep it separate from adviser identity and never promote it to a formal status.
  const schools = p.school ? [p.school] : [];
  if (p.school==="名古屋大学") schools.push("名大");
  const note=notes.find(e=>schools.some(name=>e.body.includes(name)) && /内[诺諾]/.test(e.body));
  const consent=!!note && schools.some(name=>note.body.split(/[，,。；;\n]/).some(line=>{
    const tail=line.slice(line.indexOf(name)+name.length);
    return line.includes(name) && /^(?:都|已经|已|も|は|的|拿到|获得|取得|\s){0,6}内[诺諾](?:了|済|已获|を取得|$)/.test(tail)
      && !/未|没|待|争取|预计|希望|[?？]|取消|撤|否|如果|可能|还在|准备|要|想|能否|不/.test(line);
  }));
  return {...p,professor,roleConflict,consent,noteDate:consent?note.date:"",
    // Closed vocabulary only. No text, address, private note, names or identifiers sent to the model.
    signals:{direction:dir,staffSalutation:!!p.officeName,teacherSalutation:dir==="out"&&m.identity.addressed,
      staffMailbox:m.flags==="office",secretary:/秘書|秘书/.test(p.text.slice(0,180)),teacherInTitle:title.length===1,teacherInBody:body.length===1,
      sameTeacherInBoth:!!professor&&title.includes(professor)&&body.includes(professor),
      priorThread:history.length>0,priorTeacher:!!professor&&oldNames.includes(professor),
      conflicting:roleConflict,schoolConsentNote:consent,topics:signs}};
}
export async function inferRoles(signals,key,http=fetch) {
  const enums={party:["学校教务","秘书","教授","待核对"],stage:["待核对",...signals.topics.map(t=>t.stage)],
    route:["学校事务","出愿跟进","教授联系","待核对"],adviser:["关联","不确定"]};
  const schema={type:"object",additionalProperties:false,required:Object.keys(enums),
    properties:Object.fromEntries(Object.entries(enums).map(([k,values])=>[k,{type:"string",enum:values}]))};
  const r=await http("https://api.openai.com/v1/responses",{method:"POST",redirect:"error",signal:AbortSignal.timeout(18000),
    headers:{Authorization:"Bearer "+key,"Content-Type":"application/json"},
    body:JSON.stringify({model,store:false,max_output_tokens:220,input:JSON.stringify(signals),
      instructions:"根据已脱敏的当前邮件证据，区分实际通信人 party、涉及导师 adviser、当前话题 stage 和建议归属 route。staffSalutation 表示正文中明确的教务称呼或署名；secretary 表示秘书。经办人转交给教授仍是学校事务，出愿手续时建议出愿跟进。标题和正文提到同一导师或有同会话证据可关联，不把被提到的导师当作通信人。冲突时待核对。内诺跟进仅为背景，不推断合格或已出愿。优先选择当前讨论的具体手续。",
      text:{format:{type:"json_schema",name:"mail_roles",strict:true,schema}}})});
  if(!r.ok)throw Error("model");
  const data=await r.json();
  const result=JSON.parse(data.output?.flatMap(x=>x.content||[]).find(x=>x.type==="output_text")?.text||"null");
  if(data.status!=="completed"||!result||!Object.entries(enums).every(([k,vals])=>vals.includes(result[k])))throw Error("invalid");
  return result;
}
