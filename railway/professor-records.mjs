import { compact, digest } from "./professor-ai.mjs";
import { keywordsOf } from "./professor-keywords.mjs";
import { emailHeaders, openTable } from "./professor-sheet.mjs";

export const states = ["可联系", "待核实", "暂停联系", "停止联系"];
export const fields = [
  "school",
  "faculty",
  "major",
  "name",
  "title",
  "email",
  "labName",
  "lab",
  "field",
  "keywords",
  "intro",
  "note",
  "status",
  "batch",
  "until",
  "reference",
];
const alias = {
  school: ["学校", "学校名称", "大学名", "大学名称"],
  faculty: ["所属学院", "所属研究科", "研究科", "研究科/学部"],
  name: ["教授姓名", "教授名", "导师姓名"],
  lab: ["研究室官网", "研究室网址", "研究室主页"],
  reply: ["教授回信", "教授回复", "回信内容"],
  note: ["备注", "备注说明"],
  email: emailHeaders,
};
const automatic =
  /自动(回[复覆信]|应答)|自動(返信|応答)|不在通知|退信|投递失败|delivery (?:status|failed)|out of (?:the )?office|auto(?:matic)?[- ]?reply|事务室|事務局|回复人不明|身份不明|待确认/i;
const noReply =
  /^(?:无|暂无|未|还未|尚未|没有|無|なし|等待|待|暂未|未收到|未有|尚无|已发|已联系|已送信|送信済み|[\/—–-]+)(?:教授)?(?:回[复覆信]|返信|邮件|发出|送)?[。！.! ]*$/;
