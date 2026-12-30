import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { tokyoDay, schoolCounts } from "../lib/profile/model.ts";
import { defaultFilters, serviceRows } from "../lib/profile/list.ts";
import { studentStatistics } from "../lib/profile/statistics.ts";
import { responsibleTeacher, teacherLinks } from "../lib/profile/teacher-links.mjs";

export async function checkPlans({
  runtime,
  call,
  student,
  service,
  staff,
  ownerAccess,
  memberCookie,
  supervise,
}) {
  const get = () => call("workspace");
  const before = await get();
  const flags = {
    APP_PLAN_ENABLED: "1",
    APP_PLAN_USERS: [ownerAccess.username, "qa.member"].join(","),
  };
  const baseline = (w) =>
    JSON.stringify([
      w.applications.slice().sort((a, b) => a.id.localeCompare(b.id)),
      w.services.map((s) => [s.id, s.tailPayment, s.rewards, s.performance]).sort(),
    ]);
  await runtime.configurePlans({ ...flags, APP_PLAN_USERS: ownerAccess.username });
  assert.equal("alerts" in (await get()).planAccess, false);
  assert.equal((await call("workspace", "GET", undefined, { cookie: memberCookie })).plans, undefined);
  await runtime.configurePlans(flags);
  assert.equal(baseline(await get()), baseline(before));
  const school = async (name) => (await call("catalogs/school", "POST", { name })).id;
  const [a, b, c] = await Promise.all(["甲校", "乙校", "丙校"].map(school));
  const active = (kind) => before.catalogs.find((c) => c.kind === kind && c.active && !c.deleted).id;
  const s = {
    ...service,
    teacher: (await call("catalogs/teacher", "POST", { name: (await call("access")).user.name })).id,
    channel: active("channel"),
    projects: [active("project")],
    original: ["2027-04"],
    status: "未开始",
  };
  const { studentId, serviceId: id } = await call("services", "POST", {
    student: { ...student, manager: "", name: "出愿隔离验收" },
    service: s,
  });
  const base = "services/" + id,
    svc = () => call(base),
    today = tokyoDay();
  const date = (n) => new Date(Date.parse(today) + 86400000 * n).toISOString().slice(0, 10);
  const write = async (suffix, input = {}, opts = {}) =>
    call(base + suffix, suffix ? "POST" : "PATCH", { expectedVersion: (await svc()).version, ...input }, opts);
  const plans = async () => (await get()).plans.filter((p) => p.serviceId === id);
  const update = async (pid, action, body = {}, opts = {}) =>
    call(
      "plans/" + pid + (action ? "/" + action : ""),
      action ? "POST" : "PATCH",
      {
        expectedVersion: (await plans()).find((p) => p.id === pid).version,
        serviceVersion: (await svc()).version,
        ...body,
      },
      opts,
    );
  const app = async (aid, action, body = {}, opts = {}) =>
    call(
      "applications/" + aid + (action ? "/" + action : ""),
      action ? "POST" : "PATCH",
      {
        expectedVersion: (await call("applications/" + aid)).version,
        serviceVersion: (await svc()).version,
        ...body,
      },
      opts,
    );
  const counts = async (expected, processing = 0) => {
    const w = await get(),
      services = w.services.filter((x) => x.id === id);
    const report = studentStatistics({ ...w, services }, "all", "teacher");
    assert.deepEqual([report.planned, report.formal, report.submitted.members.size], expected);
    assert.equal(report.processing, processing);
    assert.equal(report.targets[0].processing, processing);
    console.log("Plan QA", id, expected);
    assert.deepEqual(services[0].rewards, {});
  };
  const checkGroup = async (phase, admitted = false) => {
    const w = await get();
    assert.equal((await svc()).phase, phase);
    assert.equal((await call("services")).find((s) => s.id === id).phase, phase);
    assert.equal(w.services.find((service) => service.id === id).phase, phase);
    for (const group of ["applying", "progress", "paused", "completed", "admitted"]) {
      const matches = serviceRows(w, { ...defaultFilters, phase: group }).filter((s) => s.id === id);
      assert.equal(matches.length, Number(group === phase || (group === "admitted" && admitted)), group);
    }
    const report = studentStatistics({ ...w, services: w.services.filter((x) => x.id === id) }, "all", "teacher");
    assert.equal(report.targets[0].applying.members.size, Number(phase === "applying"));
  };
  const project = s.projects[0],
    actual = { project, submittedOn: today };
  const mail = new DatabaseSync(join(runtime.directory, "application-mail.sqlite"));
  try {
    mail
      .prepare(
        "INSERT INTO contacts(id,student,service,address,name,school,faculty) VALUES(711,?,?,'qa@example.invalid','校内教授','甲校','工学研究科')",
      )
      .run(studentId, id);
    mail.prepare("INSERT INTO messages(id,service,kind) VALUES(713,?,'sent')").run(id);
    mail.exec("INSERT INTO links VALUES(713,711)");
  } finally {
    mail.close();
  }
  await write("/plans", { school: a, admitted: true }, { status: 422 });
  const guide = "https://example.invalid/募集要項.pdf?year=2027&course=1";
  await checkGroup("progress");
  // School facts and the teacher's service stage can change independently.
  await write("/actions/apply");
  await checkGroup("applying");
  await write("/actions/apply", {}, { status: 422 });
  await write("/plans", { school: a, guide: "javascript:alert(1)" }, { status: 422 });
  await write("/plans", { school: a, rejected: true }, { status: 422 });
  assert.deepEqual(schoolCounts([{ state: "active", serviceId: id }], []).get(id),
    { planned: 1, processing: 0, submitted: 0 });
  await write("/plans", { school: b, stage: "submitted" }, { status: 422 });
  await write("/plans", { school: b, stage: "processing", submittedOn: today }, { status: 422 });
  const temp = (await write("/plans", { school: b, stage: "processing" })).id;
  await counts([0, 0, 0], 1);
  await checkGroup("applying");
  await update(temp, "cancel");
  await checkGroup("applying");
  await write("/actions/return");
  await checkGroup("progress");
  await update(temp, "restore");
  assert.equal((await call("plans/" + temp)).stage, "processing");
  await update(temp, "", { stage: "planned" });
  await counts([1, 0, 0]);
  await checkGroup("progress");
  await update(temp, "cancel");
  const p1 = (await write("/plans", { school: a, professorId: "711", deadline: today, guide })).id;
  assert.equal((await plans()).find((p) => p.id === p1).professor.name, "校内教授");
  const p2 = (await write("/plans", { school: b, deadline: date(5), materials: "材料齐全" })).id;
  const p3 = (await write("/plans", { school: c })).id;
  await checkGroup("progress");
  await write("/actions/return", {}, { status: 422 });
  await counts([3, 0, 0]);
  await update(p1, "confirm", actual, { status: 422 });
  await write("", { status: "当期申请" });
  await update(p1, "confirm", { project }, { status: 422 });
  await update(p1, "confirm", { ...actual, submittedOn: date(1) }, { status: 422 });
  await write("/applications", { school: a, ...actual }, { status: 409 });
  const saved = (await svc()).version;
  // Force a late uniqueness failure on the plan revision after the application INSERT.
  await runtime.withTestDatabase(async (db) => {
    const sql =
      "INSERT INTO revisions(entity,entity_id,student_id,service_id,version,action,actor,actor_id,at,after) VALUES('application_plans',?,?,?,2,'fault','qa','qa','','{}')";
    await db.prepare(sql).bind(p1, studentId, id).run();
    try {
      await update(p1, "confirm", actual, { status: 409 });
    } finally {
      await db.prepare("DELETE FROM revisions WHERE entity_id=? AND action='fault'").bind(p1).run();
    }
  });
  assert.equal((await svc()).version, saved);
  await counts([3, 0, 0]);
  const key = randomUUID(),
    payload = { ...actual, expectedVersion: 1, serviceVersion: saved };
  const confirm = (k, patch = {}) =>
    call("plans/" + p1 + "/confirm", "POST", { ...payload, ...patch }, { key: k, binary: true });
  const race = await Promise.all([confirm(key), confirm(key)]);
  assert.deepEqual(
    race.map((r) => r.status),
    [200, 200],
  );
  const first = await race[0].json();
  assert.equal(first.id, (await race[1].json()).id);
  assert.equal(first.tailEvent, undefined);
  assert.equal((await call("applications/" + first.id)).guide, guide);
  await app(first.id, "", { guide: "not a url" }, { status: 422 });
  await app(first.id, "", { rejected: true });
  assert.equal((await call("applications/" + first.id)).rejected, true);
  await app(first.id, "", { admitted: true, received: today, rejected: true }, { status: 422 });
  await checkGroup("progress");
  assert.equal((await confirm(key, { program: "另一个项目" })).status, 409);
  assert.equal((await confirm(randomUUID())).status, 409);
  await counts([2, 1, 1]);
  await update(p2, "", { stage: "processing" });
  await update(p2, "", { remarks: "正在办理手续" });
  await update(p2, "", { stage: "submitted" }, { status: 422 });
  await update(p2, "", { admitted: true }, { status: 422 });
  await write("/plans", { school: b }, { status: 409 });
  await counts([1, 1, 1], 1);
  const three = await get();
  assert.deepEqual(schoolCounts(three.plans, three.applications).get(id), { planned: 1, processing: 1, submitted: 1 });
  const second = await update(p2, "confirm", actual);
  assert.equal((await call("applications/" + second.id)).submittedOn, today);
  await counts([1, 2, 1]);
  const mixed = await get();
  assert.deepEqual(schoolCounts(mixed.plans, mixed.applications).get(id), { planned: 1, processing: 0, submitted: 2 });
  await checkGroup("progress");
  const progressExport = await call("exports", "POST", { scope: "filtered", filters: { phase: "progress" } });
  assert.equal(progressExport.services.filter((x) => x.id === id).length, 1);
  assert.equal(progressExport.applications.find((a) => a.id === first.id).guide, guide);
  const rawSchools = (w) =>
    [w.plans, w.applications].map((rows) =>
      rows.filter((r) => r.serviceId === id).sort((a, b) => a.id.localeCompare(b.id)),
    );
  const beforeSwitch = await call("workspace?sync=1");
  await write("/actions/apply");
  await checkGroup("applying");
  const stageDelta = await call("workspace?since=" + beforeSwitch.cursor);
  assert.equal(stageDelta.data.services.find((s) => s.id === id).phase, "applying");
  assert.deepEqual(rawSchools(stageDelta.data), rawSchools(mixed));
  await update(p3, "cancel");
  await counts([0, 2, 1]);
  await checkGroup("applying");
  await app(second.id, "void", { reason: "误录" });
  assert.equal((await call("plans/" + p2)).stage, "processing");
  await counts([0, 1, 1], 1);
  await update(p2, "", { stage: "planned" });
  await counts([1, 1, 1]);
  await update(p3, "restore");
  await update(p3, "", { deadline: date(15) });
  const accepted = await app(first.id, "", { admitted: true, received: today, final: true });
  assert.equal(accepted.tailEvent, "admitted");
  assert.equal((await call("applications/" + first.id)).rejected, false);
  await checkGroup("applying", true);
  const filtered = await call("exports", "POST", { scope: "filtered", filters: { phase: "applying" } });
  assert.equal(filtered.services.filter((x) => x.id === id).length, 1);
  assert.equal(filtered.applications.find((a) => a.id === first.id).guide, guide);
  assert.equal(tokyoDay(new Date("2026-12-30T15:00:00Z")), "2026-12-31");
  await update(p2, "", { deadline: date(-1) });
  assert.equal((await plans()).find((p) => p.id === p2).deadline, date(-1));
  const other = { cookie: memberCookie };
  const denied = { ...other, status: 403 };
  const studentPath = "students/" + studentId;
  const profile = () => call(studentPath);
  const patchStudent = async (fields, opts = {}) => call(studentPath, "PATCH",
    { expectedVersion: (await profile()).version, ...fields }, opts);
  const manager = active("manager");
  const managerPath = "catalogs/manager/" + manager;
  const managerVersion = (await call(managerPath)).version;
  await call(managerPath, "PATCH", { expectedVersion: managerVersion, name: "变更学管" }, denied);
  await call(managerPath, "PATCH", { expectedVersion: managerVersion, active: false }, denied);
  await call(managerPath, "DELETE", { expectedVersion: managerVersion }, denied);
  await patchStudent({ manager }, denied);
  assert.equal((await profile()).manager, "");
  await patchStudent({ manager });
  const nextManager = (await call("catalogs/manager", "POST", { name: "改派学管验收" })).id;
  await patchStudent({ manager, location: "日本" }, other);
  assert.equal((await profile()).location, "日本");
  const assignedStudent = await profile();
  const assignedService = await svc();
  for (const next of ["", nextManager]) {
    await patchStudent({ manager: next }, denied);
    await write("", { major: "不应写入", student: { expectedVersion: assignedStudent.version, manager: next } }, denied);
  }
  assert.equal((await profile()).manager, manager);
  assert.equal((await profile()).version, assignedStudent.version);
  assert.equal((await svc()).version, assignedService.version);
  const servicePath = studentPath + "/services";
  await call(servicePath, "POST", { service: s }, denied);
  await call(servicePath, "POST", s, denied);
  await call("services", "POST", { studentId, service: s }, denied);
  const vacant = { ...s, teacher: "" };
  await call("services", "POST", { studentId, student: { manager: nextManager }, service: vacant }, denied);
  const newProfile = { name: "待分配独立建档", location: "日本", orderMonth: "2026-12" };
  const standalone = await call("students", "POST", newProfile, other);
  assert.equal((await call("students/" + standalone.id)).manager, "");
  const combined = await call("services", "POST", {
    student: { ...newProfile, name: "待分配一并建档" }, service: vacant,
  }, other);
  assert.equal((await call("students/" + combined.studentId)).manager, "");
  assert.equal((await call("services/" + combined.id)).teacher, "");
  assert.ok(!(await call("workspace", "GET", undefined, other)).planAccess.services.includes(combined.id));
  const replacement = active("teacher");
  const originalTeacher = (await svc()).teacher;
  assert.notEqual(replacement, originalTeacher);
  for (const teacher of [replacement, ""])
    await write("", { teacher }, { ...other, status: 403 });
  assert.equal((await svc()).teacher, originalTeacher);
  const roster = (await get()).catalogs.find(c => c.id === originalTeacher);
  await call("catalogs/teacher/"+originalTeacher, "PATCH", {expectedVersion:roster.version,name:"另一个名字"}, {...other,status:403});
  await call("catalogs/teacher/"+originalTeacher, "DELETE", {expectedVersion:roster.version}, {...other,status:403});
  // A named binding has priority over a different or missing display name.
  const map = JSON.stringify({[staff.id]: originalTeacher});
  const links = teacherLinks(map);
  assert.throws(() => teacherLinks(JSON.stringify({first:originalTeacher,second:originalTeacher})));
  assert.equal(responsibleTeacher(links, staff, [], [{...roster,active:false}]), "");
  assert.equal(responsibleTeacher(links, ownerAccess, [ownerAccess], [roster]), "");
  await runtime.configurePlans({...flags,APP_TEACHER_LINKS:map});
  const linked = await call("workspace","GET",undefined,other);
  assert.equal(linked.planAccess.teacher, originalTeacher);
  assert.equal(linked.planAccess.manager, false);
  assert.ok(linked.plans.some(p=>p.id===p2));
  assert.ok(linked.applications.some(a=>a.id===first.id));
  await update(p2, "", {remarks:"负责教务更新"}, other);
  await app(first.id, "", {remarks:"已递交核对"}, other);
  await write("", {teacher:replacement}, {...other,status:403});
  await runtime.configurePlans(flags);
  assert.ok(!(await call("workspace", "GET", undefined, other)).plans.some((p) => p.id === p2));
  await call("applications/" + first.id, "GET", undefined, { ...other, status: 403 });
  await call("plans/" + p2, "GET", undefined, { ...other, status: 403 });
  await update(p2, "", { stage: "processing" }, { ...other, status: 403 });
  assert.equal((await call(base, "GET", undefined, other)).phase, "applying");
  await write("/actions/return", {}, { ...other, status: 403 });
  const beforeReturn = await get();
  await write("/actions/return");
  await checkGroup("progress", true);
  assert.deepEqual(rawSchools(await get()), rawSchools(beforeReturn));
  await write("/actions/apply");
  await checkGroup("applying", true);
  await update(p2, "cancel", {}, { ...other, status: 403 });
  assert.ok(!(await call("exports", "POST", { scope: "full" }, other)).plans.some((p) => p.id === p2));
  assert.ok(
    !(await call("history/services/" + id, "GET", undefined, other)).some((r) => r.entity === "application_plans"),
  );
  await supervise(staff.id, true);
  const allocated = await call("services", "POST", {
    student: { ...newProfile, name: "主管首次分配", manager }, service: s,
  }, other);
  assert.equal((await call("students/" + allocated.studentId)).manager, manager);
  assert.equal((await call("services/" + allocated.id)).teacher, s.teacher);
  await patchStudent({ manager: nextManager }, other);
  assert.equal((await profile()).manager, nextManager);
  await write("", { student: { expectedVersion: (await profile()).version, manager: "" } }, other);
  assert.equal((await profile()).manager, "");
  assert.ok((await call("workspace", "GET", undefined, other)).plans.some((x) => x.id === p2));
  await write("", {teacher:replacement}, other);
  assert.equal((await svc()).teacher, replacement);
  await write("", {teacher:originalTeacher}, other);
  await update(p2, "", {remarks:"主管核对"}, other);
  await app(first.id, "void", { reason: "需核对" }, { ...other, status: 403 });
  const supervisorView = await call("workspace?sync=1", "GET", undefined, other);
  assert.equal(supervisorView.data.applications.find((a) => a.id === first.id).guide, guide);
  await supervise(staff.id, false);
  const appended = await call("students/" + allocated.studentId + "/services", "POST", { service: vacant }, other);
  assert.equal((await call("services/" + appended.id)).teacher, "");
  assert.equal((await call("students/" + allocated.studentId)).manager, manager);
  assert.equal((await call("services/" + allocated.id)).teacher, s.teacher);
  const restricted = await call("workspace?since=" + supervisorView.cursor, "GET", undefined, other);
  assert.equal(restricted.data.planAccess.manager, false);
  assert.ok(!restricted.data.applications.some((a) => a.serviceId === id));
  assert.ok(!restricted.data.plans.some((p) => p.serviceId === id));
  const again = await update(p2, "confirm", actual);
  assert.equal((await plans()).find((p) => p.id === p2).state, "converted");
  await app(again.id, "", { admitted: true, received: today, final: true });
  await checkGroup("applying", true);
  await update(p3, "", { deadline: today });
  await write("/actions/pause");
  await checkGroup("paused", true);
  await write("/actions/resume", { status: "当期申请" });
  await checkGroup("applying", true);
  await write("/actions/pause");
  await write("/actions/resume", { status: "当期申请", phase: "progress" });
  await checkGroup("progress", true);
  await write("/actions/apply");
  await write("", { status: "延期", targets: ["2028-04"] });
  assert.equal((await plans()).find((p) => p.id === p3).deadline, today);
  assert.equal((await call("applications/" + first.id)).submittedOn, today);
  await call(base + "/application", "DELETE", { studentId, expectedVersion: (await svc()).version });
  assert.equal((await plans()).length, 0);
  await call("deleted-application-services/" + id + "/restore", "POST", {
    expectedVersion: (await call("deleted-application-services")).find((x) => x.id === id).version,
  });
  await checkGroup("applying", true);
  const close = () => write("/actions/close", { kind: "admission" });
  assert.equal((await close()).performancePending, true);
  await checkGroup("completed", true);
  await write("/actions/reopen");
  await checkGroup("applying", true);
  await close();
  const include = async (opts) =>
    call(
      base + "/performance",
      "PUT",
      {
        expectedVersion: (await svc()).version,
        decision: "include",
        recipients: { teacher: s.teacher, manager: null },
      },
      opts,
    );
  await include();
  assert.equal((await svc()).rewards.teacher.month, today.slice(0, 7));
  await include({ status: 422 });
  for (const target of ["2028-04", "2028-10"]) {
    const sv = await call("students/" + studentId + "/services", "POST", {
      service: { ...s, original: [target], status: "当期申请" },
    });
    const path = "services/" + sv.id;
    await call(path + "/plans", "POST", { school: a, professorId: "711", expectedVersion: 1 }, { status: 422 });
    const record = (program, version, opts) =>
      call(path + "/applications", "POST", { ...actual, school: a, program, expectedVersion: version }, opts);
    const direct = await record("机械", 1);
    await record("机械", 2, { status: 409 });
    await record("电子", 2);
    await call("applications/" + direct.id + "/withdraw", "POST", {
      expectedVersion: 1,
      serviceVersion: 3,
      reason: "本人撤回",
      withdrawnOn: today,
    });
  }
  const w = await get(),
    services = w.services.filter((s) => s.studentId === studentId);
  const r = studentStatistics({ ...w, services }, "all", "teacher");
  assert.equal(r.submitted.members.size, 1);
  assert.deepEqual(
    r.targets.map((t) => [t.formal, t.submitted.members.size]),
    [
      [4, 1],
      [2, 1],
    ],
  );
  assert.equal(r.months.get(today.slice(0, 7)), 6);
  const exp = await call("exports", "POST", { scope: "full" });
  assert.ok(exp.plans.some((p) => p.id === p3));
  assert.ok(exp.applications.some((a) => a.id === second.id && a.voided));
  const added = await call("students/" + studentId + "/services", "POST", { service: s, plans: [{ school: a, stage: "processing" }] });
  assert.ok((await get()).plans.some((p) => p.serviceId === added.id && p.stage === "processing"));
  assert.equal((await call("services/" + added.id)).phase, "progress");
  const directService = (
    await call("students/" + studentId + "/services", "POST", {
      service: { ...s, status: "当期申请" },
      phase: "applying",
      applications: [{ school: b, ...actual, guide }],
    })
  ).id;
  const direct = (await get()).applications.find((a) => a.serviceId === directService);
  assert.equal((await call("services/" + directService)).phase, "applying");
  await call("applications/" + direct.id + "/withdraw", "POST", {
    expectedVersion: 1,
    serviceVersion: 1,
    withdrawnOn: today,
    reason: "撤回",
  });
  assert.equal((await call("services/" + directService)).phase, "applying");
  const erroneous = await call("services/" + directService + "/applications", "POST", {
    ...actual,
    school: c,
    expectedVersion: 2,
  });
  await call("applications/" + erroneous.id + "/void", "POST", {
    expectedVersion: 1,
    serviceVersion: 3,
    reason: "误录",
  });
  assert.equal((await call("services/" + directService)).phase, "applying");
  await call(
    "students/" + studentId + "/services",
    "POST",
    { service: { ...s, status: "当期申请" }, applications: [{ school: a, project }] },
    { status: 422 },
  );
  const teaching = w.services.find((x) => x.serviceType === "teaching");
  if (teaching)
    await call(
      "services/" + teaching.id + "/plans",
      "POST",
      { school: a, expectedVersion: teaching.version },
      { status: 422 },
    );
  const priorOff = await get();
  await runtime.configurePlans({});
  const off = await get();
  assert.equal(off.plans, undefined);
  assert.equal(off.services.find((s) => s.id === added.id).phase, "progress");
  assert.equal(off.services.find((s) => s.id === directService).phase, "applying");
  assert.ok(off.applications.every((a) => !a.guide));
  const facts = (w) =>
    w.applications.map((a) => [a.id, a.school, a.voided, a.submittedOn, a.admitted, a.withdrawnOn]).sort();
  assert.deepEqual(facts(off), facts(priorOff));
  assert.ok(off.applications.every((a) => !a.professor && !a.remarks));
  assert.deepEqual(
    off.services.map((s) => [s.id, s.rewards, s.performance, s.tailPayment]).sort(),
    priorOff.services.map((s) => [s.id, s.rewards, s.performance, s.tailPayment]).sort(),
  );
  await write("/plans", { school: a }, { status: 403 });
  console.log("A01–A12 application plan checks passed", id);
}
