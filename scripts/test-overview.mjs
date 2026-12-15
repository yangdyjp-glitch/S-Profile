import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {profileEvents,managementEvents} from '../railway/overview.mjs';
const text=JSON.stringify;
const active={phase:'applying'},ended={phase:'completed'};
const event=(seq,entity,before,after,action='修改学校申请')=>({
  seq,entity,at:seq>3?'2026-12-13':'2026-12-12',before:text(before),after:text(after),
  student_id:'st',service_id:'s',student:text({name:'甲'}),service:text(ended),actor:'教务',action,
});
test('rewind an admission across midnight, retain only one transition for a paired service and application',()=>{
 const rows=[
  event(4,'services',active,ended,'结单'),
  event(3,'applications',{admitted:false},{admitted:true}),
  event(2,'services',active,active),
  event(1,'services',{phase:'progress'},active,'出愿'),
 ];
 const result=profileEvents(rows,[{service_id:'s',data:text({admitted:true})}],[],'2026-12-13');
 assert.deepEqual(result.events.map(r=>[r.from,r.to]),[['出愿中','已合格'],['进行中','出愿中']]);
 assert.ok(result.events.every(r=>r.change==='serviceChange'&&r.alert));
});
test('discard voided entries, distinguish edits and keep unlinked follow-ups',()=>{
 const base={...event(2,'entries',null,{body:'记录'}),service_id:'',entry:text({voided:false})};
 const rows=[base,{...base,seq:1,entry:text({voided:true})},{...base,seq:0,before:text({body:'old'})}];
 assert.deepEqual(profileEvents(rows,[],[],'2026-12-13').events.map(r=>r.k),['follow','edit']);
});
test('application and teaching creation count as two changes for one student',()=>{
 const rows=[
  event(3,'services',null,{phase:'progress'},'建立服务 · 进行中'),
  {...event(2,'services',null,{phase:'progress',serviceType:'teaching'},'建立授课服务'),service_id:'t'}
 ];
 const {events}=profileEvents(rows,[],[],'2026-12-13');
 assert.deepEqual(events.map(r=>[r.k,r.from,r.to]),[['status','新建服务','进行中'],['status','新建服务','正在授课']]);
 assert.equal(new Set(events.map(r=>r.unique)).size,1);
});

test('student and service edits keep field labels, archive and restore never replay lessons',()=>{
 const teaching={phase:'progress',serviceType:'teaching',teaching:{lessons:[{id:1,minutes:60,body:'private'}]}};
 const rows=[
  event(3,'services',{},teaching,'恢复授课服务'),
  event(2,'services',teaching,{},'授课服务移入回收站'),
  {...event(1,'students',{jlpt:''},{jlpt:'private'},'修改学生档案'),service_id:''},
 ];
 const {events}=profileEvents(rows,[],[],'2026-12-13');
 assert.deepEqual(events.map(e=>e.change),['serviceChange','serviceChange','studentChange']);
 assert.ok(events.every(e=>e.k==='edit'&&e.alert));
 assert.equal(events[2].info,'JLPT');
 assert.doesNotMatch(text(events),/private/);
});

test('visible changes include archives, void actions and catalog edits but exclude initialization and voided content',async()=>{
 const conn=new DatabaseSync(':memory:');
 try{
  conn.exec(`CREATE TABLE revisions(seq,entity,entity_id,student_id,service_id,action,actor,at,before,after);
    CREATE TABLE students(id,data); CREATE TABLE services(id,data); CREATE TABLE entries(id,data);
    CREATE TABLE deleted_students(student_id); CREATE TABLE deleted_services(service_id);
    CREATE TABLE applications(service_id,data); CREATE TABLE catalogs(id,data,kind);
    INSERT INTO students VALUES('st','{"name":"示例学生"}');
    INSERT INTO entries VALUES('e','{"voided":true}');
    INSERT INTO revisions VALUES
      (1,'services','s','st','s','授课服务移入回收站','甲','2026-12-12','{"phase":"progress","serviceType":"teaching"}','{}'),
      (2,'entries','e','st','','新增常规进度','甲','2026-12-12',null,'{"body":"private"}'),
      (3,'entries','e','st','','作废记录','乙','2026-12-12','{"body":"private"}','{"voided":true,"body":"private"}'),
      (4,'catalogs','t','','','初始化名册','甲','2026-12-12',null,'{}'),
      (5,'catalogs','m','','','修改名册','甲','2026-12-12','{}','{"kind":"teacher","name":"示例教务"}'),
      (6,'students','st','st','','修改学生档案','甲','2026-12-13','{}','{}')`);
  const db={prepare(sql){const all=(...args)=>({results:conn.prepare(sql).all(...args)});return {all,bind:(...args)=>({all:()=>all(...args)})}}};
  const {events}=await managementEvents(db,{start:'2026-12-12',end:'2026-12-13'});
  assert.deepEqual(events.map(e=>e.action),['修改名册','作废跟进','授课服务移入回收站']);
  assert.doesNotMatch(text(events),/private/);
 }finally{conn.close()}
});
