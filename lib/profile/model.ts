import { schoolTableLabel, university } from "./universities.mjs";
import type { ManualTailState } from "./tail-payment.ts";

export const phases = {
  progress: "进行中",
  paused: "暂停中",
  applying: "出愿中",
  completed: "已完成",
} as const;
export type Phase = keyof typeof phases;
export const closureKinds = {
  admission: "学校结果",
  refund: "退款",
  abandoned: "学生放弃",
  closed_other: "服务结束（已结单）",
} as const;
export type ClosureKind = keyof typeof closureKinds;
export const roles = { teacher: "教务", manager: "学管" } as const;
export const catalogs = {
  channel: "渠道",
  teacher: "教务",
  manager: "学管",
  project: "项目",
  school: "学校",
} as const;
export type Kind = keyof typeof catalogs;
export const initialCatalogs: Record<Kind, string[]> = {
  channel: [
    "西安途洋",
    "东京行知",
    "上海行知",
    "大连行知",
    "京都行知",
    "西安华唯",
    "深圳言叶桥",
    "广州行知",
    "广西昭延",
    "上海灏陆",
  ],
  teacher: [
    "吴怡丹",
    "沈沛青",
    "王瑜",
    "罗士轩",
    "朱俊杰",
    "田松源",
    "罗钰",
    "王梦",
    "雒美敏",
    "赵和光",
    "金明月",
    "夏晗夜",
  ],
  manager: ["刘靓", "崔佳", "边李欣", "张月出"],
  project: [
    "修士研究生",
    "博士研究生",
    "修士",
    "博士",
    "修士SGU",
    "本科SGU",
    "本科EJU申请",
    "研究计划书指导",
  ],
  school: [],
};
export const choices = {
  location: ["中国", "日本", "欧美"],
  declaration: ["已有成绩", "暂无语言成绩"],
  jlpt: ["N1合格", "N2合格", "N3合格", "N4合格", "N5合格", "暂无日语成绩"],
  status: ["未开始", "当期申请", "延期"],
  collection: ["尚未收集", "收集中", "收集完成"],
  production: ["尚未制作", "制作中", "制作完成"],
  progress: [
    "未开始",
    "发邮件中",
    "研究计划",
    "拿到内诺",
    "出现问题",
  ],
  risk: [
    "语言风险",
    "配合风险",
    "目标风险",
    "时间风险",
    "退款风险",
    "方向风险",
    "暂无风险",
  ],
  publication: ["未发布", "已发布"],
};
export const retiredProgress = ["出愿中", "完成申请", "确定退款"];
export const entryKinds = {
  progress: "常规进度",
  application: "出愿情况",
} as const;
// Previously saved services may still contain the two retired milestones.
export const requiresActiveStatus = (progress: string) =>
  ["发邮件中", "拿到内诺", "出愿中", "完成申请"].includes(progress);
