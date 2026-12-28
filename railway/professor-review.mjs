import { brotliDecompressSync } from "node:zlib";
import { keywordsOf } from "./professor-keywords.mjs";
import { randomUUID } from "node:crypto";
import { compact, digest } from "./professor-ai.mjs";
import { summarize, web } from "./professor-records.mjs";
import { change } from "./professor-store.mjs";

// One offline, administrator-requested review. Never send profile data to a network service.
const keys = ["major", "field", "keywords", "labName", "reference", "lab", "title"];
const institution = (s) => compact(s).replace(/^国立大学法人|^学校法人|^公立大学法人/, "");
const nameKey = (s) =>
  compact(s)
    .replace(/\([a-z .,/-]+\)$/i, "")
    .replace(/[・·]/g, "")
    .replaceAll("髙", "高")
    .replaceAll("﨑", "崎");
const site = (s) => {
  if (!web(s)) return "";
  const host = new URL(s).hostname;
  return host.match(/(?:^|\.)([a-z0-9-]+\.ac\.jp)$/)?.[1] || "";
};
const valid = (k, s) =>
  typeof s === "string" &&
  s === s.trim() &&
  s.length > 0 &&
  s.length <= 390 &&
  !/[\u0000-\u001f<>@]|^(?:未查得|待补充|未知|なし|不明|无|未確認|待核实|未定|暂无|該当なし|n\/a)$/i.test(
    s,
  ) &&
  (k === "lab" || k === "reference"
    ? /^https?:\/\/\S+$/i.test(s) && !!site(s)
    : /\p{L}/u.test(s) && !/https?:|未核实|待确认|未查|待核|暂无|不详|^\s*[=+]/i.test(s));
