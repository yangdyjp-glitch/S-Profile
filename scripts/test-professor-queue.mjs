import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { createMail } from "../railway/mail.mjs";
import { mailStore } from "../railway/mail-store.mjs";
import { openStorage } from "../railway/storage.mjs";
import { digest } from "../railway/professor-ai.mjs";
import { assemble } from "../railway/catalog-sync.mjs";
import { snapshot, change } from "../railway/professor-store.mjs";

if (process.env.PROFESSOR_TEST_PG_URL) {
  const url = new URL(process.env.PROFESSOR_TEST_PG_URL);
  assert(url.hostname === "127.0.0.1" && url.pathname.startsWith("/sprofile_test_"));
}
const dir = mkdtempSync(join(tmpdir(),"pending-professors-"));
const secret = randomBytes(48).toString("hex");
const storage = await openStorage(dir, process.env.PROFESSOR_TEST_PG_URL);
const db = storage.DB;
const write = (sql,...values) => db.prepare(sql).bind(...values).run();
const app = createMail(dir,secret,db,{}, {env:{PROFESSOR_RECOMMEND:"1"}});
const local = mailStore(join(dir,"application-mail.sqlite"),secret);
const admin={id:"A",role:"admin",name:"管理员"}, manager={id:"M",role:"user",name:"学管"},
  teacher={id:"T",role:"user",name:"教务"}, other={id:"O",role:"user",name:"其他"};
async function api(actor,action,params={},expected=200) {
  const input={student:"S",service:"a",action,...params};
  const method=["save","queue-add","queue-remove"].includes(action) ? "POST" : "GET";
  const res=await app.handle(new Request("https://example.invalid/api/mail/directory?"+new URLSearchParams(input),{method}),actor,async()=>input);
  const body=await res.json();
  assert.equal(res.status,expected,JSON.stringify(body).slice(0,200));
  return body;
}
try {
  for (const {id,name} of [admin,manager,teacher,other]) {
    await write('INSERT INTO "user"(id,name,email,created_at,updated_at,banned) VALUES(?,?,?,0,0,0)',id,name,id+"@test.invalid");
    await write("INSERT INTO catalogs(id,data,version,updated_at,kind,name_key) VALUES(?,?,1,'',?,?)",id,JSON.stringify({name,active:true}),id==="M"?"manager":"teacher",id);
  }
  await write("INSERT INTO students(id,data,version,updated_at,identity) VALUES(?,?,1,'',?)","S",JSON.stringify({name:"学生",manager:"M"}),"S");
  for (const id of ["a","b","c"])
    await write("INSERT INTO services(id,data,version,updated_at,student_id) VALUES(?,?,1,'',?)",id,
      JSON.stringify({teacher:id==="b"?"O":"T",serviceType:id==="c"?"teaching":"application",phase:"progress"}),"S");
  await write("INSERT INTO professor_runs(id,started,data) VALUES('catalog:live',0,?)",JSON.stringify({scope:digest(["application-school-v1"])}));
  const row={school:"大学",faculty:"工学研究科",name:"甲",email:"a@example.org",lab:"https://example.org/lab",major:"工学"};
  const source={...row,name:"乙",email:"b@example.org",catalog:true,hash:"h",file:"f",sheet:"表",row:1,modified:""};
  await change(db,await snapshot(db),{actor:"A",action:"test",reason:"test"},s=>Object.assign(s,assemble(s,[{id:"f"}],[source],new Map())));
  const rec=await api(admin,"recommend");
  const picked=rec.candidates[0].id;
  await api(admin,"save",{seq:rec.seq,ids:[picked]});
  assert.equal((await api(teacher,"queue-count")).count,1);
  assert.equal((await api(manager,"queue")).people[0].id,picked);
  assert.equal((await api(other,"queue-count")).allowed,false);
  await api(teacher,"queue",{service:"b"},403);
  await api(manager,"queue",{service:"c"},403);
  await api(manager,"queue",{student:"wrong"},403);
  await api(other,"queue-add",{rows:[row]},403);
  await api(manager,"queue-add",{rows:[row,{...row,email:"bad@example.org"}]},409);
  await api(manager,"queue-add",{rows:[{...row,email:"info@example.org"}]},422);
  await api(manager,"queue-add",{rows:[{...row,lab:""}]},422);
  assert.equal((await api(admin,"list")).people.length,1);
  assert.deepEqual(await api(manager,"queue-add",{rows:[row,row]}),{added:1,created:1,skipped:1});
  const p=(await api(manager,"queue")).people.find(p=>p.manual);
  assert.equal(p.status,"待核实");
  assert.deepEqual((await api(manager,"detail",{id:p.id})).profile,{...p,extra:[]});
  assert.equal((await api(manager,"queue-find",{q:"甲",service:"b"})).people[0].id,p.id);
  assert.equal((await api(manager,"queue-count",{service:"b"})).count,0);
  assert.deepEqual(await api(other,"queue-add",{rows:[row],service:"b"}),{added:1,created:0,skipped:0});
  const state=await snapshot(db);
  const keep=assemble(state,[],[],new Map());
  assert.deepEqual(keep.choices.get("a").ids,[p.id]);
  const match=assemble(state,[{id:"f"}],[{...source,...row}],new Map());
  assert.deepEqual([...match.people.keys()],[p.id]);
  assert.equal(local.all("SELECT id FROM messages").length,0);
  local.run("INSERT INTO contacts(id,student,service,address) VALUES(1,'S','a',?)",row.email);
  local.run("INSERT INTO messages(id,dir,service,kind) VALUES(1,'out','a','sent')");
  local.run("INSERT INTO links VALUES(1,1)");
  assert.equal((await api(manager,"queue-count")).count,1);
  assert.equal((await api(other,"queue-count",{service:"b"})).count,1);
  await api(manager,"queue-remove",{id:picked});
  assert.equal((await api(teacher,"queue-count")).count,0);
  assert.equal((await api(teacher,"queue-find")).people[0].id,picked);
  assert.equal((await api(teacher,"queue-add",{ids:[picked]})).added,1);
  assert.equal((await api(admin,"list")).people.length,2);
  const rows = Array.from({length:50}, (_,i) => ({
    ...row, name:"教授"+i, email:"prof"+i+"@example.org", intro:"研究方向".repeat(150)
  }));
  await api(manager,"queue-add",{rows:[...rows, row]},422);
  await api(manager,"queue-add",{rows:rows.with(49,{...rows[49],email:row.email})},409);
  assert.equal((await api(admin,"list")).people.length,2);
  assert.deepEqual(await api(manager,"queue-add",{rows}),{added:50,created:50,skipped:0});
  assert.deepEqual(await api(manager,"queue-add",{rows}),{added:0,created:0,skipped:50});
  assert.equal((await api(teacher,"queue-count")).count,51);
  const pending = (await api(teacher,"queue")).people.slice(1);
  assert.deepEqual(pending.map(p=>p.email),rows.map(r=>r.email));
  assert.equal((await api(admin,"list")).people.length,52);
  assert.equal((await api(other,"queue-count",{service:"b"})).count,1);
  assert.equal(local.all("SELECT id FROM messages").length,1);
  console.log("Professor queue passed: 50 new, 50 duplicates skipped, 51 rejected, atomic conflict, scope, sync and sent");
} finally {
  local.close();
  app.close();
  await storage.close();
  rmSync(dir,{recursive:true,force:true});
}
