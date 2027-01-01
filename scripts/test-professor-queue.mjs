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
  const method=["save","queue-preview","queue-add","queue-remove","edit"].includes(action) ? "POST" : "GET";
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
  const row={school:"大学",faculty:"工学研究科",name:"山田　太郎",email:"a@example.org",lab:"https://example.org/lab",major:"工学"};
  const source={...row,name:"山本 二郎",email:"b@example.org",catalog:true,hash:"h",file:"f",sheet:"表",row:1,modified:""};
  await change(db,await snapshot(db),{actor:"A",action:"test",reason:"test"},s=>Object.assign(s,assemble(s,[{id:"f"}],[source],new Map())));
  // The recommendation and list tests below use the published directory.
  async function publishFixtures(){
    await change(db,await snapshot(db),{actor:"A",action:"test",reason:"fixture"},s=>{
      for (const [id,person] of s.people) if (!person.academicReview)
        s.people.set(id,{...person,academicReview:{values:{},url:"https://example.org/review"}});
    });
  }
  await publishFixtures();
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
  await publishFixtures();
  assert.equal(p.identityState,"pending");
  assert.deepEqual((await api(manager,"detail",{id:p.id})).profile,{...p,identityState:"legacy",personalRoute:"email",extra:[]});
  assert.equal((await api(manager,"queue-find",{q:"山田",service:"b"})).people[0].id,p.id);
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
  await publishFixtures();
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
  assert.deepEqual((await parseSparse()).rowNumbers,[2,500]);
  tab.getCell("N501").value = null;
  tab.getCell("E500").value = "";
  assert.deepEqual((await parseSparse()).issues,[{line:500,name:"乙",reason:"缺少教授邮箱"}]);
  tab.getCell("E500").value = "b@example.org";
  tab.getCell("A500").value = "other";
  await assert.rejects(parseSparse(),/500 行申请服务编号/);
  {
    const flexible = new ExcelJS.Workbook();
    flexible.addWorksheet("说明").addRow(["说明"]);
    const list = flexible.addWorksheet("工作表1");
    const readList = async () => parseProfessorWorkbook(new File([await flexible.xlsx.writeBuffer()],"list.xlsx"),"file");
    list.addRow(["学校","所属研究科","所属专攻","教授联系邮件","教授姓名","教授职称","研究方面关键词","教授介绍链接","研究室官网链接","申请路径"]);
    list.getCell("X1082").font={bold:true};
    const sample=["学校甲",row.faculty,"科学","test@example.org","教师甲","教授","环境",row.lab,"","不传入教授库"];
    list.getRow(2).values=sample;
    list.getRow(4).values=[...sample.slice(0,3),"info@example.org","教师乙",...sample.slice(5)];
    list.getRow(6).values=[...sample.slice(0,3),"未公布邮箱","教师丙",...sample.slice(5)];
    list.getRow(7).values=sample;
    list.getRow(8).values=[...sample.slice(0,4),"教师丁",...sample.slice(5)];
    list.getRow(9).values=[...sample.slice(0,3),"","教师戊",...sample.slice(5)];
    const trial=await readList();
    assert(trial.needsConfirmation);
    assert.equal(trial.count,6);
    assert.equal(trial.issues[0].line,9);
    assert.equal(trial.rows[0].keywords,"环境");
    assert(!JSON.stringify(trial.rows).includes("不传入教授库"));
    const pending={service:"file",workbookService:"file",rows:trial.rows};
    await api(other,"queue-preview",pending,403);
    await api(manager,"queue-preview",{...pending,workbookService:"wrong"},409);
    const plan=await api(manager,"queue-preview",pending);
    assert.deepEqual(plan.ready,[0]);
    assert.equal(plan.skipped,1);
    assert.deepEqual(plan.issues.map(x=>trial.rowNumbers[x.index]),[4,6,8]);
    assert.equal((await api(manager,"queue-count",{service:"file"})).count,0);
    list.getCell("K1").value="服务编号";
    list.getCell("K6").value="different";
    await assert.rejects(readList(),/6 行申请服务编号/);
    list.getCell("K6").value=null;
    list.getCell("L1").value="邮箱";
    await assert.rejects(readList(),/多列/);
    list.getCell("L1").value=null;
    flexible.addWorksheet("另一份").addRow(professorHeaders);
    await assert.rejects(readList(),/多张/);
  }
  for (let i=0; i<300; i++) sheet.addRow(["file", "老师"+i, row.school, row.faculty,
    "teacher"+i+"@example.org", "工学", "准教授", "研究室", row.lab, "", "环境", "水文学", "简介"]);
  const file = await excel();
  const {rowNumbers,rows:fileRows,workbookService,needsConfirmation} = await parseProfessorWorkbook(file, "file");
  assert.equal(needsConfirmation,false);
  const data={rows:fileRows,workbookService};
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
  assert.equal((await api(admin,"list")).people.length,52);
  await publishFixtures();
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
  const isolated = catalogPages(db,local,true);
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
  assert.match((await parseProfessorWorkbook(await excel(),"file")).issues[0].reason,/公式/);
  sheet.getCell("B1").value="未知";
  await assert.rejects(parseProfessorWorkbook(await excel(),"file"),/表头/);
  sheet.getCell("B1").value=professorHeaders[1];
  sheet.getCell("B2").value="老师0";
  sheet.getCell("A1082").font={bold:true};
  assert.equal((await parseProfessorWorkbook(await excel(),"file")).rows.length,300);
  sheet.getCell("A700").value="file";
  await assert.rejects(parseProfessorWorkbook(await excel(),"file"),/301 条非空记录，第 700 行.*300/);
  // Same address, different names. Only a unique school + name match is automatic.
  const original={...row,name:"澤田 広志",email:"sawada@example.org",school:"東京大学"};
  const imported={...original,name:"泽田 广志 教授",school:"东京大学"};
  const ambiguous={...original,name:"佐藤 剛",email:"sato@example.org"};
  const off={...original,name:"田中 宏",email:"tanaka@example.org"};
  // Shared addresses cannot qualify a professor for listing on their own.
  const addFixture = (id,manual,edits={})=>({id,manual:{...manual,reference:"https://www.example.ac.jp/people/"+id},edits,academicReview:{url:row.lab,values:{}}});
  await change(db,await snapshot(db),{actor:"A",action:"test",reason:"overlaps"},s=>{
    for(const person of [
      addFixture("match",original),addFixture("another",{...original,name:"青木 一郎"}),
      addFixture("dup1",ambiguous),addFixture("dup2",{...ambiguous,faculty:"情報研究科"}),
      addFixture("restricted",off,{status:"停止联系"}),
      {id:"unpublished",manual:{...original,name:"工藤 詩",email:"kudo@example.org"}}
    ]) s.people.set(person.id,person);
  });
  const checkFile={service:"b",workbookService:"b",rows:[
    imported,ambiguous,off,{...original,name:"Unknown Professor"},
    {...original,email:"second@example.org"},{...original,name:"工藤 司",email:"kudo@example.org"}
  ]};
  const plan=await api(manager,"queue-preview",checkFile);
  assert.deepEqual(plan.ready,[]);
  assert.deepEqual(plan.issues.map(v=>v.index),[0,1,2,3,4,5]);
  assert.equal(plan.skipped,0);
  const [conflict,multiple,stopped,,,hidden]=plan.issues;
  assert.deepEqual(conflict.candidates.map(c=>c.id),["match"]);
  const matched=conflict.candidates[0];
  const {issues:[unknown,newAddress]}=await api(manager,"queue-preview",{...checkFile,rows:checkFile.rows.slice(3,5)});
  assert.deepEqual(multiple.candidates.map(p=>p.id).sort(),["dup1","dup2"]);
  assert(!stopped.candidates && !hidden.candidates);
  assert.equal(unknown.candidates.length,2);
  assert.equal(newAddress.candidates[0].id,"match");
  assert.equal(newAddress.candidates[0].email,original.email);
  assert(!("note" in multiple.candidates[0]));
  const chosen=multiple.candidates.find(c=>c.id==="dup2");
  const approved={...checkFile,rows:[imported,ambiguous],choices:[matched,{id:chosen.id,version:chosen.version}]};
  await api(manager,"queue-add",{...approved,choices:[matched,{...chosen,id:"restricted"}]},409);
  await api(manager,"queue-add",{...approved,choices:[matched,{...chosen,version:"stale"}]},409);
  await api(teacher,"queue-add",approved,403);
  assert.equal((await api(other,"queue-count",{service:"b"})).count,1);
  assert.deepEqual(await api(manager,"queue-add",approved),{added:2,created:0,skipped:0});
  assert.deepEqual(await api(manager,"queue-add",approved),{added:0,created:0,skipped:2});
  const selected=await api(other,"queue",{service:"b"});
  assert.deepEqual(selected.people.slice(-2).map(p=>p.id),["match","dup2"]);
  assert.equal(selected.people.at(-2).name,original.name);
  assert.equal(selected.people.at(-1).faculty,"情報研究科");
  await change(db,await snapshot(db),{actor:"A",action:"test",reason:"change after preview"},s=>{
    const old=s.people.get("dup2");
    s.people.set(old.id,{...old,edits:{faculty:"変更後"}});
  });
  await api(manager,"queue-add",approved,409);
  // A verified individual link can resolve a changed mailbox. The review is
  // side-effect-free, and the commit pins the result to this profile.
  const savedProfile={...original,name:"山中 健一（やまなか けんいち）",email:"kenichi@example.org"};
  await change(db,await snapshot(db),{actor:"A",action:"test",reason:"queue evidence"},s=>{
    s.people.set("proof",addFixture("proof",savedProfile));
  });
  const request={service:"b",workbookService:"b",rows:[{...savedProfile,name:"Kenichi Yamanaka",
    email:"ken2@example.org",reference:"https://www.example.ac.jp/people/proof"}]};
  const fresh=await api(manager,"queue-preview",request);
  assert.deepEqual(fresh.ready,[0]);
  assert.equal(fresh.matched[0].email,savedProfile.email);
  assert.equal((await snapshot(db)).people.get("proof").queueEvidence,undefined);
  await api(manager,"queue-add",{...request,checks:["stale"]},409);
  assert.deepEqual(await api(manager,"queue-add",{...request,checks:[fresh.matched[0].version]}),
    {added:1,created:0,skipped:0});
  const proof=(await snapshot(db)).people.get("proof");
  assert.equal(proof.manual.email,savedProfile.email);
  assert.equal(proof.queueEvidence.length,1);
  assert.equal(proof.queueEvidence[0].verifiedMail,"");
  assert.equal((await api(manager,"queue-preview",request)).skipped,1);
  assert.equal(local.all("SELECT id FROM messages").length,1);
  console.log("Queue: 300 XLSX entries imported and deduplicated, invalid files, conflicts and service mismatch rejected, no mail sent");
} finally {
  local.close();
  app.close();
  await storage.close();
  rmSync(dir,{recursive:true,force:true});
}