const add = (map, k, v) => {
  if (!map.has(k)) map.set(k, []);
  map.get(k).push(v);
};
const majorRE = /^[\p{L}0-9・ー&]{2,38}(?:専攻|专攻)$/u;
const labRE = /^[\p{L}0-9・ー& ｰ\-]{1,45}(?:研究室|实验室|実験室)$/u;
// Retain exact, standalone names of disciplines actually listed in the source.
// Never classify by substring, infer a major from a faculty, or turn a keyword sentence into a field.
const disciplines = new Set(
  (
    "人工知能 人工智能 情報工学 信息工程 情報科学 信息科学 计算机科学 コンピュータ科学 ソフトウェア工学 软件工程 " +
    "画像処理 图像处理 機械学習 机器学习 深層学習 深度学习 データサイエンス 数据科学 自然言語処理 自然语言处理 " +
    "计算机视觉 コンピュータビジョン ロボット工学 机器人工程 情報セキュリティ 信息安全 信号処理 信号处理 " +
    "教育工学 教育技术学 情報学 信息学 数学 統計学 统计学 数理科学 应用数学 応用数学 " +
    "経済学 经济学 経営学 经营学 商学 会計学 会计学 金融学 経営戦略 企业管理 マーケティング 市场营销 " +
    "社会学 政治学 国際関係論 国际关系 法学 憲法 民法 刑法 国際法 国际法 行政法 商法 文化人類学 文化人类学 " +
    "地理学 人文地理学 歴史学 历史学 哲学 倫理学 伦理学 宗教学 美学 美術史 美术史 " +
    "日本語教育 日本語教育学 日语教育 日本語学 日语学 日本文学 中国文学 比較文学 比较文学 言語学 语言学 " +
    "社会言語学 社会语言学 言語教育 语言教育 英語教育 英语教育 教育学 教育社会学 教育心理学 心理学 認知科学 认知科学 " +
    "臨床心理学 临床心理学 発達心理学 发展心理学 社会心理学 福祉社会学 社会福祉学 社会福利学 " +
    "物理学 物性物理学 量子物理学 物理化学 有機化学 有机化学 無機化学 无机化学 分析化学 応用化学 应用化学 " +
    "高分子化学 材料科学 材料工学 材料工程 化学工学 化学工程 化学 生物学 生命科学 生化学 生物化学 分子生物学 " +
    "微生物学 生態学 生态学 環境科学 环境科学 環境工学 环境工程 農学 农学 農業経済学 农业经济学 食品科学 " +
    "機械工学 机械工程 電気工学 电气工程 電子工学 电子工程 通信工学 通信工程 電力工学 電子情報工学 制御工学 控制工程 " +
    "流体力学 熱工学 热工学 土木工学 土木工程 建築学 建筑学 都市計画 城市规划 建築計画 建筑设计 " +
    "デザイン学 设计学 工業デザイン 工业设计 観光学 旅游学 医学 看護学 护理学 薬学 药学 免疫学 神経科学 神经科学 " +
    "公衆衛生学 公共卫生学 疫学 流行病学 栄養学 营养学 医用工学 生物医学工程 リハビリテーション医学 スポーツ科学 体育学"
  ).split(" "),
);
const extraKey = new Map([
  ["研究室名称", "labName"],
  ["研究室名", "labName"],
  ["实验室名称", "labName"],
  ["研究室名字", "labName"],
  ["研究领域", "field"],
  ["研究分野", "field"],
  ["専門分野", "field"],
  ["研究領域", "field"],
  ["大学院専攻", "major"],
  ["所属専攻", "major"],
  ["所属专攻", "major"],
  ["専攻名", "major"],
  ["专攻名称", "major"],
  ["教授个人主页", "reference"],
  ["教授介绍链接", "reference"],
  ["教員紹介url", "reference"],
  ["研究室主页", "lab"],
  ["研究室官网", "lab"],
  ["研究室url", "lab"],
  ["研究室ホームページ", "lab"],
]);
function localFacts(src, profile) {
  const facts = {},
    proof = {};
  const candidates = new Map();
  function offer(k, v, s, kind) {
    if (!profile[k] && valid(k, v)) add(candidates, k, [v, s.id, kind]);
  }
  for (const s of src) {
    for (const x of s.extra || []) {
      const k = extraKey.get(compact(x.label).replace(/[:：]$/, "")),
        v = String(x.value || "").trim();
      if (!k || !v) continue;
      if (k === "major" && !majorRE.test(v)) continue;
      if (k === "labName" && !labRE.test(v)) continue;
      if (k === "field" && (v.length > 110 || /[。！？!?]|申请|联系|要求|出愿|学生|先生|http/i.test(v)))
        continue;
      if (
        ["reference", "lab"].includes(k) &&
        (!site(v) ||
          !new RegExp("(?:@|\\.)" + site(v).replaceAll(".", "\\.") + "$", "i").test(profile.email) ||
          v === profile[k === "lab" ? "reference" : "lab"] ||
          new URL(v).pathname === "/")
      )
        continue;
      offer(k, v, s, "column");
    }
    for (const part of (s.faculty || "").split(/[／/、,，;；\s]|研究科|学府|学院/)) {
      if (majorRE.test(part) && !/研究科|学部|方向|不明|待定/.test(part)) offer("major", part, s, "faculty");
    }
    for (const part of (s.major || "").split(/[／/、,，;；]/)) {
      if (labRE.test(part.trim())) offer("labName", part.trim(), s, "major");
    }
  }
  if (!profile.field && !candidates.has("field") && !profile.manual) {
    const s = src.find((z) => z.keywords && z.keywords === profile.keywords);
    if (s) {
      const words = [
        ...new Set(
          s.keywords
            .split(/[、,，;；／/|｜\n]/)
            .map((x) => x.trim())
            .filter((x) => disciplines.has(x)),
        ),
      ];
      if (words.length && words.length <= 5) offer("field", words.join("、"), s, "keywords");
    }
  }
  for (const [k, items] of candidates)
    if (new Set(items.map((item) => compact(item[0]))).size === 1) {
      facts[k] = items[0][0];
      proof[k] = items[0].slice(1);
    }
  return { facts, proof };
}

