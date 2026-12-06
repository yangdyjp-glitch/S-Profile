import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempDisposable, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";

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
      const note = {serviceId:'notes-service',kind:'progress',date,recorded,body:'跟进 '+id,...extra};
      await client.query("INSERT INTO entries(id,data,version,updated_at,student_id) VALUES($1,$2,1,'','notes-student')",
        ['test-'+id,JSON.stringify(note)]);
    }
    const read = async () => (await client.query("SELECT feedback FROM crm_service_feedback WHERE service_id='notes-service'")).rows[0].feedback;
    const history = await read();
    assert.deepEqual(history.recentFollowUps.map(n => n.id), ['test-7','test-6','test-5','test-4','test-3']);
    assert.deepEqual(history.latest, history.recentFollowUps[0]);
    assert.equal(history.latest.date, '2026-10-05');
    await client.query("UPDATE entries SET data=jsonb_set(data::jsonb,'{voided}','true')::text WHERE id='test-7'");
    assert.deepEqual((await read()).recentFollowUps.map(n => n.id), ['test-6','test-5','test-4','test-3','test-2']);
    await client.query("UPDATE services SET data=jsonb_set(data::jsonb,'{phase}','\"applying\"')::text WHERE id='notes-service'");
    assert.deepEqual((await read()).recentFollowUps.map(n => n.id), ['test-app']);
    await client.query("UPDATE entries SET data=(data::jsonb || $1::jsonb)::text WHERE id='test-app'",
      [JSON.stringify({date:'', rawDate:'出愿情况 · 原文月日，年份待核'})]);
    const undated = await read();
    assert.deepEqual(undated.latest, {id:'test-app', date:'', body:'跟进 app'});
    assert.deepEqual(undated.recentFollowUps, [undated.latest]);
    await client.query("UPDATE entries SET data=jsonb_set(data::jsonb,'{voided}','true')::text WHERE id='test-app'");
    assert.deepEqual((await read()).recentFollowUps, []);
    assert.equal((await read()).latest, null);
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
    for (const mode of ["fresh", "cutover"]) {
      const db = "sprofile_test_" + mode;
      await admin.query("CREATE DATABASE " + db);
      const owner = new pg.Client({ connectionString: url("sprofile_test_owner", db) });
      await owner.connect();
      try {
        await owner.query("CREATE SCHEMA sprofile; GRANT USAGE, CREATE ON SCHEMA sprofile TO sprofile_test_app");
      } finally {
        await owner.end();
      }
      const args = ["--import", "./scripts/sites-env.mjs", "./scripts/test-profile.mjs", "--railway"];
      if (mode === "cutover") args.push("--cutover");
      command(process.execPath, args, {
        env: { ...process.env, SPROFILE_TEST_PG_URL: url("sprofile_test_app", db) },
      });
      await checkRecentFeedback(url("sprofile_test_app", db));
    }
  } finally {
    await admin.end();
  }
} finally {
  if (running) command("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
  await scratch.remove();
}
