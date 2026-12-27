import type { Account, Catalog, Service } from "./model";
import { channelNames } from "./crm-orders";
import { bump, guard, meta, one, record, type Input } from "./store";
import { id, Problem, updateExceptions } from "./validation";

type Source = { no:string; name:string; partner:string|null; self:string|null; issue:string|null };
type Link = { sid:string; version:number|null; current:string; mode:string|null; sources:Source[] };
type Read = { links:Link[]; channels:Catalog[] };
type Change = { old?:Catalog; next:Catalog; orders:Set<string> };
type Decision = { link:Link; manual:boolean; target?:Catalog; issue:string };
const worker:Account = {id:"crm-channel-sync",name:"CRM 渠道同步",username:"crm-channel-sync",role:"system"};

// Only fetch channel fields. A service may be billed through more than one order.
const snapshotSql = `WITH sources AS (
  SELECT sid,jsonb_agg(jsonb_build_object('no',o.order_no,'name',trim(o.channel),
    'partner',o.channel_no,'self',o.acquisition_id,'issue',CASE
      WHEN o.order_status IN ('REFUNDED','CANCELLED') THEN '订单已退款或取消'
      ELSE o.channel_issue END) ORDER BY o.order_no) AS sources
    FROM crm.profile_sync_orders o CROSS JOIN LATERAL unnest(o.service_ids) sid GROUP BY sid
), linked AS (
  SELECT sid,s.version,coalesce(s.data::jsonb->>'channel','') AS current,s.data::jsonb->>'channelMode' AS mode,sources
  FROM sources LEFT JOIN services s ON s.id=sid
    AND s.data::jsonb->>'studentId'=s.student_id
    AND NOT EXISTS(SELECT 1 FROM deleted_services ds WHERE ds.service_id=s.id)
    AND NOT EXISTS(SELECT 1 FROM deleted_students dt WHERE dt.student_id=s.student_id)
)
SELECT jsonb_build_object('links',coalesce((SELECT jsonb_agg(linked ORDER BY sid) FROM linked),'[]'),
 'channels',coalesce((SELECT jsonb_agg(data::jsonb || jsonb_build_object('id',id,'version',version,'updatedAt',updated_at) ORDER BY id)
 FROM catalogs WHERE kind='channel'),'[]')) AS snapshot`;

const sourceKey = (s:Source) => s.self ? "self:"+s.self : s.partner ? "partner:"+s.partner : "";
const boundKey = (c:Catalog) => c.crmAcquisitionId ? "self:"+c.crmAcquisitionId : c.crmChannelNo ? "partner:"+c.crmChannelNo : "";
const normalize = (v:string) => v.trim().toLowerCase();
function display(s:Source) {
  return s.partner && Object.hasOwn(channelNames,s.name) ? channelNames[s.name] : s.name;
}

export function planChannels(input:Read, priorManual:Set<string>) {
  const changes = new Map<string,Change>(), decisions:Decision[] = [];
  const names = new Map<string,Set<string>>();
  const catalog = input.channels;
  for (const {sources} of input.links) for (const src of sources) {
    if (!src.name || src.issue || !sourceKey(src)) continue;
    const name = normalize(display(src));
    if (!names.has(name)) names.set(name,new Set());
    names.get(name)!.add(sourceKey(src));
  }
  for (const link of input.links) {
    const {sources,sid,current} = link, src = sources[0];
    const manual = link.mode === "manual" || (!link.mode && priorManual.has(sid));
    const decision:Decision = {link,manual,issue:""};
    decisions.push(decision);
    const issue = sources.find(s=>s.issue)?.issue;
    if (!link.version) decision.issue = "关联服务不可见";
    else if (issue) decision.issue = issue;
    else if (sources.some(s=>!s.name || !!s.partner === !!s.self)) decision.issue = "渠道来源缺失或不明确";
    else if (sources.some(s=>sourceKey(s)!==sourceKey(src) || s.name!==src.name)) decision.issue = "多笔订单的签约渠道不一致";
    if (decision.issue) continue;
    const key=sourceKey(src), name=display(src);
    const bound=catalog.filter(c=>boundKey(c)===key);
    const named=catalog.filter(c=>normalize(c.name)===normalize(name) && !c.deleted);
    const old=bound.find(c=>!c.deleted) ?? bound[0] ?? named[0];
    if (old && (!old.active || old.deleted)) { decision.issue="学管渠道已停用或删除"; continue; }
    if (!bound.length && catalog.some(c=>c.deleted && normalize(c.name)===normalize(name))) {
      decision.issue="学管渠道有删除记录"; continue;
    }
    // Preserve established short labels on first binding. Later CRM name changes follow the same stable ID.
    const rename = !!old?.crmSourceName && old.crmSourceName !== src.name && old.name !== name;
    if ((old && boundKey(old) && boundKey(old)!==key) || bound.filter(c=>!c.deleted).length>1 ||
        ((!bound.length || rename) && (names.get(normalize(name))!.size>1 || named.some(c=>c.id!==old?.id)))) {
      decision.issue="渠道同名或编号冲突"; continue;
    }
    if (rename && old && old.name!==display({...src,name:old.crmSourceName!}) && old.name!==old.crmSourceName) {
      decision.issue="学管渠道简称需核对"; continue;
    }
    let change=changes.get(key);
    if (!change && (!old || old.crmSourceName!==src.name || !boundKey(old))) {
      const next:Catalog = old ? bump(old) : {...meta(id("C")),kind:"channel",active:true,name,aliases:[]};
      if (rename) next.name=name;
      if (src.self) next.crmAcquisitionId=src.self;
      else next.crmChannelNo=src.partner!;
      next.crmSourceName=src.name;
      change={old,next,orders:new Set()};
      changes.set(key,change);
    }
    for (const s of sources) change?.orders.add(s.no);
    decision.target=change?.next ?? old;
    if (manual && decision.target?.id!==current) decision.issue="手动指定与 CRM 不一致";
  }
  return { decisions,changes };
}

