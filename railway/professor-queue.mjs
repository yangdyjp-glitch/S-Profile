import { schoolLabel, schoolTerms } from "../lib/profile/universities.mjs";
import { testSubject } from "./sync-checks.mjs";
import { randomUUID } from "node:crypto";
import { keywordLimit } from "./professor-keywords.mjs";
import { compact } from "./professor-ai.mjs";
import { formalList } from "./professor-publication.mjs";
import { change, snapshot, requireValue as check } from "./professor-store.mjs";
import { emailOf, rank, shared, web } from "./professor-records.mjs";
import { readProfiles, sortCatalog } from "./professor-pages.mjs";

const allowedFields = ["school","faculty","name","email","title","major","labName","lab","field","keywords","intro","reference"];
function publicRecord(row, index) {
  const line = "第 " + (index + 1) + " 条";
  check(row && typeof row === "object" && !Array.isArray(row) &&
    Object.keys(row).every(k => allowedFields.includes(k)), line + "包含未知字段，请按模板录入");
  const data = {};
  for (const k of allowedFields) {
    const value = row[k] ?? "";
    if(k==="keywords"&&typeof value==="string")
      check(Array.from(value.trim()).length<=keywordLimit,line+"研究方向关键词不能超过100个字符");
    check(typeof value === "string" && value.length <= (k === "intro" ? 1200 : 400) &&
      !/[\u0000-\u0008\u000b-\u001f]/.test(value), line + "字段格式或长度不正确");
    data[k] = value.trim();
  }
  check(data.name && data.school && data.faculty && emailOf(data.email), line + "请填写姓名、大学、研究科和有效邮箱");
  data.email = emailOf(data.email);
  check(!shared(data.email), line + "疑似公共邮箱，请核实个人邮箱");
  for (const k of ["lab","reference"]) check(!data[k] || web(data[k]), line + "请检查官网链接");
  check(data.reference || data.lab, line + "请提供教授介绍或研究室官网链接");
  return data;
}

// Keep normal student page loads independent of the size of the central directory.
async function selected(db, service, requested) {
  const [revision, choices] = await db.batch([
    db.prepare("SELECT max(seq) AS seq FROM professor_events"),
    db.prepare("SELECT data FROM professor_choices WHERE id=?").bind(service.id),
  ]);
  const read = choices.results[0];
  const saved = read && JSON.parse(read.data);
  const ids = saved?.student === service.student ? saved.ids : [];
  const state = await readProfiles(db,requested ?? ids);
  // Guard writes against changes since the choice list was read.
  state.seq = revision.results[0].seq || 0;
  state.choices = new Map();
  if (saved) state.choices.set(service.id,saved);
  return {state, ids};
}

function sorted(state, store, catalog, formal=false) {
  if (catalog) sortCatalog(state);
  return formalList(state,store,formal);
}

