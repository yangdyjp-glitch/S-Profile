import { courseUnits, minutesPerCourseUnit, roundCourseUnits, teachingBalance, tokyoDay, type Account, type Lesson, type Service, type Teaching } from "./model";
import type { Input } from "./store";
import { day, fail, id, string } from "./validation";

function readCourseAmount(input: Input, unitsField: string, minutesField: string, previous?: number, allowZero = false) {
  const units = input[unitsField];
  const legacy = input[minutesField];
  if (units !== undefined) {
    if (typeof units !== "number" || !Number.isFinite(units) || units < 0)
      fail(unitsField, "请填写有效的课时数");
    const rounded = roundCourseUnits(units);
    const minutes = rounded * minutesPerCourseUnit;
    if (!Number.isSafeInteger(minutes)) fail(unitsField, "请核对课时数");
    if (legacy !== undefined && (typeof legacy !== "number" || legacy < 0 || courseUnits(legacy) !== rounded))
      fail(unitsField, "提交的课时数不一致，请刷新后重试");
    // Editing a summary at its displayed value preserves the original historical duration.
    if (previous !== undefined && rounded === courseUnits(previous)) return previous;
    if (!allowZero && rounded === 0) fail(unitsField, "总课时四舍五入后须至少为 0.5 课时");
    return minutes;
  }
  if (legacy === undefined && previous !== undefined) return previous;
  if (typeof legacy !== "number" || !Number.isSafeInteger(legacy) || legacy < (allowZero ? 0 : 1))
    fail(minutesField, "请填写有效的课时数");
  if (!allowZero && courseUnits(legacy) === 0 && legacy !== previous)
    fail(minutesField, "总课时四舍五入后须至少为 0.5 课时");
  return legacy;
}
function checkBalance(teaching: Teaching) {
  if (teachingBalance(teaching).remaining < 0) fail("units", "已授课时超过总课时，请核对本次课时或总课时");
  return teaching;
}
export function teachingHours(input: Input, previous?: Teaching) {
  return checkBalance({
    totalMinutes: readCourseAmount(input, "totalUnits", "totalMinutes", previous?.totalMinutes),
    openingMinutes: readCourseAmount(input, "openingUnits", "openingMinutes", previous?.openingMinutes ?? 0, true),
    lessons: previous?.lessons || [],
  });
}
export function editTeaching(s: Service, path: string[], method: string, input: Input, actor: Account) {
  const teaching = s.teaching!;
  const [, , part, key, op] = path;
  if (part === "teaching" && path.length === 3 && method === "PATCH") {
    s.teaching = teachingHours(input, teaching);
    return "调整课时";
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
  const lesson: Lesson = prior ? { ...prior } : {
    id: id("LS"), date: tokyoDay(), body: "", teacherId: actor.id, teacher: actor.name, minutes: 0, voided: false,
  };
  if (voiding) lesson.voided = true;
  else {
    lesson.date = string(input.date ?? lesson.date);
    lesson.body = string(input.body ?? lesson.body);
    lesson.minutes = readCourseAmount(input, "units", "minutes", prior?.minutes, true);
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