export type EntryKind = keyof typeof entryKinds;
export interface Row {
  id: string;
  version: number;
  updatedAt: string;
}
export interface Student extends Row {
  /** Used only while the archive has no service. */
  pendingInstitution?: string;
  name: string;
  orderMonth: string;
  manager: string;
  location: string;
  declaration: string;
  jlpt: string;
  toefl: string;
  ielts: string;
  toeic: string;
  missing?: string[];
}
export const englishExams = ["toefl", "ielts", "toeic"] as const;
export const languageScoreKeys = ["jlpt", ...englishExams] as const;
type LanguageResults = Partial<Record<(typeof languageScoreKeys)[number], unknown>>;
export function isExamScore(value: unknown): value is string {
  return typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim()) && Number.isFinite(Number(value));
}
function isJlptGrade(value: unknown): value is string {
  return typeof value === "string" && /^N[1-5]合格$/.test(value.trim());
}
export function hasLanguageScore(scores: LanguageResults) {
  return isJlptGrade(scores.jlpt) || englishExams.some((exam) => isExamScore(scores[exam]));
}
export function languageStatus(scores: LanguageResults, emptyLabel = "暂无语言成绩") {
  const japanese = isJlptGrade(scores.jlpt) ? "JLPT " + scores.jlpt.trim() : "";
  const english = englishExams.flatMap((exam) => {
    const score = scores[exam];
    return isExamScore(score) ? [labels[exam] + " " + score.trim()] : [];
  });
  if (english.length) return [japanese || "无日语成绩", ...english].join("，");
  return japanese ? "无英语成绩，" + japanese : emptyLabel;
}
export interface Pause {
  from: Phase | "";
  status: string;
  reason: string;
  start: string;
  end: string;
}
export interface Closure {
  kind: ClosureKind;
  note: string;
  targets: string[];
  phase: Phase | "";
  status: string;
  at: string;
  undone: string;
  actor: string;
}
export interface Reward {
  recipient: string;
  month: string;
  confirmed: boolean;
}
export interface PerformanceReview {
  status: "pending" | "included" | "excluded" | "legacy" | "settled";
  endedAt: string;
  handledAt?: string;
  handledBy?: string;
  defaultMonth?: string;
  reason?: string;
  adjustment?: { at: string; by: string; reason: string };
}
export interface Service extends Row {
  channelMode?: "manual" | "auto";
  tailPayment?: ManualTailState;
  serviceType?: "application" | "teaching";
  teaching?: Teaching;
  studentId: string;
  phase: Phase;
  channel: string;
  teacher: string;
  projects: string[];
  major: string;
  original: string[];
  targets: string[];
  status: string;
  collection: string;
  production: string;
  progress: string;
  risk: string;
  publication: string;
  special: string;
  notes: string;
  pauses: Pause[];
  closures: Closure[];
  rewards: Partial<Record<keyof typeof roles, Reward>>;
  performance?: PerformanceReview;
  missing?: string[];
}
export const materialOptions = ["未开始", "准备中", "待学生补充", "待学校确认", "材料齐全"];
export const deadlineOptions = ["网上提交截止", "邮寄必着", "邮戳有效", "现场提交", "其他"];
export const preparation = {
  school: "", project: "", program: "", faculty: "", majorField: "", intake: "", workMonth: "",
  deadline: "", deadlineRule: "", materials: "未开始", guide: "", remarks: "", professorId: "", verifiedOffer: "",
};
export type ProfessorSnapshot = { id: string; name: string; school: string; faculty: string; major: string; verifiedOffer?: string };
type Preparation = typeof preparation;
export const schoolStages = { planned: "拟出愿", processing: "出愿中", submitted: "已出愿" } as const;
export type PlanStage = Exclude<keyof typeof schoolStages, "submitted">;
export interface ApplicationPlan extends Row, Preparation {
  serviceId: string;
  state: "active" | "cancelled" | "converted";
  // Older plans have no stage. A formal application is created only on confirmation.
  stage?: PlanStage;
  professor?: ProfessorSnapshot;
  applicationId?: string;
}
export interface Application extends Row, Partial<Preparation> {
  planId?: string;
  professor?: ProfessorSnapshot;
  submittedOn?: string;
  withdrawnOn?: string;
  withdrawalReason?: string;
  voidReason?: string;
  serviceId: string;
  school: string;
  project: string;
  program: string;
  intake: string;
  deadline: string;
  workMonth: string;
  admitted: boolean;
  rejected?: boolean;
  received: string;
  final: boolean;
  needsOffer: boolean;
  offer: string;
  voided: boolean;
  missing?: string[];
}
export interface Entry extends Row {
  studentId: string;
  serviceId?: string;
  kind: EntryKind;
  body: string;
  date: string;
  precision: "date" | "month" | "unknown";
  rawDate: string;
  recorded: string;
  voided: boolean;
  source: string;
}
export interface Lesson {
  id: string;
  updatedAt?: string;
  date: string;
  minutes: number;
  teacherId?: string;
  teacher: string;
  body: string;
  voided: boolean;
}
export interface Teaching {
  totalMinutes: number;
  openingMinutes: number;
  lessons: Lesson[];
}
export const minutesPerCourseUnit = 60;
export function roundCourseUnits(units: number) {
  return Math.round(units * 2) / 2;
}
export function courseUnits(minutes: number) {
  return roundCourseUnits(minutes / minutesPerCourseUnit);
}
export function teachingBalance(t: Teaching) {
  const total = courseUnits(t.totalMinutes);
  const used = t.lessons.reduce((sum, lesson) => lesson.voided ? sum : sum + courseUnits(lesson.minutes), courseUnits(t.openingMinutes));
  return { total, used, remaining: total - used };
}
export function durationLabel(minutes: number) {
  return courseUnits(minutes) + " 课时";
}
export const servicePhaseLabel = (s: Service) => s.serviceType === "teaching"
  ? s.phase === "completed" ? "结束授课" : "正在授课" : phases[s.phase];