export function prepareReview(state, records, day) {
  const idx = new Map(),
    byPerson = new Map(),
    names = new Map(),
    changes = new Map();
  const stats = {
    total: 0,
    checked: 0,
    official: 0,
    officialUpdates: 0,
    internalOnly: 0,
    updated: 0,
    unchanged: 0,
    fields: {},
    officialFields: {},
    missing: {},
    after: {},
    conflicts: 0,
    skipped: 0,
  };
  for (const r of records) {
    const { school, name, url, values } = r;
    if (
      !Array.isArray(school) ||
      !school.length ||
      !school.every((s) => typeof s === "string" && s.length <= 85 && s) ||
      typeof name !== "string" ||
      nameKey(name).length < 2 ||
      !valid("reference", url) ||
      !values ||
      !Object.keys(values).every((k) => keys.includes(k) && valid(k, values[k]))
    )
      throw Error("record");
    for (const alias of new Set(school.map(institution))) add(idx, alias + "|" + nameKey(name), r);
  }
  for (const s of state.sources.values()) if (!s.removed && s.catalog) add(byPerson, s.professor, s);
  for (const [id, person] of state.people) {
    const src = byPerson.get(id);
    if (!src || person.manual || person.merged) continue;
    src.sort(
      (a, b) =>
        b.modified.localeCompare(a.modified) ||
        a.file.localeCompare(b.file) ||
        a.sheet.localeCompare(b.sheet) ||
        a.row - b.row,
    );
    add(names, institution(src[0].school) + "|" + nameKey(src[0].name), id);
  }
  for (const [id, person] of state.people) {
    const src = byPerson.get(id);
    if (
      !src ||
      person.merged ||
      person.manual ||
      person.academicReview ||
      src.some((s) => s.unavailable || state.files.get(s.file)?.issue) ||
      ["name", "school", "email"].some((k) => person.edits?.[k]) ||
      src.some((s) => ["school", "name", "email"].some((k) => compact(s[k]) !== compact(src[0][k])))
    ) {
      stats.skipped++;
      continue;
    }
    const p = summarize(person, src, new Map(), day).profile;
    const key = institution(p.school) + "|" + nameKey(p.name);
    stats.total++;
    const addresses = new Set(src.flatMap((s) => [s.reference, s.lab, s.reviewUrl]).filter(Boolean));
    const official = (idx.get(key) || []).filter((r) => {
      const d = site(r.url);
      const linked = addresses.has(r.url) || addresses.has(r.values.reference) || addresses.has(r.values.lab);
      const mail = p.email.toLowerCase();
      const sameCampus =
        mail.endsWith("@" + d) || mail.endsWith("." + d) || [...addresses].some((x) => site(x) === d);
      return linked || (names.get(key)?.length === 1 && sameCampus && nameKey(p.name).length >= 3);
    });
    const { facts, proof } = localFacts(src, p);
    const used = {},
      added = {},
      support = {};
    for (const k of keys) {
      if (p[k]) continue;
      stats.missing[k] = (stats.missing[k] || 0) + 1;
      if (Object.hasOwn(person.edits || {}, k)) continue;
      const options = official.filter((r) => r.values[k]);
      const conflict = new Set(options.map((r) => compact(r.values[k]))).size > 1;
      if (conflict) {
        stats.conflicts++;
        continue;
      }
      const raw = options[0]?.values[k] || facts[k];
      const v = k==="keywords" ? keywordsOf(raw) : raw;
      if (
        !v ||
        (k === "lab" && (v === p.reference || v === added.reference || !p.email)) ||
        (k === "reference" && v === p.lab)
      )
        continue;
      added[k] = v;
      if (options.length) {
        used[k] = options[0].url;
        stats.officialFields[k] = (stats.officialFields[k] || 0) + 1;
      } else support[k] = proof[k];
      stats.fields[k] = (stats.fields[k] || 0) + 1;
    }
    const n = Object.keys(added).length;
    if (!n && !official.length) continue;
    if (official.length) stats.official++;
    if (n) stats.updated++;
    else stats.unchanged++;
    if (Object.keys(used).length) stats.officialUpdates++;
    if (!official.length) stats.internalOnly++;
    stats.checked++;
    const review = {
      date: day,
      values: added,
      web: used,
      source: support,
      url: Object.values(used)[0] || official[0]?.url || "",
    };
    const revised = { ...person, academicReview: review };
    const after = summarize(revised, src, new Map(), day).profile;
    if (
      after.status !== p.status ||
      after.email !== p.email ||
      after.name !== p.name ||
      after.school !== p.school ||
      after.reviewDate !== day ||
      Object.entries(added).some(([k, v]) => after[k] !== v || p[k])
    )
      throw Error("guard");
    changes.set(id, revised);
  }
  for (const k of keys) stats.after[k] = (stats.missing[k] || 0) - (stats.fields[k] || 0);
  return { changes, stats };
}

