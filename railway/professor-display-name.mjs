// A display projection only. Never alter imported names, identity hashes or mail matching.
const han=String.raw`[\p{Script=Han}々〆〇]`;
const kanji=new RegExp("^"+han+"{2,16}$","u");
const pair=new RegExp("^("+han+"{1,6})\\s+("+han+"{1,10})$","u");
const latin=/^\p{Script=Latin}[\p{Script=Latin}\p{M}.'’\-\s]*$/u;
const titles=/^(?:(?:特任|特別|専任|客員|特定|招聘|名誉)?(?:准教授|教授|講師|助教)|先生|博士|导师|導師|(?:assoc(?:iate)?\.?\s+|assistant\s+)?prof(?:essor)?\.?\s+|dr\.?\s+)/iu;
const suffix=/[\s,]*(?:先生|(?:特任|特別|専任|客員|特定|招聘|名誉)?(?:准教授|教授|講師|助教)|博士|老师|老師|Ph\.?D\.?|M\.?D\.?)$/iu;
const clean=v=>String(v||"").replace(/[Ａ-Ｚａ-ｚ]/gu,c=>String.fromCodePoint(c.codePointAt(0)-65248)).trim().replace(/\s+/gu," ").replace(titles,"").replace(suffix,"").trim();
const family=new Set(("佐藤 鈴木 高橋 髙橋 田中 伊藤 渡辺 渡邊 渡邉 山本 中村 小林 加藤 吉田 山田 佐々木 佐佐木 山口 松本 井上 木村 林 清水 山崎 山﨑 森 池田 橋本 阿部 石川 山下 中島 中嶋 前田 藤田 後藤 小川 岡田 長谷川 村上 近藤 石井 齋藤 斎藤 斉藤 齊藤 坂本 遠藤 青木 藤井 西村 福田 太田 三浦 三谷 岡本 松田 原田 中川 中野 小野 竹内 金子 和田 中山 石田 上田 小島 柴田 酒井 工藤 横山 宮崎 宮﨑 宮本 内田 高木 安藤 谷口 大野 丸山 今井 高田 藤原 武田 杉山 増田 小野寺 小笠原 大久保 五十嵐 佐久間 久保田 長谷部 長谷 長島 佐野 杉本 岩田 小松 木下 中田 野口 伊東 菊池 菊地 小山 大塚 平野 大西 松井 千葉 岩崎 久保 松尾 野村 木下 黒田 村田 永井 水野 西田 高山 服部 櫻井 桜井 野田 馬場 大橋 吉川 関口 村松 上野 島田 川口 山内 市川 松岡 本田 北村 吉村 安田 飯田 高野 内藤 小池 福島 田村 横田 望月 平田 片山 宮田 秋山 神田 松下 西山 渡部 松村 平井 東 山中 原 西川 川崎 野崎 白石 宮下 成田 青山 丸田 藤村 松山 石原 田口 石橋 古川 岡崎 西原 宮川 大谷 河野 北川 竹田 大島 宮沢 児玉 八木 大澤 大沢 岡部 川村 飯塚 長田 吉岡 川上 大森 近田 谷川 井田 新井 鎌田 高島 奥田 橘 服部 寺田 福井 宇野 村井 藤本 遠山 佐伯 大川 高井 石黒 山岸 宮野 村田").split(" "));
function parse(raw){
  const s=clean(raw);
  if(!s||/https?:|@|[<>]/i.test(s))return {};
  // Prefer the Han form over a parenthesised pronunciation or romanisation.
  const variants=[s.replace(/[（(][^()（）]*[)）]/gu," ").trim(),...Array.from(s.matchAll(/[（(]([^()（）]+)[)）]/gu),m=>m[1])].map(clean);
  // A separate phonetic transcription may follow the complete written name.
  for(const v of [...variants]){
    const m=v.match(/^([\p{Script=Han}々\s]+?)\s+[\p{Script=Katakana}\p{Script=Hiragana}ー\s・]+$/u);
    if(m)variants.push(m[1]);
  }
  for(const v of variants){
    const m=pair.exec(v);
    if(m)return {raw:m[1]+m[2],split:m[1]+"　"+m[2]};
    if(kanji.test(v))return {raw:v};
  }
  const en=variants.find(v=>latin.test(v)&&v.length>1);
  if(en)return {en};
  return {};
}
export function displayName(raw,sources=[]){
  const parsed=parse(raw);
  if(parsed.en)return {value:parsed.en,kind:"latin"};
  if(!parsed.raw){
    const spelling=new Set(sources.filter(s=>!s.removed&&!s.unavailable).map(s=>parse(s.name).en).filter(Boolean));
    if(spelling.size===1)return {value:[...spelling][0],kind:"sourceLatin"};
    return {value:"",kind:"unsupported"};
  }
  if(parsed.split)return {value:parsed.split,kind:"explicit"};
  const alternatives=new Set();
  for(const s of sources){
    if(s.removed||s.unavailable||!s.name)continue;
    const other=parse(s.name);
    if(other.raw===parsed.raw&&other.split)alternatives.add(other.split);
  }
  if(alternatives.size===1)return {value:[...alternatives][0],kind:"source"};
  const letters=Array.from(parsed.raw);
  const options=letters.slice(1).map((_,i)=>i+1).filter(i=>letters.length===2||family.has(letters.slice(0,i).join("")));
  if(!alternatives.size&&options.length===1&&letters.length-options[0]<=4){
    const i=options[0];
    return {value:letters.slice(0,i).join("")+"　"+letters.slice(i).join(""),kind:"split"};
  }
  // Do not turn a guess into a permanent edit.
  return {value:parsed.raw,kind:"review"};
}
