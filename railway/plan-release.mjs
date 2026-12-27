import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { responsibleTeacher, teacherLinks } from "../lib/profile/teacher-links.mjs";

// Take one private recovery copy on the application volume, before migration 013.
// Keep names, mail, credentials and workbooks out of the release log.
async function capture(client) {
  const read = async (sql) => (await client.query(sql)).rows;
  const services = await read("SELECT * FROM services ORDER BY id");
  const applications = await read("SELECT * FROM applications ORDER BY id");
  const hidden = await read(`SELECT id FROM services WHERE id IN (SELECT service_id FROM deleted_services)
    OR student_id IN (SELECT student_id FROM deleted_students) ORDER BY id`);
  const crm = await read("SELECT service_id,state FROM crm.profile_service_tail_payments ORDER BY service_id");
  const excluded = new Set(hidden.map((r) => r.id));
  const active = new Map(
    services
      .filter((s) => !excluded.has(s.id) && JSON.parse(s.data).serviceType !== "teaching")
      .map((s) => [s.id, s]),
  );
  const formal = applications.filter((a) => {
    const row = JSON.parse(a.data);
    return active.has(a.service_id) && !row.voided && row.school?.trim();
  });
  const summary = {
    formal: formal.length,
    students: new Set(formal.map((a) => active.get(a.service_id).student_id)).size,
    admissions: formal.filter((a) => JSON.parse(a.data).admitted).length,
    rewarded: [...active.values()].filter((s) =>
      Object.values(JSON.parse(s.data).rewards || {}).some((r) => r?.confirmed),
    ).length,
  };
  return { services, applications, hidden, crm, summary };
}
export async function beforePlanMigration(client, directory) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('sprofile.writes'))");
  const snapshot = await capture(client);
  const folder = join(directory, "plan-recovery");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const name = "pre-013-" + Date.now() + "-" + randomUUID() + ".json.gz";
  const raw = JSON.stringify(snapshot);
  writeFileSync(join(folder, name), gzipSync(raw), { flag: "wx", mode: 0o600, flush: true });
  if (gunzipSync(readFileSync(join(folder, name))).toString() !== raw)
    throw Error("Plan recovery verification failed");
  console.info("APP_PLAN_CHECKPOINT", name, JSON.stringify(snapshot.summary));
  return async () => {
    const next = await capture(client);
    if (JSON.stringify(next) !== raw) throw Error("Plan migration changed historical data, refusing release");
    console.info("APP_PLAN_VERIFIED schema=sprofile historicalDiff=0", JSON.stringify(next.summary));
  };
}

export async function reportPlanRollout(client) {
  const logins = (process.env.APP_PLAN_USERS || "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
  if (!logins.length) return;
  const links = teacherLinks(process.env.APP_TEACHER_LINKS);
  const { rows: users } = await client.query(
    `SELECT id,name,role,(SELECT count(*)=1 FROM "user" v WHERE coalesce(v.banned,0)=0 AND v.name=u.name) AS unique_name
       FROM "user" u WHERE coalesce(u.banned,0)=0 AND u.username=ANY($1::text[])`,
    [logins],
  );
  const { rows: teachers } = await client.query(
    "SELECT id,data::jsonb->>'name' AS name FROM catalogs WHERE kind='teacher' AND data::jsonb->>'active'='true' AND (data::jsonb->>'deleted') IS DISTINCT FROM 'true'",
  );
  const catalog = teachers.map(t => ({ ...t, active: true }));
  const assigned = users.filter(u => responsibleTeacher(links, u, u.unique_name ? [u] : [], catalog));
  const bound = assigned.filter(u => links.has(u.id)).map(u => links.get(u.id));
  const { rows: [counts] } = await client.query(
    `SELECT count(DISTINCT data::jsonb->>'teacher')::int AS covered,
            count(*)::int AS in_progress
       FROM services s WHERE data::jsonb->>'teacher'=ANY($1::text[])
        AND data::jsonb->>'phase' IN ('progress','applying')
        AND (data::jsonb->>'serviceType') IS DISTINCT FROM 'teaching'
        AND NOT EXISTS (SELECT 1 FROM deleted_students d WHERE d.student_id=s.student_id)
        AND NOT EXISTS (SELECT 1 FROM deleted_services d WHERE d.service_id=s.id)`, [bound],
  );
  const enabled = process.env.APP_PLAN_ENABLED === "1";
  console.info(
    "APP_PLAN_ROLLOUT",
    JSON.stringify({
      enabled,
      requested: logins.length,
      matched: users.length,
      // TYAI supervision is checked on each request, not stored in the base role.
      localManagers: users.filter(u => ["admin","admin_academic_supervisor","academic_supervisor"].includes(u.role)).length,
      assigned: assigned.length,
      configuredBindings: links.size,
      matchedBindings: bound.length,
      ...counts,
    }),
  );
}
