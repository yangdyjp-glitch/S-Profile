import assert from 'node:assert/strict';
import { test } from 'node:test';
import { showLessonNames, resolveLessonNames } from '../lib/profile/lesson-names.ts';
import { profileIdentity } from '../railway/tyai-users.mjs';

test('resolve login snapshots and account IDs before combining co-teachers', () => {
  const lessons = [
    {teacher:'教师甲'}, {teacher:'  TEACHER.b  '}, {teacher:'教师乙'},
    {teacher:'曾用名',teacherId:'b'}, {teacher:'外部教师'},
    {teacher:'Teacher.b 助教'}, {teacher:'teacher.b',teacherId:'unlinked'},
    {teacher:'teacher.c',voided:true},
  ];
  const data = [{teaching:{lessons}}, {teacher:'catalog-item'}];
  showLessonNames(data, [
    {id:'b',username:'teacher.b',name:'教师乙'},
    {id:'c',username:'teacher.c',name:'教师丙'},
  ]);
  assert.deepEqual(lessons.map(l=>l.teacher),['教师甲','教师乙','教师乙','教师乙','外部教师','Teacher.b 助教','teacher.b','教师丙']);
  assert.deepEqual([...new Set(lessons.slice(0,4).map(l=>l.teacher))],['教师甲','教师乙']);
  assert.equal(data[1].teacher,'catalog-item');
});

test('keep legitimate labels and never guess at ambiguous matches', () => {
  const lessons = [{teacher:'Alex'},{teacher:'same'},{teacher:'pending'},{teacher:''}];
  showLessonNames([{teaching:{lessons}}], [
    {id:'1',username:'alex',name:'甲'},{id:'2',username:'other',name:'Alex'},
    {id:'3',username:'same',name:'姓名一'},{id:'4',username:'SAME',name:'姓名二'},
    {id:'5',username:'pending',name:'pending'},
  ]);
  assert.deepEqual(lessons.map(l=>l.teacher),['Alex','same','姓名待补充','']);
});

test('empty and non-teaching deltas require no account query',async()=>{
  const db = {prepare(){assert.fail('unexpected query')}};
  await resolveLessonNames(db,[{}, {teaching:{lessons:[]}}]);
});

test('signed names replace a login placeholder and preserve a real local name and the login',async()=>{
  const account = {id:'teacher-id',login:'teacher.b',name:'teacher.b',role:'user',banned:0};
  const db = {prepare(sql){
    assert.match(sql,/SELECT .* FROM "user" WHERE id=/);
    return {bind(id){assert.equal(id,account.id);return {first:async()=>account}}};
  }};
  const claim={kind:'user',local:account.id,role:'user',login:'teacher.b',name:'教师乙'};
  const member=await profileIdentity(db,claim);
  assert.equal(member.name,'教师乙');
  assert.equal(member.username,account.login);
  account.name='本地教师';
  assert.equal((await profileIdentity(db,claim)).name,account.name);
  account.banned=1;
  await assert.rejects(profileIdentity(db,claim),{status:403});
});