export interface Catalog extends Row {
  /** Stable CRM third-party number, independent of display name and self-acquisition IDs. */
  crmChannelNo?: string;
  crmAcquisitionId?: string;
  crmSourceName?: string;
  kind: Kind;
  name: string;
  active: boolean;
  aliases: string[];
  deleted?: boolean;
}
export interface Revision {
  seq: number;
  entity: string;
  entityId: string;
  studentId: string;
  serviceId: string;
  version: number;
  action: string;
  actor: string;
  at: string;
  before: string | null;
  after: string;
}
export const passwordLength = { min: 6, max: 128 } as const;
export interface Account {
  id: string;
  name: string;
  username: string;
  role: string;
  canConfirmPerformance?: boolean;
  canDeleteStudents?: boolean;
  isAcademicSupervisor?: boolean;
  banned?: boolean;
}
export interface DeletedStudent {
  id: string;
  name: string;
  version: number;
  deletedAt: string;
  deletedBy: string;
}
export interface DeletedTeachingService extends DeletedStudent {
  studentId: string;
  totalMinutes: number;
  lessonCount: number;
}
export type DeletedApplicationService = DeletedStudent & Pick<Service, "studentId" | "projects" | "targets" | "phase" | "major">;
export type RecycledItem = (DeletedStudent & { kind: "student" }) | (DeletedApplicationService & { kind: "application" }) | (DeletedTeachingService & { kind: "teaching" });
export type PlanAccess = { manager: boolean; teacher: string; services: string[] };
export interface Workspace {
  plans?: ApplicationPlan[];
  planAccess?: PlanAccess;
  students: Student[];
  services: Service[];
  applications: Application[];
  entries: Entry[];
  catalogs: Catalog[];
}
export const emptyWorkspace: Workspace = {
  students: [],
  services: [],
  applications: [],
  entries: [],
  catalogs: [],
};
export const emptyStudent = {
  name: "",
  orderMonth: "",
  manager: "",
  location: "",
  declaration: "",
  jlpt: "",
  toefl: "",
  ielts: "",
  toeic: "",
};
export const emptyService = {
  channel: "",
  teacher: "",
  projects: [] as string[],
  major: "",
  original: [] as string[],
  targets: [] as string[],
  status: "",
  collection: "",
  production: "",
  progress: "",
  risk: "",
  publication: "未发布",
  special: "",
  notes: "",
};
export const emptyApplication = {
  school: "",
  project: "",
  program: "",
  intake: "",
  deadline: "",
  workMonth: "",
  admitted: false,
  received: "",
  final: false,
  needsOffer: false,
  offer: "",
};
export const identity = (v: string) =>
  v.replace(/[*＊✱★☆⭐🌟✰✴✳]\uFE0F?|\s/gu, "").trim();
