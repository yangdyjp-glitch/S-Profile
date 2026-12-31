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
import { catalogPages } from "../railway/professor-pages.mjs";
import ExcelJS from "exceljs";
import { professorHeaders, parseProfessorWorkbook, workbookError, workbookPrompt } from "../lib/profile/professor-workbook.ts";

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
  const method=["save","queue-add","queue-remove","edit"].includes(action) ? "POST" : "GET";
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
  local.run("INSERT INTO messages(id,dir,service,kind,recipients) VALUES(1,'out','a','sent',?)",JSON.stringify([row.email]));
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
  // Exercise the actual browser parser, then feed the result to the same endpoint used on drop.
  await write("INSERT INTO services(id,data,version,updated_at,student_id) VALUES(?,?,1,'',?)","file",
    JSON.stringify({teacher:"T",serviceType:"application",phase:"progress"}),"S");
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("待发教授");
  sheet.addRow(professorHeaders);
  assert(workbookPrompt("file").includes(professorHeaders.join(" | ")));
  const excel = async () => new File([await book.xlsx.writeBuffer()], "待发教授.xlsx");
  await assert.rejects(parseProfessorWorkbook(await excel(),"file"),/没有教授资料/);
  const sparse = new ExcelJS.Workbook();
  const tab = sparse.addWorksheet("待发教授");
  const parseSparse = async () => parseProfessorWorkbook(new File([await sparse.xlsx.writeBuffer()],"sparse.xlsx"),"file");
  tab.addRow(professorHeaders);
  tab.getCell("X1082").font = {bold:true};
  tab.getCell("A3").value = "  \t　";
  tab.getRow(4).hidden = true;
  await assert.rejects(parseSparse(),/没有教授资料/);
  tab.getRow(2).values = ["file","甲",row.school,row.faculty,row.email,"","","",row.lab];
  tab.getRow(500).values = ["file","乙",row.school,row.faculty,"b@example.org","","","",row.lab];
  const parsed = await parseSparse();
  assert.deepEqual(parsed.rowNumbers,[2,500]);
  assert.deepEqual(parsed.rows.map(p=>p.name),["甲","乙"]);
  assert.equal(workbookError("第 2 条邮箱冲突",parsed.rowNumbers),"Excel 第 500 行邮箱冲突");
  assert.equal(workbookError("服务不符",parsed.rowNumbers),"服务不符");
  tab.getRow(500).hidden = true;
  await assert.rejects(parseSparse(),/500 行已隐藏/);
  tab.getRow(500).hidden = false;
  tab.getCell("N501").value = "备注";
  await assert.rejects(parseSparse(),/N501/);
  tab.getCell("N501").value = null;
  tab.getCell("E500").value = "";
  await assert.rejects(parseSparse(),/500 行缺少教授邮箱/);
  tab.getCell("E500").value = "b@example.org";
  tab.getCell("A500").value = "other";
  await assert.rejects(parseSparse(),/500 行申请服务编号/);
  for (let i=0; i<300; i++) sheet.addRow(["file", "老师"+i, row.school, row.faculty,
    "teacher"+i+"@example.org", "工学", "准教授", "研究室", row.lab, "", "环境", "水文学", "简介"]);
  const file = await excel();
  const {rowNumbers,...data} = await parseProfessorWorkbook(file, "file");
  assert.equal(rowNumbers[299],301);
  assert.equal(data.rows.length,300);
  assert.equal(data.rows[299].intro,"简介");
  await assert.rejects(parseProfessorWorkbook(file,"b"),/编号/);
  await assert.rejects(parseProfessorWorkbook(new File([file],"名单.xls"),"file"),/xlsx/);
  await assert.rejects(parseProfessorWorkbook(new File(["[]"],"名单.xlsx"),"file"),/读取/);
  await api(manager,"queue-add",{...data,service:"a"},409);
  const payload = {service:"file",...data};
  assert.deepEqual(await api(manager,"queue-add",payload),{added:300,created:300,skipped:0});
  assert.deepEqual(await api(manager,"queue-add",payload),{added:0,created:0,skipped:300});
  assert.equal((await api(teacher,"queue-count",{service:"file"})).count,300);
  assert.equal((await api(admin,"list")).people.length,352);
  assert.equal((await api(admin,"queue-count")).recommend,true);
  assert(!("recommend" in await api(teacher,"queue-count")));
  const first = await api(teacher,"list",{page:"0"});
  assert.equal(first.total,352);
  assert.equal(first.people.length,40);
  assert.equal((await api(admin,"list",{page:"8"})).people.length,32);
  await api(teacher,"list",{page:"-1"},422);
  assert.deepEqual((await api(teacher,"list",{schools:"1"})).schools,[row.school]);
  const filtered = await api(teacher,"list",{page:"0",q:"ＴＥＡＣＨＥＲ 299",school:row.school,status:"待核实"});
  assert.equal(filtered.count,1);
  const id = filtered.people[0].id;
  const profile = await api(teacher,"detail",{id});
  assert(!profile.sources);
  assert.equal(profile.profile.email,"teacher299@example.org");
  const details = await api(admin,"detail",{id});
  assert.equal(details.sources.length,1);
  const patch = {id,seq:details.seq,values:{school:"新大学"},reason:"核实学校"};
  await api(admin,"edit",patch);
  const updated = await api(teacher,"list",{page:"0",school:"新大学"});
  assert.deepEqual(updated.people.map(p=>p.id),[id]);
  assert.equal((await api(admin,"list",{page:"0",q:"teacher299",school:row.school})).count,0);
  const isolated = catalogPages(db,local);
  const [schools,byName] = await Promise.all([
    isolated({schools:"1"}),isolated({page:0,q:"teacher299"})
  ]);
  assert(schools.schools.includes("新大学"));
  assert.deepEqual(byName.people,updated.people);
  const editState = await snapshot(db);
  for (let n=0; n<40; n++) {
    await change(db,editState,{actor:"A",action:"edit",reason:"test"},s=>{
      const person = s.people.get(id);
      s.people.set(id,{...person,edits:{...person.edits,school:"复核学校"+n}});
    });
  }
  const latest = await isolated({page:0,school:"复核学校39"});
  assert.deepEqual(latest.people.map(p=>p.id),[id]);
  assert.equal(latest.seq,editState.seq);
  assert.equal((await isolated({page:0,school:"新大学"})).count,0);
  assert(!(await isolated({schools:"1"})).schools.includes("新大学"));
  assert.deepEqual((await api(admin,"list",{page:"0",q:"复核学校39"})).people,latest.people);
  isolated.close();
  assert.equal(local.all("SELECT id FROM messages").length,1);
  sheet.getCell("A301").value="other";
  await assert.rejects(parseProfessorWorkbook(await excel(),"file"),/301 行/);
  sheet.getCell("A301").value="file";
  sheet.getCell("B2").value={formula:"1+1",result:2};
  await assert.rejects(parseProfessorWorkbook(await excel(),"file"),/公式/);
  sheet.getCell("B1").value="未知";
  await assert.rejects(parseProfessorWorkbook(await excel(),"file"),/表头/);
  sheet.getCell("B1").value=professorHeaders[1];
  sheet.getCell("B2").value="老师0";
  sheet.getCell("A1082").font={bold:true};
  assert.equal((await parseProfessorWorkbook(await excel(),"file")).rows.length,300);
  sheet.getCell("A700").value="file";
  await assert.rejects(parseProfessorWorkbook(await excel(),"file"),/301 条非空记录，第 700 行.*300/);
  console.log("Queue: 300 XLSX entries imported and deduplicated, invalid files, conflicts and service mismatch rejected, no mail sent");
} finally {
  local.close();
  app.close();
  await storage.close();
  rmSync(dir,{recursive:true,force:true});
}