const test = /(?:^|[\s【[(（:：])test(?:$|[\s】\])）:：])|测试(?:数据|记录|邮件|专用|用例)|^测试$/i;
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
export function web(raw) {
  try {
    const u = new URL(raw);
    if (
      !["https:", "http:"].includes(u.protocol) ||
      u.username ||
      u.password ||
      !u.hostname.includes(".") ||
      u.port
    )
      return "";
    u.search = "";
    u.hash = "";
    return u.href;
  } catch {
    return "";
  }
}
const labKey = (s) =>
  web(s)
    .replace(/^https?:\/\//, "")
    .replace(/\/$/, "");
const same = (a, b) => compact(a) === compact(b);
const key = (v) => [compact(v.school), compact(v.name)].join("|");

function history(reply, note, retirement) {
  // Persist only the evidence flags and the timestamp of a known export marker, never the text.
  const parts = reply.split(/(?=【回信 [^】]+】)/);
  let last = null,
    replied = false;
  for (const part of parts) {
    const text = part.replace(/^【回信 [^】]+】/, "").trim();
    if (
      !text ||
      automatic.test(text) ||
      noReply.test(compact(text)) ||
      /^(?:已发送|已发邮件|未回复|暂无回复|没有回信|未回信|未收到|未联系|催信|已催|已读未回|未回|待回复|未发|无回复|未回覆|回复待确认)/.test(
        text,
      )
    )
      continue;
    replied = true;
    const m = /^【回信 (\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) #\d+】/.exec(part);
    if (m) {
      const at = Date.parse(m[1] + "T" + m[2] + "+09:00");
      if (Number.isFinite(at) && at <= Date.now()) last = Math.max(last || 0, at);
    }
  }
  const sent =
    /(?:^|[，、。；\s])(?:已联系(?:教授)?|已(?:经)?发(?:送)?(?:邮件|套磁信|催信)|已发信|送信済み)(?:$|[，、。；\s])/.test(
      note + " " + reply,
    );
  const state = [retirement, note, reply].join("\n");
  let restriction = "";
  if (
    /即将退休|将退休|拟退休|快退休|退休予定|退職予定|退官予定|退休时间|将于.{0,15}退休|未确认退休/.test(state)
  )
    restriction = "待核实";
  else if (
    /已(?:经)?退休|已退职|已退官|永久停招|长期不再接收|今後.{0,10}受け入れません|退職しました|退官しました/.test(
      state,
    ) ||
    /^退休$/.test(retirement)
  )
    restriction = "停止联系";
  else if (/名额已满|暂停招生|本期停招|本年度不招生|定員に達/.test(state)) restriction = "暂停联系";
  return { contacted: sent || replied, replied, last, restriction };
}

// Only the preview needs layout evidence. Never propagate a value into records.
function schoolLayout(sheet, column, records) {
  const range = new RegExp("^" + column + "(\\d+):" + column + "(\\d+)$");
  const spans = [];
  for (const ref of sheet.merges) {
    const parts = range.exec(ref);
    if (!parts) continue;
    const lo = Number(parts[1]), hi = Number(parts[2]);
    if (lo >= 3 && hi > lo && hi <= 1048576) spans.push({lo, hi});
  }
  spans.sort((a, b) => a.lo - b.lo);
  const byNumber = new Map(records.map(r => [r.row, r]));
  const blocked = (n) => {
    const row = sheet.rows.get(n);
    return !row || row.hidden || !!row.cells[column]?.formula;
  };
  const layout = new Map();
  let index = 0, current, end = 0;
  for (const n of [...byNumber.keys()].sort((a, b) => a - b)) {
    while (index < spans.length && spans[index].lo <= n) {
      const s = spans[index++];
      current = s.lo > end ? s : null;
      end = Math.max(end, s.hi);
    }
    if (blocked(n) || (!current && n <= end)) {
      layout.set(n, {blocked: true});
      continue;
    }
    const item = {};
    if (current && n <= current.hi) {
      const {lo,hi} = current;
      const anchor = sheet.rows.get(lo)?.cells[column]?.value;
      if (blocked(lo) || !anchor || test.test(String(anchor)) ||
          (n !== lo && byNumber.get(n).school)) item.blocked = true;
      else item.merge = [lo, hi, String(anchor)];
    }
    if (!byNumber.get(n).school && !item.blocked) {
      for (const dir of [-1,1]) {
        // Stop at a gap or an excluded row, never cross a different section.
        for (let d=1; d<=40; d++) {
          const pos = n + d*dir, neighbor = byNumber.get(pos);
          if (!neighbor || blocked(pos)) break;
          if (neighbor.school) {
            item[dir < 0 ? "above" : "below"] = [pos,neighbor.school];
            break;
          }
        }
      }
    }
    if (Object.keys(item).length) layout.set(n,item);
  }
  return layout;
}

export async function parseProgressBook(buffer, { reviewContext = false } = {}) {
  const sheet = await openTable(buffer, true);
  const mapping = {};
  for (const [col, c] of Object.entries(sheet.rows.get(2)?.cells || {})) {
    const field = Object.keys(alias).find((k) => alias[k].includes(compact(c.value)));
    if (!field) continue;
    if (mapping[field] || c.formula) throw new Error("Excel 表头冲突或公式未核实");
    mapping[field] = col;
  }
  const missing = Object.keys(alias)
    .filter((k) => !mapping[k])
    .map((k) => alias[k][0]);
  if (!mapping.name || !mapping.school || (!mapping.reply && !mapping.lab && !mapping.faculty))
    throw new Error("Excel 缺少必要表头");
  const records = [];
  let excluded = 0,
    invalid = 0;
  for (const { n, cells } of sheet.rows.values()) {
    if (n < 3) continue;
    const value = (col) => (cells[col]?.formula ? "" : String(cells[col]?.value || "").trim());
    const get = (k) => value(mapping[k]);
    const name = get("name"),
      school = get("school"),
      note = get("note"),
      reply = get("reply");
    if (test.test(note) || test.test(name) || test.test(school)) {
      excluded++;
      continue;
    }
    if (
      !name ||
      name.length > 150 ||
      /[<>@\r\n]/.test(name) ||
      /^(?:教授姓名|未定|待定|无|暂无|[-—/]+)$/.test(name)
    ) {
      if (name || school || reply || get("email")) invalid++;
      continue;
    }
    const email = emailOf(get("email"));
    const lab = web(sheet.hyperlink(mapping.lab + n) || get("lab"));
    const faculty = get("faculty").slice(0, 400);
    const retirement = /退[休职職官]/.test(sheet.rows.get(2)?.cells.A?.value || "") ? value("A") : "";
    const flags = history(reply, note, retirement);
    const hash = digest([name, school, faculty, get("email"), get("lab"), lab, retirement, reply, note]);
    records.push({
      row: n,
      hash,
      name,
      school: school.slice(0, 300),
      faculty,
      email,
      lab,
      invalidEmail: !!get("email") && !email,
      ...flags,
    });
  }
  const book = { sheet: sheet.sheetName, records, missing, excluded, invalid };
  if (reviewContext) book.layout = schoolLayout(sheet, mapping.school, records);
  return book;
}

// An address never overrides conflicting names or appointments. A lab URL only
// identifies a person in combination with school and name.
export function identify(row, candidates) {
  const names = candidates.filter((p) => same(row.name, p.name));
  const nonPersonal = shared(row.email) || row.invalidEmail;
  const byEmail = row.email ? candidates.filter((p) => p.email === row.email && !p.invalidEmail) : [];
  const school = names.filter((p) => row.school && same(row.school, p.school));
  const conflict =
    nonPersonal ||
    !row.school ||
    byEmail.some((p) => key(p) !== key(row)) ||
    school.some((p) => p.email && row.email && p.email !== row.email);
  if (!conflict) {
    const match = school.filter(
      (p) =>
        !shared(p.email) &&
        !p.invalidEmail &&
        ((row.email && p.email === row.email) ||
          (row.lab && labKey(p.lab) === labKey(row.lab) && (!p.email || !row.email))),
    );
    const ids = [...new Set(match.map((p) => p.professor))];
    if (ids.length === 1) return { id: ids[0] };
  }
  return { ambiguous: !!(conflict || names.length || byEmail.length || (!row.lab && !row.email)) };
}

export function associate(rows, previous, known, createId) {
  const unused = new Set(previous);
  const result = [];
  // Match exact content first, then only an unambiguous, stable identity in the same file.
  const matched = new Map();
  for (const row of rows) {
    const old = [...unused].find((s) => s.hash === row.hash);
    if (old) {
      matched.set(row, old);
      unused.delete(old);
    }
  }
  for (const row of rows) {
    if (matched.has(row)) continue;
    const possible = [...unused].filter(
      (s) =>
        key(s) === key(row) &&
        (!s.email || !row.email || s.email === row.email) &&
        (!s.lab || !row.lab || labKey(s.lab) === labKey(row.lab)),
    );
    if (possible.length === 1 && rows.filter((r) => key(r) === key(row) && !matched.has(r)).length === 1) {
      matched.set(row, possible[0]);
      unused.delete(possible[0]);
    }
  }
  const byName = new Map(),
    byAddress = new Map();
  function index(s) {
    const name = compact(s.name);
    if (!byName.has(name)) byName.set(name, []);
    byName.get(name).push(s);
    if (s.email) {
      if (!byAddress.has(s.email)) byAddress.set(s.email, []);
      byAddress.get(s.email).push(s);
    }
  }
  known.forEach(index);
  matched.forEach(index);
  for (const row of rows) {
    const old = matched.get(row);
    const relevant = new Set([...(byName.get(compact(row.name)) || []), ...(byAddress.get(row.email) || [])]);
    const match = identify(
      row,
      [...relevant].filter((s) => s.id !== old?.id),
    );
    const professor = old?.professor || match.id || createId();
    const s = {
      ...row,
      professor,
      id: old?.id || createId(),
      ambiguous: !!row.ambiguous || (old?.ambiguous ?? !!match.ambiguous),
      promise: old?.promise ?? null,
    };
    result.push(s);
    index(s);
  }
  return result;
}

export function summarize(person, sources, mail, today = new Date().toISOString().slice(0, 10)) {
  const edits = person.edits || {};
  const active = sources.filter((s) => !s.removed);
  const profile = { id: person.id };
  for (const k of fields) profile[k] = edits[k] ?? active.find((s) => s[k])?.[k] ?? "";
  const preferred=person.addressName;
  if(preferred && !Object.hasOwn(edits,"name") && active.some(s=>s.name===preferred.raw))
    profile.name=preferred.value;
  if (!profile.school) profile.school = active.find(s => s.schoolAnchor)?.schoolAnchor[2] || "";
  // Supplemental data never replaces a newer Drive value or an administrator edit.
  const review = person.academicReview;
  if (review) {
    for (const k of ["major","title","labName","lab","field","keywords","reference","faculty"])
      if (!profile[k] && !Object.hasOwn(edits,k) && review.values[k]) profile[k]=review.values[k];
  }
  for (const [k,v] of Object.entries({...person.mailIdentity,...person.mailFields}))
    if(fields.includes(k)&&!profile[k]&&!Object.hasOwn(edits,k))profile[k]=v;
  profile.keywords = keywordsOf(profile.keywords);
  const evidence = new Set(),
    replies = new Set(),
    offers = new Set(),
    messages = new Map();
  let reviewed = false,
    last = null,
    first = null;
  const at = (time) => {
    if (!time) return;
    last = Math.max(last || time, time);
    first = Math.min(first || time, time);
  };
  for (const s of active) {
    if (s.historical) {
      // The source preserves the evidence, but no identified student can be counted yet.
      at(s.last);
      continue;
    }
    if (s.contacted) evidence.add(s.student);
    if (s.replied) replies.add(s.student);
    if (s.promise != null) reviewed = true;
    if (s.promise) offers.add(s.student);
    at(s.last);
    for (const m of mail.get(s.id) || []) {
      evidence.add(s.student);
      if (m.kind === "reply") replies.add(s.student);
      messages.set(m.id, m.kind);
      at(m.at);
    }
  }
  for(const m of person.mailEvents||[]){
    messages.set(m.msg,m.kind);
    if(m.kind!=="bounce")evidence.add(m.student);
    if(m.kind==="reply")replies.add(m.student);
    at(m.at);
  }
  const checks = active.filter(s=>s.reviewDate).sort((a,b)=>b.reviewDate.localeCompare(a.reviewDate));
  const checked=checks[0];
  const reviewDate=[person.reviewDate, checked?.reviewDate,review?.date].filter(Boolean).sort().at(-1);
  if(reviewDate){
    profile.reviewDate=reviewDate;
    if(review?.date===reviewDate && (!person.reviewDate || person.reviewDate<reviewDate)) {
      profile.reviewBasis=review.url ? (Object.keys(review.source).length ? "校方页面及原表核对" : "校方页面核对") : "申请校原表核对";
      if(review.url)profile.reviewUrl=review.url;
    } else if(checked?.reviewDate===reviewDate && (!person.reviewDate||person.reviewDate<reviewDate)) {
      profile.reviewBasis=checked.reviewUrl?"校方资料核对":"历史表资料核对";
      if(checked.reviewUrl)profile.reviewUrl=checked.reviewUrl;
    } else profile.reviewBasis="管理员修改";
  }
  const restrictions = active.map((s) => s.restriction).filter(Boolean);
  const verified = person.verified === true;
  const blocked =
    !profile.name || !profile.school || (active.length ? active.every((s) => s.unavailable) : !person.mailFields || !verified);
  const auto = restrictions.includes("停止联系")
    ? "停止联系"
    : restrictions.includes("待核实") ||
        (!verified &&
          (active.some((s) => s.ambiguous || s.invalidEmail || shared(s.email)) ||
            (!profile.email && !profile.lab)))
      ? "待核实"
      : restrictions.includes("暂停联系")
        ? "暂停联系"
        : "可联系";
  profile.status = edits.status || auto;
  if (
    (blocked && !["停止联系","暂停联系"].includes(profile.status)) ||
    (profile.status === "暂停联系" && profile.until && profile.until <= today) ||
    (profile.status === "可联系" && !verified && auto !== "可联系")
  )
    profile.status = "待核实";
  const counts = [...messages.values()];
  return {
    profile: {
      ...profile,
      ...(person.manual && { manual: true }),
      contacts: evidence.size,
      replies: replies.size,
      rate: evidence.size ? replies.size / evidence.size : null,
      offers: reviewed ? offers.size : null,
      last,
      first,
      mailSource: !!person.mailFields,
      bounceCount: counts.filter(x=>x==="bounce").length,
      sentCount: counts.filter((x) => x === "sent").length || null,
      replyCount: counts.filter((x) => x === "reply").length || null,
      sourceCount: active.reduce((n,s)=>n+1+(s.copies?.length||0),0),
      verifiedAt: person.verifiedAt || null,
      researchAt: person.researchAt || null,
    },
    contacted: evidence,
  };
}

export function rank(list, service, words, saved) {
  const terms = [
    ...new Set(
      [service.major, service.keywords, service.researchKeywords, words]
        .flat()
        .filter((x) => typeof x === "string")
        .flatMap((x) => x.split(/[\s,，、;；|/·]+/))
        .map(compact)
        .filter(Boolean),
    ),
  ].slice(0, 32);
  const batch = (service.targets || []).join("、") || "目标";
  const candidates = [],
    contacted = [],
    favorites = [];
  for (const { profile: p, contacted: students } of list) {
    const picked = saved.includes(p.id),
      prior = students.has(service.student);
    const strong = compact([p.keywords, p.field, p.major].join(" "));
    const weak = compact([p.intro, p.labName].join(" "));
    const hits = terms.filter((t) => strong.includes(t) || weak.includes(t));
    const score = hits.reduce((n, t) => n + (strong.includes(t) ? 2 : 1), 0);
    const reason = [
      hits.length ? "方向匹配 · " + hits.join("、") : "研究方向需人工核对",
      p.contacts ? "联系 " + p.contacts + " 人，回复 " + p.replies + " 人" : "历史资料不足",
      p.offers === null ? "内诺未知" : "已确认内诺 " + p.offers + " 人",
      prior ? "该生已联系" : p.status === "可联系" ? batch + "批次招生情况待确认" : p.status,
    ].join("。");
    const row = { ...p, score, reason, picked, prior };
    if (picked) favorites.push(row);
    if (prior) contacted.push(row);
    else if (p.status === "可联系" && (!terms.length || score)) candidates.push(row);
  }
  candidates.sort(
    (a, b) =>
      b.score - a.score ||
      b.replies - a.replies ||
      (b.offers ?? -1) - (a.offers ?? -1) ||
      b.contacts - a.contacts ||
      a.name.localeCompare(b.name, "zh"),
  );
  return { candidates, contacted, favorites, terms };
}