const dayFormat = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
export const tokyoDay = (d = new Date()) => dayFormat.format(d);
export const isYearMonth = (value: string) => /^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(value);
export function upcomingIntakes(date = new Date()): string[] {
  const [year, month] = tokyoDay(date).split("-").map(Number);
  let intakeYear = month >= 10 ? year + 1 : year;
  let intakeMonth = month < 4 || month >= 10 ? "04" : "10";
  return Array.from({ length: 8 }, () => {
    const intake = intakeYear + "-" + intakeMonth;
    if (intakeMonth === "10") intakeYear++;
    intakeMonth = intakeMonth === "04" ? "10" : "04";
    return intake;
  });
}
export const intakeLabel = (value: string) => value.replace("-", ".");
export function hasLaterTargets(original: string[], targets: string[]) {
  const last = [...original].sort().at(-1) ?? "";
  return targets.length > 0 && targets.every((value) => value > last);
}
export const timeLabel = (s: string) => s ? timeFormat.format(new Date(s)) : "时间待核";
export const currentClosure = (s: Service) =>
  [...s.closures].reverse().find((c) => !c.undone);
export const catalogName = (c: Catalog, formatSchool = schoolTableLabel) => c.kind === "school" ? formatSchool(c.name) : c.name;
export const labelOf = (list: Catalog[], id: string, fallback = "待补", formatSchool = schoolTableLabel) => {
  const item = list.find((c) => c.id === id);
  return (item && catalogName(item, formatSchool)) || fallback;
};
export function serviceLabel(service: Service, catalogs: Catalog[]): string {
  const phase = servicePhaseLabel(service);
  if (service.serviceType === "teaching") {
    const duration = service.teaching && durationLabel(service.teaching.totalMinutes);
    return ["授课", duration, phase].filter(Boolean).join(" · ");
  }
  const projects = service.projects.map(id => labelOf(catalogs, id)).join("、");
  return [projects, phase].filter(Boolean).join(" · ");
}
export function serviceIdentity(s: Service, catalogs: Catalog[], all: Service[]) {
  const suffix = s.id.slice(-8);
  const id = all.some(v => v.id !== s.id && v.id.endsWith(suffix)) ? s.id : suffix;
  return [serviceLabel(s,catalogs), labelOf(catalogs,s.channel,"机构待补"),
    s.serviceType !== "teaching" && (s.targets.join("、") || "目标期待补"),
    "教务 " + labelOf(catalogs,s.teacher), "#" + id].filter(Boolean).join(" · ");
}
export const catalogOptionLabel = (c: Catalog) => catalogName(c) + (c.deleted ? "（已删除）" : "");
export const labels: Record<string, string> = {
  pendingInstitution: "建服务前登记的签约机构",
  tailPayment: "尾款",
  name: "学生姓名",
  orderMonth: "首次签单年月",
  manager: "学管",
  location: "所在地",
  declaration: "语言成绩",
  scores: "语言成绩明细",
  jlpt: "JLPT",
  toefl: "托福",
  ielts: "雅思",
  toeic: "托业",
  phase: "服务阶段",
  channel: "甲方渠道",
  teacher: "教务",
  projects: "合同项目",
  major: "专业方向",
  original: "原合同入学目标",
  targets: "当前入学目标",
  status: "学生状况",
  collection: "材料准备情况",
  production: "材料制作",
  progress: "申请进度",
  risk: "申请风险",
  publication: "出愿材料",
  special: "特记事项",
  notes: "备注",
  pauses: "暂停记录",
  closures: "结案记录",
  rewards: "奖励结算",
  performance: "绩效办理",
  school: "学校名称",
  project: "实际项目",
  program: "具体项目名称",
  faculty: "研究科", majorField: "专攻", materials: "材料状态", deadlineRule: "截止要求",
  guide: "募集要项链接", remarks: "备注与缺少材料", submittedOn: "出愿完成时间", professorId: "关联教授",
  stage: "出愿状态",
  professor: "教授快照", verifiedOffer: "已核实内诺年月", planId: "原计划", state: "计划状态",
  withdrawnOn: "撤回日期", withdrawalReason: "撤回原因", voidReason: "作废原因", applicationId: "正式申请",
  intake: "学校入学时间",
  deadline: "出愿截止日期",
  workMonth: "出愿工作月份",
  admitted: "正式合格",
  rejected: "不合格",
  received: "收到合格日期",
  final: "最终选择",
  needsOffer: "需要内诺",
  offer: "内诺年月",
  voided: "已作废",
  body: "记录正文",
  date: "业务日期",
  kind: "类别",
  active: "启用",
  aliases: "别名",
  missing: "历史待补字段",
  source: "来源",
  precision: "日期精度",
  recorded: "登记时间",
  serviceId: "所属服务",
};
export const orderedApps = (list: Application[]) =>
  [...list].sort(
    (a, b) =>
      (a.deadline || "9999").localeCompare(b.deadline || "9999") ||
      a.id.localeCompare(b.id),
  );