async function read(db:D1Database) {
  const snapshot=await db.prepare(snapshotSql).first<Read>("snapshot");
  if (!snapshot) throw new Error("channel source unavailable");
  return snapshot;
}
async function prepare(db:D1Database, snapshot:Read) {
  // Respect changes made through both legacy editing routes before the mode flag existed.
  const legacy=await db.prepare(`SELECT DISTINCT entity_id FROM revisions
    WHERE entity='services' AND action IN ('修改签约机构','修改服务资料')
      AND before IS NOT NULL AND (before::jsonb->>'channel') IS DISTINCT FROM (after::jsonb->>'channel')`).all<{entity_id:string}>();
  return planChannels(snapshot,new Set(legacy.results.map(r=>r.entity_id)));
}
function snapshotGuard(db:D1Database, snapshot:Read) {
  return guard(db,`(${snapshotSql}) = ?::jsonb`,JSON.stringify(snapshot));
}
function changed(d:Decision) {
  return !d.issue && !d.manual && d.target && d.target.id!==d.link.current;
}
function writeService(db:D1Database, actor:Account, old:Service, d:Decision, mode:"manual"|"auto", action:string) {
  if (old.version!==d.link.version) throw new Problem(409,"服务已变更，请刷新后重试");
  const next=bump(old);
  next.channelMode=mode;
  if (mode==="auto" && d.target) {
    next.channel=d.target.id;
    updateExceptions(next,{channel:next.channel});
  }
  const orders=d.link.sources.map(s=>s.no).join("、");
  return record(db,"services",old,next,actor,action+" · "+orders,old.studentId,old.id);
}

export async function reconcileChannels(db:D1Database, apply=false, previous="") {
  const snapshot=await read(db);
  const fingerprint=JSON.stringify(snapshot);
  if (previous===fingerprint) return {fingerprint};
  const {decisions,changes}=await prepare(db,snapshot);
  const edits=decisions.filter(changed), review=decisions.filter(d=>d.issue);
  const summary={
    linkedOrders:new Set(snapshot.links.flatMap(l=>l.sources.map(s=>s.no))).size,
    services:decisions.length,matched:decisions.length-edits.length-review.length,correctable:edits.length,
    review:review.length,manual:decisions.filter(d=>d.manual).length,
    fillBlank:edits.filter(d=>!d.link.current).length,replace:edits.filter(d=>d.link.current).length,
    newChannels:[...changes.values()].filter(c=>!c.old).length,
    renamed:[...changes.values()].filter(c=>c.old && c.old.name!==c.next.name).length,
    catalogChanges:changes.size,
    reasons:review.reduce<Record<string,number>>((acc,d)=>{acc[d.issue]=(acc[d.issue]??0)+1;return acc;},{}),
  };
  if (apply && (changes.size || edits.length)) {
    const sql=[snapshotGuard(db,snapshot)];
    for (const {old,next,orders} of changes.values()) {
      const action=!old?"新增渠道":old.name!==next.name?"更新渠道名称":"绑定渠道来源";
      sql.push(...record(db,"catalogs",old??null,next,worker,"CRM "+action+" · "+[...orders].join("、")));
    }
    for (const d of edits) {
      const old=await one<Service>(db,"services",d.link.sid);
      const prior=snapshot.channels.find(c=>c.id===old.channel)?.name ?? "待补";
      sql.push(...writeService(db,worker,old,d,"auto","同步签约渠道 · "+prior+" → "+d.target!.name));
    }
    await db.batch(sql);
  }
  return {fingerprint,summary};
}

export async function channelStates(db:D1Database) {
  const {decisions}=await prepare(db,await read(db));
  return Object.fromEntries(decisions.map(d=>[d.link.sid,{
    manual:d.manual,issue:d.issue,target:d.target?.name,version:d.link.version,
    pending:!!changed(d),
  }]));
}

export async function setChannelMode(db:D1Database, actor:Account, no:string, input:Input) {
  const snapshot=await read(db);
  const {decisions,changes}=await prepare(db,snapshot);
  const d=decisions.find(row=>row.link.sid===input.serviceId && row.link.sources.some(s=>s.no===no));
  if (!d || d.link.version!==input.expectedVersion || !d.link.version)
    throw new Problem(409,"服务已变化，请刷新订单");
  const mode=input.mode;
  if (mode!=="auto" && mode!=="manual") throw new Problem(422,"请选择同步方式");
  if (mode==="auto" && (!d.target || d.target.name!==input.target || changes.has(sourceKey(d.link.sources[0]))))
    throw new Problem(409,"请先核对 CRM 渠道，待名册同步后刷新重试");
  const service=await one<Service>(db,"services",d.link.sid);
  const sql=[snapshotGuard(db,snapshot),...writeService(db,actor,service,d,mode,mode==="auto"?"恢复渠道自动同步":"手动指定签约渠道")];
  return {sql,result:{id:service.id,serviceId:service.id}};
}
