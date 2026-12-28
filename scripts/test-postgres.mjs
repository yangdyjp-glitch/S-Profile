import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { initializePostgres } from "../railway/postgres-migrations.mjs";
import { mkdtempDisposable, writeFile, readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { checkCrmOrderAccess } from "./test-crm-order-access.mjs";

const scratch = await mkdtempDisposable(join(tmpdir(), "sprofile-pg-"));
const data = join(scratch.path, "cluster");
const password = randomBytes(32).toString("hex");
const passwordFile = join(scratch.path, "init-password");
await writeFile(passwordFile, password, { mode: 0o600 });
const listener = createServer();
await new Promise((ready) => listener.listen(0, "127.0.0.1", ready));
const port = listener.address().port;
await new Promise((done) => listener.close(done));
function command(name, args, options = {}) {
  const result = spawnSync(name, args, { stdio: "inherit", windowsHide: true, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(name + " exited with " + result.status);
}
const url = (user, db) => `postgresql://${user}:${password}@127.0.0.1:${port}/${db}`;
async function checkRecentFeedback(connectionString) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL search_path=sprofile");
    await client.query(`INSERT INTO students(id,data,version,updated_at,identity)
      VALUES ('notes-student','{"name":"跟进测试"}',1,'','notes-test');
      INSERT INTO services(id,data,version,updated_at,student_id)
      VALUES ('notes-service','{"phase":"progress","projects":[]}',1,'','notes-student'),
             ('other-service','{"phase":"progress","projects":[]}',1,'','notes-student')`);
    for (const [id, date, recorded, extra] of [
      ['1','2026-10-01','1'], ['2','2026-10-02','1'], ['3','2026-10-03','1'], ['4','2026-10-04','1'],
      ['5','2026-10-05','1'], ['6','2026-10-05','2'], ['7','2026-10-05','2'],
      ['void','2026-12-01','1',{voided:true}], ['blank','2026-12-01','1',{body:''}],
      ['other','2026-12-01','1',{serviceId:'other-service'}], ['unassigned','2026-12-01','1',{serviceId:''}],
      ['app','2026-11-01','1',{kind:'application'}],
    ]) {
      const stamp = '2026-11-01T00:00:0' + recorded + '.000Z';
      const note = {serviceId:'notes-service',kind:'progress',date,recorded:stamp,body:'跟进 '+id,...extra};
      await client.query("INSERT INTO entries(id,data,version,updated_at,student_id) VALUES($1,$2,1,$3,'notes-student')",
        ['test-'+id,JSON.stringify(note),stamp]);
    }
    const read = async (id = 'notes-service') => (await client.query("SELECT feedback FROM crm_service_feedback WHERE service_id=$1", [id])).rows[0].feedback;
    const revision = (entity, id, version, at, before, after) => client.query(
      `INSERT INTO revisions(entity,entity_id,student_id,service_id,version,action,actor,actor_id,at,before,after)
       VALUES($1,$2,'notes-student',$3,$4,'test','test','test',$5,$6,$7)`,
      [entity, id, entity === 'services' ? id : 'notes-service', version, at, before && JSON.stringify(before), JSON.stringify(after)]);
    const history = await read();
    assert.equal(history.teachingTime, undefined);
    assert.deepEqual(history.recentFollowUps.map(n => n.id), ['test-7','test-6','test-5','test-4','test-3']);
    assert.deepEqual(history.latest, history.recentFollowUps[0]);
    assert.equal(history.latest.date, '2026-10-05');
    assert.equal(history.latest.updatedAt, '2026-11-01T00:00:02.000Z');
    await client.query("UPDATE entries SET data=jsonb_set(data::jsonb,'{voided}','true')::text WHERE id='test-7'");
    assert.deepEqual((await read()).recentFollowUps.map(n => n.id), ['test-6','test-5','test-4','test-3','test-2']);
    await client.query("UPDATE services SET data=jsonb_set(data::jsonb,'{phase}','\"applying\"')::text WHERE id='notes-service'");
    assert.deepEqual((await read()).recentFollowUps.map(n => n.id), ['test-app']);
    const importedAt = '2026-11-01T00:00:01.000Z', linkedAt = '2026-11-02T01:00:00.000Z', editedAt = '2026-11-03T02:00:00.000Z';
    const imported = {date:'', rawDate:'出愿情况 · 原文月日，年份待核', body:'跟进 app', source:'sheet!A1'};
    const linked = {...imported, serviceId:'notes-service'};
    await revision('entries', 'test-app', 1, importedAt, null, imported);
    await revision('entries', 'test-app', 2, linkedAt, imported, linked);
    await client.query("UPDATE entries SET data=(data::jsonb || $1::jsonb)::text,version=2,updated_at=$2 WHERE id='test-app'",
      [JSON.stringify(linked), linkedAt]);
    const undated = await read();
    assert.deepEqual(undated.latest, {id:'test-app', date:'', body:'跟进 app', updatedAt:importedAt, updatedByImport:true});
    assert.deepEqual(undated.recentFollowUps, [undated.latest]);
    const edited = {...linked, body:'已更正'};
    await revision('entries', 'test-app', 3, editedAt, linked, edited);
    await client.query("UPDATE entries SET data=(data::jsonb || $1::jsonb)::text,version=3,updated_at=$2 WHERE id='test-app'",
      [JSON.stringify(edited), editedAt]);
    assert.deepEqual((await read()).latest, {id:'test-app', date:'', body:'已更正', updatedAt:editedAt, updatedByImport:false});
    await client.query("UPDATE entries SET data=jsonb_set(data::jsonb,'{voided}','true')::text WHERE id='test-app'");
    assert.deepEqual((await read()).recentFollowUps, []);
    assert.equal((await read()).latest, null);
    const lesson = {id:'lesson-1',date:'2026-10-01',body:'授课总结',minutes:45,teacher:'测试',voided:false};
    const first = {serviceType:'teaching',teaching:{lessons:[lesson]}};
    const second = {...first,teaching:{totalMinutes:4800,openingMinutes:3600,
      lessons:[lesson,{...lesson,id:'lesson-2',updatedAt:editedAt},{...lesson,id:'voided',voided:true}]}};
    await revision('services', 'other-service', 1, importedAt, null, first);
    await revision('services', 'other-service', 2, editedAt, first, second);
    await client.query("UPDATE services SET data=$1,version=2,updated_at=$2 WHERE id='other-service'",
      [JSON.stringify(second), editedAt]);
    const feedback = await read('other-service');
    assert.deepEqual(feedback.teachingTime, {totalMinutes:4800,openingMinutes:3600});
    assert.deepEqual(feedback.lessons.map(l => [l.id,l.updatedAt]),
      [['lesson-2',editedAt],['lesson-1',importedAt]]);
    await client.query("UPDATE services SET data=(data::jsonb #- '{teaching,lessons}')::text WHERE id='other-service'");
    assert.equal((await read('other-service')).teachingTime, undefined);
    const visible = async () => (await client.query("SELECT service_id FROM crm_service_feedback WHERE service_id IN ('notes-service','other-service') ORDER BY service_id")).rows.map(r => r.service_id);
    await client.query("INSERT INTO deleted_services VALUES('notes-service','2026-11-04','测试')");
    assert.deepEqual(await visible(), ['other-service']);
    const hiddenNotes = (await client.query("SELECT id FROM deleted_service_entries")).rows.map(r => r.id);
    assert(hiddenNotes.includes("test-1") && !hiddenNotes.includes("test-unassigned") && !hiddenNotes.includes("test-other"));
    await client.query("INSERT INTO deleted_students VALUES('notes-student','2026-11-05','测试')");
    assert.deepEqual(await visible(), []);
    await client.query("DELETE FROM deleted_students WHERE student_id='notes-student'");
    assert.deepEqual(await visible(), ['other-service']);
    await client.query("DELETE FROM deleted_services WHERE service_id='notes-service'");
    assert.deepEqual(await visible(), ['notes-service','other-service']);
  } finally {
    await client.query("ROLLBACK");
    await client.end();
  }
}
let running = false;
try {
  command("initdb", ["-D", data, "--username=sprofile_test_owner", "--auth=scram-sha-256",
    "--encoding=UTF8", "--no-locale", "--no-sync", "--pwfile=" + passwordFile]);
  command("pg_ctl", ["-D", data, "-l", join(scratch.path, "postgres.log"), "-o",
    "-h 127.0.0.1 -p " + port, "-w", "start"]);
  running = true;
  const admin = new pg.Client({ connectionString: url("sprofile_test_owner", "postgres") });
  await admin.connect();
  try {
    await admin.query("CREATE ROLE sprofile_test_app LOGIN PASSWORD '" + password + "'");
    // A populated PostgreSQL release at 012, separate from the empty and SQLite fixtures.
    await admin.query("CREATE DATABASE sprofile_test_upgrade");
    const upgrade=new pg.Client({connectionString:url("sprofile_test_owner","sprofile_test_upgrade")});
    await upgrade.connect();
    try {
      await upgrade.query("CREATE SCHEMA sprofile; SET search_path=sprofile; CREATE SCHEMA crm; CREATE TABLE crm.profile_service_tail_payments(service_id text PRIMARY KEY,state text NOT NULL); CREATE TABLE sprofile_migrations(name text PRIMARY KEY)");
      for (const file of ["001-initial.sql","007-deleted-students.sql","008-deleted-services.sql","012-professors.sql"]) {
        await upgrade.query(await readFile(new URL("../railway/postgres/"+file,import.meta.url),"utf8"));
        await upgrade.query("INSERT INTO sprofile_migrations VALUES($1)",[file]);
      }
      await upgrade.query(`INSERT INTO sprofile_migrations VALUES('railway-sqlite-transfer-v1');
        INSERT INTO students VALUES ('st','{}',1,'','test');
        INSERT INTO services VALUES ('sv','{"phase":"progress","projects":[],"rewards":{"teacher":{"confirmed":true,"month":"2025-01"}}}',1,'','st');
        INSERT INTO applications VALUES ('a','{"school":"test","admitted":true}',1,'','sv');
        INSERT INTO crm.profile_service_tail_payments VALUES ('sv','pending')`);
      await initializePostgres(upgrade,scratch.path);
      await initializePostgres(upgrade,scratch.path);
      assert.deepEqual((await upgrade.query("SELECT data FROM applications")).rows,[{data:'{"school":"test","admitted":true}'}]);
      assert.equal((await upgrade.query("SELECT count(*)::int AS n FROM application_plans")).rows[0].n,0);
    } finally {await upgrade.end();}
    for (const mode of ["fresh", "cutover"]) {
      const db = "sprofile_test_" + mode;
      await admin.query("CREATE DATABASE " + db);
      const owner = new pg.Client({ connectionString: url("sprofile_test_owner", db) });
      await owner.connect();
      try {
        await owner.query("CREATE SCHEMA sprofile; GRANT USAGE, CREATE ON SCHEMA sprofile TO sprofile_test_app");
        await owner.query(`CREATE SCHEMA crm;
          CREATE TABLE crm.profile_service_tail_payments(service_id text PRIMARY KEY,state text NOT NULL);
          GRANT USAGE ON SCHEMA crm TO sprofile_test_app;
          GRANT SELECT ON crm.profile_service_tail_payments TO sprofile_test_app`);
      } finally {
        await owner.end();
      }
      const args = ["--import", "./scripts/sites-env.mjs", "./scripts/test-profile.mjs", "--railway"];
      if (mode === "cutover") args.push("--cutover");
      command(process.execPath, args, {
        env: { ...process.env, SPROFILE_TEST_PG_URL: url("sprofile_test_app", db) },
      });
      await checkRecentFeedback(url("sprofile_test_app", db));
      if (mode === "fresh") await checkCrmOrderAccess(url("sprofile_test_owner", db), url("sprofile_test_app", db), scratch.path);
      command(process.execPath, [mode === "fresh" ? "scripts/test-professor-directory.mjs" : "scripts/test-professor-queue.mjs"], {
        env: { ...process.env, PROFESSOR_TEST_PG_URL: url("sprofile_test_app", db) },
      });
    }
  } finally {
    await admin.end();
  }
} finally {
  if (running) command("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
  await scratch.remove();
}
