import { englishExams, hasLanguageScore, identity, isExamScore, type Catalog, type Student } from "../../lib/profile/model.ts";

// Student detail v2. Keep the foreground and background paired for each tag.
const palette = {
  ash: ["#F0F1F3", "#535C66"], blue: ["#E3EFFB", "#1D568A"],
  green: ["#E2F3E9", "#176442"], violet: ["#F2EAFA", "#69418A"],
  red: ["#FDE9E8", "#A32C2C"], gold: ["#FFF1CA", "#815000"],
  orange: ["#FFE8D5", "#944313"], rose: ["#FBE5F0", "#91365D"],
  teal: ["#DDF4EF", "#10655D"], indigo: ["#E8EAFE", "#414F93"],
  sky: ["#DFF3FA", "#135D78"], olive: ["#EBF2D8", "#4D6324"],
  sand: ["#F6EEDC", "#725324"], slate: ["#E7EEF4", "#425C72"],
  lilac: ["#F5E6F6", "#803D79"], peach: ["#FBE9DE", "#84462F"],
  mint: ["#E4F6E0", "#32672E"], berry: ["#FCE0E7", "#963253"],
  cyan: ["#D7F4F5", "#105C68"], periwinkle: ["#ECE7FE", "#55399C"],
  ruby: ["#FFDCE2", "#92203C"], vermilion: ["#FFE4DB", "#98351F"],
  wine: ["#F6D9DF", "#78233C"], scarlet: ["#FFD4D1", "#9D2025"],
} as const;
type Tone = keyof typeof palette;

const values: Record<string, Record<string, Tone>> = {
  location: { 中国: "rose", 日本: "blue", 欧美: "violet" },
  status: { 未开始: "ash", 当期申请: "blue", 延期: "orange", 暂停中: "violet" },
  collection: { 尚未收集: "ash", 收集中: "blue", 收集完成: "green" },
  production: { 尚未制作: "ash", 制作中: "blue", 制作完成: "green" },
  risk: {
    暂无风险: "green", 语言风险: "gold", 配合风险: "rose", 目标风险: "violet",
    时间风险: "orange", 退款风险: "red", 方向风险: "indigo",
  },
  manager: { 刘靓: "sand", 崔佳: "violet", 边李欣: "teal", 张月出: "blue" },
  teacher: {
    吴怡丹: "blue", 沈沛青: "teal", 王瑜: "rose", 罗士轩: "violet", 朱俊杰: "sand", 田松源: "olive",
    罗钰: "sky", 王梦: "peach", 雒美敏: "indigo", 赵和光: "lilac", 金明月: "slate", 夏晗夜: "mint",
  },
  channel: {
    西安途洋: "blue", 东京行知: "red", 上海行知: "ruby", 大连行知: "vermilion", 京都行知: "wine",
    西安华唯: "olive", 深圳言叶桥: "teal", 广州行知: "scarlet", 广西昭延: "indigo", 上海灏陆: "lilac",
  },
};

const xingzhi: Tone[] = ["red", "ruby", "vermilion", "wine", "scarlet"];
const additional: Tone[] = ["cyan", "periwinkle", "berry", "gold", "orange", "green"];

export function languageTone(student: Pick<Student, "jlpt" | "toeic" | "toefl" | "ielts">): Tone {
  const japanese = hasLanguageScore({ jlpt: student.jlpt });
  const english = englishExams.some((key) => isExamScore(student[key]));
  if (japanese) return english ? "green" : "sky";
  return english ? "indigo" : "red";
}

export function fieldTone(field: string, value: string, catalogs: Catalog[]): Tone | undefined {
  if (!Object.hasOwn(values, field)) return undefined;
  const map = values[field];
  if (field !== "manager" && field !== "teacher" && field !== "channel") {
    return Object.hasOwn(map, value) ? map[value] : "ash";
  }
  const item = catalogs.find((c) => c.kind === field && c.id === value);
  if (!item || item.deleted) return "ash";
  const name = identity(item.name);
  if (Object.hasOwn(map, name)) return map[name];
  // Newly added records keep their color across list sorting and page reloads.
  const pool = field === "channel" && name.includes("行知") ? xingzhi : additional;
  let index = 0;
  for (const ch of item.id) index = (index * 31 + ch.charCodeAt(0)) >>> 0;
  return pool[index % pool.length];
}

export function toneStyle(tone?: Tone) {
  if (!tone) return undefined;
  const [backgroundColor, color] = palette[tone];
  return { backgroundColor, color };
}
