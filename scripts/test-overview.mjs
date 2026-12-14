import {test} from 'node:test';
import assert from 'node:assert/strict';
import {profileEvents} from '../railway/overview.mjs';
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