export async function queueRequest({db, store, scan, page, formal=false, actorId, input, get, service}) {
  const {action} = input;
  const reading = action === "queue-count" || action === "queue";
  check(get === (reading || action === "queue-find"), "请求方式无效", 405);
  const current = reading ? await selected(db,service) : null;
  if (current && !current.ids.length)
    return {allowed:true, count:0, ...(action==="queue" && {people:[]})};
  const sent = new Set(store.all(`SELECT DISTINCT c.address,m.subject FROM contacts c
    JOIN links l ON l.contact=c.id JOIN messages m ON m.id=l.msg AND m.service=c.service
    WHERE c.student=? AND c.service=? AND m.kind='sent' AND m.dir='out' AND m.partial=0 AND EXISTS(SELECT 1 FROM json_each(m.recipients) WHERE value=c.address)`,service.student,service.id)
    .filter(r=>!testSubject.test(r.subject)).map(r => compact(r.address)).filter(Boolean));
  const contacted = p => sent.has(compact(p.email));
  if (reading) {
    const {state,ids} = current;
    const profiles = new Map(sorted(state,store,scan.catalog).map(({profile:p}) => [p.id,p]));
    const pending = ids.map(id => profiles.get(id)).filter(p=>p && !contacted(p));
    return {allowed:true, count:pending.length, ...(action==="queue" && {people:pending})};
  }
  if (scan.catalog) check(await scan.baseline(), "教授库正在准备，请稍后重试",409);
  // IDs and removal need only the affected profiles and the sequence guard.
  // A manual import checks identities against the complete directory.
  const remove = action === "queue-remove";
  const bySelection = action === "queue-add" && input.rows === undefined;
  if (bySelection) check(Array.isArray(input.ids) && input.ids.length>0 && input.ids.length<=60 &&
    input.ids.every(id=>typeof id==="string" && id.length<=128), "请勾选教授");
  if (action === "queue-add" && !bySelection) {
    const workbook = input.workbookService !== undefined;
    if (workbook) check(input.workbookService === service.id, "文件与当前申请服务不符",409);
    const limit = workbook ? 300 : 50;
    check(Array.isArray(input.rows) && input.rows.length && input.rows.length<=limit, "每批可录入 1–"+limit+" 位教授");
  }
  const cached = action==="queue-find" && scan.catalog && await page?.candidates();
  const state = cached || remove || bySelection
    ? (await selected(db, service, remove || cached ? [] : input.ids)).state
    : await snapshot(db);
  const saved = state.choices.get(service.id) || {student:service.student, ids:[], words:""};
  check(saved.student === service.student, "学生信息有变，请刷新核对",409);
  const ids = new Set(saved.ids);
  const list = cached || sorted(state,store,scan.catalog,formal && (bySelection || action==="queue-find"));
  if (action === "queue-find") {
    const q = compact(schoolLabel(input.q)).slice(0,100);
    const profiles = q ? list.map(x=>x.profile).filter(p =>
      [p.name,schoolTerms(p.schoolDisplay || p.school, p.email),p.faculty,p.major,p.keywords,p.email,p.field].some(x=>compact(x).includes(q))) :
      rank(list,service,saved.words,[]).candidates;
    return {people:profiles.filter(p=>!ids.has(p.id) && !contacted(p) &&
      !["停止联系","暂停联系"].includes(p.status)).slice(0,60)};
  }
  check(!scan.running, "教授库正在同步，请稍后再试",409);
  check(remove || action === "queue-add", "请求无效");
  const additions = [];
  let added=0, skipped=0;
  if (remove) {
    check(typeof input.id === "string" && ids.has(input.id), "该教授已不在名单中",409);
    ids.delete(input.id);
  } else {
    const byId = new Map(list.map(({profile:p})=>[p.id,p]));
    const pick = (p, line="") => {
      check(p && !["暂停联系","停止联系"].includes(p.status),line+"档案不存在或已限制联系",409);
      if (ids.has(p.id) || contacted(p)) { skipped++; return; }
      ids.add(p.id);
      added++;
    };
    if (input.rows !== undefined) {
      const byAddress = new Map(), byIdentity = new Map();
      const key = p => JSON.stringify([compact(schoolLabel(p.school, p.email)),compact(p.name)]);
      for (const p of byId.values()) {
        const address = compact(p.email);
        if (address) byAddress.set(address,byAddress.has(address) ? null : p);
        byIdentity.set(key(p),true);
      }
      for (const [i,p] of input.rows.map(publicRecord).entries()) {
        const address = compact(p.email);
        if (byAddress.has(address)) {
          const prior = byAddress.get(address);
          check(prior && key(prior)===key(p),"第 "+(i+1)+" 条邮箱关联不同或多份档案，请核对后从教授库选择",409);
          pick(prior,"第 "+(i+1)+" 条");
          continue;
        }
        check(!byIdentity.has(key(p)), "第 "+(i+1)+" 条同校同名但邮箱不同，请先核实教授档案",409);
        if (contacted(p)) { skipped++; continue; }
        const id = randomUUID();
        additions.push({id,manual:p});
        const profile = {...p,id};
        byAddress.set(address,profile);
        byIdentity.set(key(p),true);
        pick(profile);
      }
    } else {
      for (const id of input.ids) pick(byId.get(id));
    }
    check(ids.size<=300,"该服务最多保存 300 位候选教授");
  }
  if (remove || added) await change(db,state,{actor:actorId,action:remove?"移出待发教授":"加入待发教授",reason:service.id}, s=>{
    for (const p of additions) s.people.set(p.id,p);
    s.choices.set(service.id,{...saved,ids:[...ids]});
  });
  return {added,created:additions.length,skipped};
}
