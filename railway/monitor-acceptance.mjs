import { profileRoles, profileAccess } from "../lib/profile/account-access.mjs";
import { testSubject } from "./sync-checks.mjs";

const minute = 60000;
export const trial = 48 * 60 * minute;

// Only explicitly classified operational cases reach non-admin accounts.
export const business = code => ["auth","inbox","sent","identity","drive","archive","binding","access","template","scope"].includes(code);

// Local admin membership is checked against the reviewed deployment roster.
// The caller's current TYAI grant, not a local supervisor flag, controls access.
export function reviewAdmins(accounts, expected) {
  const names = (expected || "").split(",").map(s=>s.toLowerCase().trim()).filter(Boolean);
  const active = accounts.filter(a=>profileAccess(a.role).role==="admin")
    .map(a=>a.username?.toLowerCase().trim());
  return { count:active.length, ok:names.length>0 && active.length===names.length &&
    new Set(active).size===active.length && new Set(names).size===names.length &&
    names.every(n=>active.includes(n)) && accounts.every(a=>profileRoles.includes(a.role)) };
}

// Never request a Drive scan, open originals, or manufacture a business event.
// Only return counters. Link a complete server copy to its active service.
export function samples(store, people, since, at) {
  const services = new Map(people.map(p=>[p.service,p.student]));
  const ctl = store.one("SELECT * FROM direct_control WHERE id=1");
  const writes = store.one("SELECT count(*) n FROM professor_targets WHERE enabled<>0").n;
  const result = { ready:!!(ctl?.ready && ctl.expanded && !ctl.stopped), writes, incoming:0, sent:0, linked:0,
    unlinked:0, officeErrors:0, latest:0 };
  if (!ctl) return result;
  const data = store.all(`SELECT m.id,m.subject,m.kind,m.notice,m.dir,m.service,b.student,
    EXISTS(SELECT 1 FROM sources s WHERE s.box=m.box AND s.msg=m.id AND s.uid>0) AS copied,
    EXISTS(SELECT 1 FROM links l WHERE l.msg=m.id) AS hasLinks,
    EXISTS(SELECT 1 FROM links l JOIN contacts c ON c.id=l.contact JOIN direct_jobs j ON j.contact=c.id
      WHERE l.msg=m.id AND c.student=b.student AND c.service=m.service AND j.state='done'
        AND j.issue IS NULL AND j.professor IS NOT NULL AND j.proof IS NOT NULL AND j.extracted>0 AND j.done>=j.extracted
        AND m.sender=b.address AND EXISTS(SELECT 1 FROM json_each(m.recipients) WHERE value=c.address)) AS linked,
    (SELECT max(j.done) FROM links l JOIN direct_jobs j ON j.contact=l.contact WHERE l.msg=m.id) AS finished
    FROM messages m JOIN boxes b ON b.id=m.box AND b.enabled=1
    WHERE m.id>? AND m.at BETWEEN ? AND ? AND m.partial=0 AND m.kind NOT IN ('pending','review')`,
    ctl.last_id, Math.max(ctl.since,since), at);
  for (const m of data) {
    if (!m.copied || !m.student || services.get(m.service)!==m.student || testSubject.test(m.subject)) continue;
    if (m.kind==="office" && m.hasLinks) result.officeErrors++;
    if (m.dir==="in" && m.notice && ["reply","office","other"].includes(m.kind)) result.incoming++;
    if (m.dir==="out" && m.kind==="sent") {
      result.sent++;
      if (m.linked && m.finished) {
        result.linked++;
        result.latest=Math.max(result.latest,m.finished);
      } else result.unlinked++;
    }
  }
  return result;
}