export const compareNewestEntry = (a: Entry, b: Entry) =>
  b.date.localeCompare(a.date) || b.recorded.localeCompare(a.recorded);
export const newestEntries = (list: Entry[]) => [...list].sort(compareNewestEntry);

export const validFormal = (a: Application) => !a.voided && Boolean(a.school?.trim());
export const preparing = (s: Service) => s.serviceType !== "teaching" && (s.phase === "progress" || s.phase === "applying");

export const planStage = (p: ApplicationPlan): PlanStage => p.stage ?? "planned";
export const emptySchoolCounts = { planned: 0, processing: 0, submitted: 0 };
// One entry per service. A withdrawal remains a historical submission only.
export function schoolCounts(plans: ApplicationPlan[], applications: Application[]) {
  const counts = new Map<string, typeof emptySchoolCounts>();
  function add(id: string, field: keyof typeof schoolStages) {
    const count = counts.get(id) ?? { ...emptySchoolCounts };
    count[field]++;
    counts.set(id, count);
  }
  for (const p of plans) if (p.state === "active") add(p.serviceId, planStage(p));
  for (const a of applications) if (validFormal(a) && !a.withdrawnOn) add(a.serviceId, "submitted");
  return counts;
}

// Use one picker option per verified university. Keep the stored ID for existing
// applications, and let new applications prefer the active current name.
export function schoolChoices(items: Catalog[], selected?: string): Catalog[] {
  const groups = new Map<string, Catalog>();
  for (const c of items) {
    const entry = university(c.name);
    const key = entry ? "school:" + entry.ja : "id:" + c.id;
    const prior = groups.get(key);
    if (!prior || !entry) { groups.set(key,c); continue; }
    const priority = (v: Catalog) => v.id === selected ? 4 : !v.active ? 0 :
      v.name === entry.ja || v.name === entry.zh || v.name === entry.label ? 2 : 1;
    const diff = priority(c) - priority(prior);
    const winner = diff > 0 || (!diff && c.id < prior.id) ? c : prior;
    const aliases = [...new Set([prior.name,c.name,...(prior.aliases || []),...(c.aliases || [])])].filter(n => n !== winner.name);
    groups.set(key,{...winner,aliases});
  }
  return [...groups.values()];
}

export function similarSchool(a: Partial<Application>, b: Partial<Application>, list: Catalog[] = []) {
  if (a.school !== b.school) {
    const resolve = (id?: string) => university(list.find(c=>c.kind==="school" && c.id===id)?.name);
    const school = resolve(a.school);
    if (!school || resolve(b.school) !== school) return false;
  }
  const norm=(v?:string)=>v?.normalize("NFKC").toLowerCase().replace(/\s/g,"");
  return (["faculty","project","program","majorField","intake"] as const)
    .every(k=>!norm(a[k]) || !norm(b[k]) || norm(a[k])===norm(b[k]));
}
