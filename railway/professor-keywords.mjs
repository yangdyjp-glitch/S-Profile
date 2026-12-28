export const keywordLimit = 100;
const size = value => Array.from(value).length;
// The original workbook and historical snapshots remain evidence. For long
// passages, select whole terms in source order without generating new claims.
const technical = /[\p{Script=Han}ァ-ヶーA-Za-z0-9α-ωＡ-Ｚａ-ｚ]{1,28}?(?:モデル|システム|分析|解析|推定|設計|開発|評価|理論|政策|機構|構造|制御|現象|材料|分子|細胞|遺伝子|データ|工学|科学|生物学|物理学|経済学|技術|学習|最適化|識別|選択|処理|技法|算法|建模|模型|研究法|推論|ネットワーク|デザイン|メカニズム)(?=$|[のをはがで、，（）\sとにへやなか。])/gu;
export function keywordsOf(raw) {
  const original = String(raw ?? "").trim();
  if (original.length <= keywordLimit || size(original) <= keywordLimit) return original;
  const terms = [], seen = new Set();
  let used=0;
  const put = (s) => {
    const term = s.trim().replace(/^(?:研究キーワード|研究テーマ|研究分野|关键词|キーワード|keywords?)\s*[:：]\s*/i,"").trim();
    if (!term || /[@<>]|https?:|^(?:研究|分析|解析|開発|推定|使用|主に|現在|その他|および|など|研究内容|研究課題)$/i.test(term)) return;
    const key=term.normalize("NFKC").replace(/\s/g,"").toLowerCase();
    const n=size(term)+(terms.length ? 1 : 0);
    if (!key || seen.has(key) || terms.some(t=>t.includes(term)) || used+n>keywordLimit) return;
    terms.push(term); seen.add(key); used+=n;
  };
  const parts=original.split(/[、，,;；。！？!?\r\n|｜•●◆]+|\.\s+|\s+\/\s+/u);
  for (const piece of parts) {
    const s=piece.replace(/\s+/g," ").trim();
    if (!s) continue;
    const sentence=/して|です|ます|ている|てきた|として|について|に関し|を用い|における|による|を研究|を行|に取[り組]|我的|主要研究|研究方向为|\b(?:we|our|focuses|investigates|conducts)\b/i.test(s);
    if (!sentence && size(s)<=48) put(s);
    else {
      for(const m of s.matchAll(technical)) put(m[0]);
      if (!sentence && !terms.length && size(s)<=keywordLimit) put(s);
    }
  }
  if (terms.length) return terms.join("、");
  // For unstructured prose without recognizable labels, omit the tail at
  // a word boundary. No UTF-16 surrogate or multi-codepoint grapheme is split.
  let excerpt="";
  for(const {segment} of new Intl.Segmenter("ja",{granularity:"word"}).segment(original)){
    if(size(excerpt)+size(segment)>keywordLimit)break;
    excerpt+=segment;
  }
  return excerpt.trim().replace(/[、，,;；。・:：\s]+$/u,"");
}

export function keywordStats(state){
  const best=new Map();
  for(const s of state.sources.values()){
    if(s.removed||!s.keywords)continue;
    const a=best.get(s.professor);
    if(!a||a.modified<s.modified||a.modified===s.modified&&
      (a.file.localeCompare(s.file)||a.sheet.localeCompare(s.sheet)||a.row-s.row)>0)best.set(s.professor,s);
  }
  let people=0,shortened=0,max=0,over=0,storedOver=0;
  for(const row of state.sources.values())if(row.keywords&&size(row.keywords)>keywordLimit)storedOver++;
  for(const [id,p] of state.people){
    if(p.merged)continue;
    const src=best.get(id);
    const raw=p.edits?.keywords??(src?.originalKeywords||src?.keywords||p.manual?.keywords||p.academicReview?.values?.keywords||"");
    const n=size(keywordsOf(p.edits?.keywords??(src?.keywords||p.manual?.keywords||p.academicReview?.values?.keywords||"")));
    if(size(raw)>keywordLimit)shortened++;
    if(n>keywordLimit)over++;
    people++;max=Math.max(max,n);
  }
  return {people,shortened,max,over,storedOver};
}