export function acceptance(meta, data, checks, baseline, read, at, unique, coverage) {
  const since=Math.max(meta.since,meta.directSince);
  const due=since+trial;
  const items=[];
  const add=(key,label,ok,detail)=>items.push({key,label,ok:!!ok,detail});
  add("window","连续静默观察",at>=due && coverage,at>=due && !coverage ? "采集记录不完整" : Math.min(2880,Math.floor((at-since)/minute))+" / 2880 分钟");
  const {review,board,flags}=data;
  add("roles","管理员名单与权限",review?.ok,review ? "启用管理员 "+review.count+" 人，"+(review.ok?"名单一致":"待核对") : "未取得名单");
  const active=checks.filter(c=>c.stage==="mail" && !["skip","off"].includes(c.state));
  const healthy=active.filter(c=>c.state==="ok" && c.incoming?.success>=since && c.outgoing?.success>=since);
  add("mail","收发检查与补拉",healthy.length>0 && healthy.length===active.length,
    healthy.length+" / "+active.length+" 个邮箱正常");
  const tasks=checks.filter(c=>c.stage==="task" && c.job && c.state!=="off");
  const good=tasks.filter(c=>c.state==="ok" && c.success>=since);
  add("jobs","定时任务心跳",good.length===tasks.length && ["mail","extract","directory"].every(k=>good.some(c=>c.job===k)),
    good.length+" / "+tasks.length+" 项正常");
  const audit=read("direct:check"), inv=read("inventory");
  let sample;
  try { sample=samples(data.store,data.people,since,at); } catch { /* Missing evidence must never unlock delivery. */ }
  const boardOK=board?.rows?.length>0 && !board.running && !board.error && board.writeDefault===false &&
    board.rows.length===data.people.length && board.rows.every(r=>r.enabled===false && !r.issue &&
      r.direct?.review===0 && r.direct?.n===r.direct?.synced &&
      data.people.some(p=>p.student===r.student && p.service===r.service &&
        (!p.mail || r.mail==="已启用"))) &&
    active.every(c=>board.rows.some(r=>r.student===c.student && r.mail==="已启用"));
  add("board","邮件准备看板",boardOK,boardOK?board.rows.length+" 份服务已比对":"待核对服务、邮箱及直连状态");
  add("excel","个人表自动写入已停用",flags.excel===false && flags.email===false && sample?.writes===0,
    sample?"开启写入 "+sample.writes+" 份":"缺少写入状态");
  add("in","真实收件与提醒",sample?.incoming>0,(sample?.incoming??0)+" 封已核对来源、归属及提醒标记");
  add("out","正式发件与教授关联",sample?.sent>0 && sample.sent===sample.linked,
    (sample?.linked??0)+" / "+(sample?.sent??0)+" 封已关联");
  add("direct","教授库回读与联系对账",flags.ai && flags.direct && sample?.ready && sample.linked>0 &&
    !sample.unlinked && !sample.officeErrors && audit.at>=sample.latest && audit.at>=since &&
    audit.at<=at && at-audit.at<=70*minute && audit.missing===0 && !audit.duplicate &&
    audit.verifiedSent>=sample.linked && audit.events>0 && audit.inconsistent===0,
    "复核发件 "+(audit.verifiedSent??0)+" 封，差异 "+((audit.missing||0)+(audit.inconsistent||0)+(sample?.officeErrors||0)));
  add("catalog","正式目录与来源行",baseline.hourly && baseline.approvedRoots>0 && inv.at>=since &&
    inv.at<=at && at-inv.at<=130*minute && inv.files>0 && inv.failed===0 && inv.sourceMatched===true,
    (inv.files??0)+" 份文件，"+(inv.sourceMatched?"来源行一致":"等待正式回读"));
  const drive=checks.filter(c=>c.stage==="drive" && !["off","skip"].includes(c.state));
  add("drive","Drive 建档与绑定",flags.drive && drive.length>0 && drive.every(c=>c.state==="ok"),
    drive.filter(c=>c.state==="ok").length+" / "+drive.length+" 份正常");
  const unresolved=checks.filter(c=>["delay","block","unknown"].includes(c.state) ||
    (c.state==="review" && c.stage!=="drive") ||
    (c.state==="wait" && ["extract","direct","identify","reconcile"].includes(c.stage)));
  add("queue","队列、事件去重及异常",unique && unresolved.length===0,
    unique?"待核对 "+unresolved.length+" 项":"存在重复事件");
  return { version:2, since, due, items, passed:items.every(i=>i.ok) };
}
