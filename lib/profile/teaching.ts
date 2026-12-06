import { taughtMinutes, tokyoDay, type Account, type Lesson, type Service, type Teaching } from "./model";
import type { Input } from "./store";
import { day, fail, id, string } from "./validation";

function minutes(value: unknown, field: string, minimum: number) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum)
    fail(field, minimum ? "时长需为正整数分钟" : "时长需为非负整数分钟");
  return value as number;
}
function checkBalance(teaching: Teaching) {
  if (taughtMinutes(teaching) > teaching.totalMinutes) fail("minutes", "已授时长超过约定总时长，请核对课次或总时长");
  return teaching;
}
export function teachingHours(input: Input, previous?: Teaching) {
  return checkBalance({
    totalMinutes: minutes(input.totalMinutes ?? previous?.totalMinutes, "totalMinutes", 1),
    openingMinutes: minutes(input.openingMinutes ?? previous?.openingMinutes ?? 0, "openingMinutes", 0),
    lessons: previous?.lessons || [],
  });
}
export function editTeaching(s: Service, path: string[], method: string, input: Input, actor: Account) {
  const teaching = s.teaching!;
  const [, , part, key, op] = path;
  if (part === "teaching" && path.length === 3 && method === "PATCH") {
    s.teaching = teachingHours(input, teaching);
    return "调整授课时长";
  }
  if (part === "actions" && method === "POST" && path.length === 4) {
    if (key === "finish-teaching" && s.phase === "progress") { s.phase = "completed"; return "结束授课"; }
    if (key === "resume-teaching" && s.phase === "completed") { s.phase = "progress"; return "撤回结束授课"; }
  }
  if (part !== "lessons") fail("serviceType", "请选择授课服务的操作");
  const prior = key ? teaching.lessons.find(l => l.id === key) : undefined;
  if (key && (!prior || prior.voided)) fail("lesson", "课次不存在或已作废");
  const voiding = !!prior && op === "void" && method === "POST" && path.length === 5;
  const creating = !key && method === "POST" && path.length === 3;
  if (!creating && !voiding && !(prior && method === "PATCH" && path.length === 4)) fail("lesson", "课次操作无效");
  if (creating && s.phase !== "progress") fail("phase", "请先恢复授课再登记新课次");
  const lesson: Lesson = prior ? { ...prior } : { id: id("LS"), date: tokyoDay(), body: "", teacher: actor.name, minutes: 0, voided: false };
  if (voiding) lesson.voided = true;
  else {
    lesson.date = string(input.date ?? lesson.date);
    lesson.body = string(input.body ?? lesson.body);
    lesson.minutes = minutes(input.minutes ?? lesson.minutes, "minutes", 1);
    if (!day(lesson.date) || lesson.date > tokyoDay()) fail("date", "请填写今天或过去的授课日期");
    if (!lesson.body) fail("body", "请填写授课总结");
  }
  if (!prior || lesson.body !== prior.body || lesson.date !== prior.date || lesson.minutes !== prior.minutes || lesson.voided !== prior.voided) {
    lesson.updatedAt = s.updatedAt;
  }
  const lessons = prior ? teaching.lessons.map(l => l.id === prior.id ? lesson : l) : [...teaching.lessons, lesson];
  s.teaching = checkBalance({ ...teaching, lessons });
  return voiding ? "作废课次" : creating ? "登记授课总结" : "更正授课总结";
}