export function unpackReview(env) {
  const n = Number(env.PROFESSOR_REVIEW_PARTS);
  if (!Number.isInteger(n) || n < 1 || n > 50) throw Error("parts");
  const payload = Array.from({ length: n }, (_, i) => env["PROFESSOR_REVIEW_DATA_" + i] || "").join("");
  if (!/^[a-zA-Z0-9+/=]{1,1000000}$/.test(payload) || digest(payload) !== env.PROFESSOR_REVIEW_ONCE)
    throw Error("digest");
  const data = JSON.parse(
    brotliDecompressSync(Buffer.from(payload, "base64"), { maxOutputLength: 6000000 }).toString(),
  );
  if (!Array.isArray(data.records) || data.records.length > 15000 || data.date !== "2026-12-28")
    throw Error("date");
  return data;
}

export async function runReview(db, state, env, log, now = Date.now()) {
  const version = env.PROFESSOR_REVIEW_ONCE;
  if (!version || !/^[a-f0-9]{64}$/.test(version)) return;
  const receipt = "catalog:academic:" + version;
  const prior = await db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(receipt).first();
  if (prior) {
    log("review-existing", JSON.parse(prior.data));
    return;
  }
  const { date, records } = unpackReview(env);
  if (new Date(now + 8 * 3600000).toISOString().slice(0, 10) !== date) throw Error("expired");
  const { changes, stats } = prepareReview(state, records, date);
  const summary = { version: version.slice(0, 12), date, records: records.length, ...stats };
  const approval = digest([
    version,
    [...changes].map(([id, p]) => [id, p.academicReview]).sort(([a], [b]) => a.localeCompare(b)),
  ]);
  if (!changes.size || env.PROFESSOR_REVIEW_APPLY !== approval) {
    log("review-preview", { ...summary, approval });
    return;
  }
  const batch = randomUUID();
  const record = { ...summary, batch };
  const extra = [
    db
      .prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?)")
      .bind(receipt, now, JSON.stringify(record)),
  ];
  await change(
    db,
    state,
    {
      actor: "system",
      action: "补录教授公开资料",
      batch,
      extra,
      reason:
        date +
        " · 校方页面核对 " +
        stats.official +
        " 份，另按原表核对 " +
        stats.internalOnly +
        " 份，补充 " +
        stats.updated +
        " 份",
    },
    (s) => {
      for (const [id, row] of changes) s.people.set(id, row);
    },
  );
  const saved = (await db.prepare("SELECT id,data FROM professor_people").all()).results;
  let confirmed = 0;
  for (const { id, data } of saved)
    if (changes.has(id) && JSON.stringify(changes.get(id)) === data) confirmed++;
  log("review-saved", {
    ...record,
    confirmed,
    verified: confirmed === changes.size && saved.length === state.people.size,
  });
}
