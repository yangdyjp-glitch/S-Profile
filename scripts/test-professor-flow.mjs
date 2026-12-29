import assert from "node:assert/strict";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStorage } from "../railway/storage.mjs";
import { mailStore } from "../railway/mail-store.mjs";
import { professorSync } from "../railway/professor-sync.mjs";
import { syncMonitor } from "../railway/sync-monitor.mjs";
import { assemble } from "../railway/catalog-sync.mjs";
import { snapshot, directory, change, merge } from "../railway/professor-store.mjs";
import { samples } from "../railway/monitor-acceptance.mjs";
import { matcher } from "../railway/direct-store.mjs";
import { directCheckpoint } from "../railway/direct-checkpoint.mjs";
const temp=await mkdtempDisposable(join(tmpdir(),"mail-direct-"));
const storage=await openStorage(temp.path),db=storage.DB;
const store=mailStore(join(temp.path,"application-mail.sqlite"),Buffer.alloc(32));
const env={SYNC_MONITOR_ENABLED:"1",MAIL_DIRECT:"1",RAILWAY_ENVIRONMENT_ID:"test"};
const monitor=store.monitor=syncMonitor(join(temp.path,"sync-monitor.sqlite"),env);
const boxes=[1,2].map(i=>({student:"s"+i,id:i,preferred:"sv"+i,address:"sample@"+(i===1?"163":"126")+".com",created:0}));
const identity={name:"佐藤 花子",school:"例示大学",faculty:"工学研究科"};
const email="faculty@example.org";
let ai=0,writes=0,crash=false,fail=false;
const adapters={manual:true,db,directory:temp.path,roster:async()=>boxes.map(b=>({student:b.student,service:b.preferred,mail:true})),
  ai:async data=>{ai++;if(fail)throw Error();assert(!JSON.stringify(data).includes("private"));return {...identity,title:"教授"}},
  write:async()=>{writes++},afterCommit(){if(crash)throw Error("interrupted")}};
for(const b of boxes)store.run("INSERT INTO boxes(id,address,student,preferred,created) VALUES(?,?,?,?,0)",b.id,b.address,b.student,b.preferred);
const boot=()=>professorSync(store,async c=>c.service==="sv"+c.student.slice(1),env,adapters);
async function message(i,id,dir="out",title="admission",extra=[],target=email){
  const b=boxes[i-1],out=dir==="out";
  const raw=["From: "+(out?b.address:target),"To: "+(out?target:b.address),"Subject: "+title,
    "Message-ID: <"+id+"@example.org>",...extra,"Content-Type: text/plain; charset=utf-8","",
    out?"例示大学大学院 工学研究科\n佐藤 花子 教授\n突然のご連絡をお許しください。private":
    "ご連絡ありがとうございます。private\n佐藤 花子\n例示大学"].join("\r\n");
  return store.ingest(b,dir,dir,"1",id,Buffer.from(raw),Date.now(),[b.preferred]);
}
const profiles=async()=>directory(await snapshot(db),store).map(x=>x.profile);
const counts=async expected=>{
  const [p]=await profiles();
  assert.equal((await profiles()).length,1);
  const actual=[p.contacts,p.sentCount||0,p.replyCount||0,p.bounceCount];
  assert.deepEqual(actual,expected);
  console.log(new Date().toISOString(),store.all("SELECT contact,rev,state FROM direct_jobs"),actual);
};
await message(1,10,"out","[TEST] old");
let worker=boot();
try{
  await worker.scan();
  assert.equal((await directCheckpoint(temp.path,db)).mail,1);
  const first=await message(1,11);
  assert.equal(await message(1,11),null);
  assert.equal(worker.inspect().length,1);
  fail=true;await worker.scan();
  assert.equal(worker.inspect()[0].state,"ai");
  fail=false;
  const retry=()=>store.run("UPDATE direct_jobs SET retry=0");
  retry();crash=true;await worker.scan();
  assert.equal(worker.inspect()[0].state,"write");
  await counts([1,1,0,0]);
  crash=false;retry();worker.close();worker=boot();
  await worker.scan();await counts([1,1,0,0]);
  assert.equal(ai,2);
  const p=(await profiles())[0];
  assert.equal(p.status,"待核实");
  assert.equal(p.email,email);
  await message(1,12);
  await message(2,13);
  await message(1,14,"in","Re: admission",["In-Reply-To: <11@example.org>"]);
  await message(1,15,"in","Automatic reply",["In-Reply-To: <11@example.org>"]);
  await message(1,16,"in","Delivery failed",["In-Reply-To: <11@example.org>"],"postmaster@example.org");
  await worker.scan();await counts([1,2,1,1]);
  store.directoryVerified=Date.now();
  await worker.scan();
  assert(store.one("SELECT expanded FROM direct_control").expanded);
  await worker.scan();await counts([2,3,1,1]);
  assert.equal(worker.inspect().filter(j=>j.state==="done").length,2);
  await worker.reconcile();
  const verified=samples(store,await adapters.roster(),0,Date.now());
  assert.equal(verified.linked,3);
  assert.equal(verified.incoming,1);
  assert.equal(verified.writes,0);
  const state=await snapshot(db);
  assert(!JSON.stringify([...state.people.values()]).match(/private|admission|@163.com/));
  const check=matcher(state).match;
  const shortened={address:email,sent:true,fields:{name:"佐藤"}};
  assert.equal(check(shortened).id,p.id);
  assert.deepEqual(check(shortened).conflicts,[]);
  assert.equal(check({...shortened,fields:{name:"佐藤",school:identity.school}}).id,p.id);
  for (const bad of [
    {fields:{name:"佐"}}, {fields:{name:"花子"}}, {fields:{name:"佐藤 一郎"}},
    {fields:{name:"佐藤",school:"他大学"}}, {ambiguous:true}, {sent:false},
    {extractedFullName:"佐藤 由子"}, {rows:[{kind:"sent",recipients:'["a","b"]'}]},
  ]) assert(check({...shortened,...bad}).issue);
  const simulated=(...values)=>matcher({...state,people:new Map(values.map((v,i)=>[String(i),{id:String(i),manual:{...identity,email,...v}}]))}).match;
  assert(simulated({},{name:"佐藤 二郎"})(shortened).issue);
  assert(simulated({name:"佐藤花子"})(shortened).issue);
  assert(simulated({email:"office@example.org"})({...shortened,address:"office@example.org"}).issue);
  assert.equal(simulated({name:"佐藤　花子"})({...shortened,extractedFullName:"佐藤 花子"}).id,"0");
  for(const address of ["office@example.org","other@example.org"])
    assert(check({fields:identity,address,sent:true}).issue);
  assert(check({fields:{...identity,school:"其他大学"},address:email,sent:true}).issue);
  await change(db,state,{actor:"admin",action:"review",reason:"fixture"},s=>{
    s.people.set(p.id,{...s.people.get(p.id),edits:{status:"停止联系",title:"准教授"},verified:true});
    s.choices.set("sv1",{student:"s1",ids:[p.id]});
  });
  const row={...identity,email,catalog:true,file:"f",sheet:"sheet",row:3,hash:"h",version:"2"};
  const next=assemble(state,[{id:"f",version:"2",title:"directory"}],[row]);
  assert.equal(next.people.size,1);
  assert.equal([...next.sources.values()][0].professor,p.id);
  assert.deepEqual(next.choices.get("sv1").ids,[p.id]);
  assert.equal(directory(next,store)[0].profile.sentCount,3);
  env.MAIL_DIRECT="0";
  store.tx(()=>{store.run("DELETE FROM links WHERE msg=?",first);store.run("UPDATE messages SET kind='other' WHERE id=?",first)});
  await worker.scan();await counts([2,3,1,1]);
  env.MAIL_DIRECT="1";
  await worker.scan();await counts([2,2,1,1]);
  assert.equal((await profiles())[0].title,"准教授");
  assert.equal((await profiles())[0].status,"停止联系");
  store.run("DELETE FROM direct_jobs WHERE contact=1");
  assert.equal(await worker.reconcile(),1);
  await worker.scan();await counts([2,2,1,1]);
  assert.equal(await worker.reconcile(),0);
  const again=await snapshot(db);
  await change(db,again,{actor:"admin",action:"merge",reason:"fixture"},s=>{
    s.people.set("to",{id:"to",manual:{...identity,email}});
    merge(s,"to",p.id);
  });
  await counts([2,2,1,1]);
  assert.equal(await worker.reconcile(),0);
  // Reproduce a surname-only salutation on a different student and retry
  // just that original job. No new profile, duplicate event or overwritten name.
  const third={student:"s3",id:3,preferred:"sv3",address:"third@163.com",created:0};
  boxes.push(third);
  store.run("INSERT INTO boxes(id,address,student,preferred,created) VALUES(?,?,?,?,0)",third.id,third.address,third.student,third.preferred);
  const note=["From: "+third.address,"To: "+email,"Subject: admission",
    "Message-ID: <short@example.org>","Content-Type: text/plain; charset=utf-8","","佐藤 先生","お世話になっております。"].join("\r\n");
  worker.close();
  adapters.ai=async()=>({...identity});
  worker=boot();
  const msg=await store.ingest(third,"out","out","1",22,Buffer.from(note),Date.now(),["sv3"]);
  const target=store.one("SELECT contact FROM links WHERE msg=?",msg);
  assert(target);
  const only={...target,student:"s3",service:"sv3"};
  store.run("UPDATE direct_jobs SET state='review',issue='姓名或学校冲突，请核对' WHERE contact=?",target.contact);
  assert(await worker.scan(only));
  assert(await worker.scan(only));
  assert.equal(worker.inspect().find(j=>j.contact===target.contact).state,"done");
  assert.equal(worker.inspect().find(j=>j.contact===target.contact).issue,null);
  const saved=(await snapshot(db)).people.get("to");
  assert.equal(saved.mailIdentity.name,identity.name);
  assert.equal(saved.mailIdentity.school,identity.school);
  assert.equal(saved.mailEvents.filter(e=>e.msg===msg&&e.student==="s3").length,1);
  assert.equal((await profiles())[0].name,identity.name);
  assert.equal((await profiles())[0].status,"停止联系");
  await counts([3,3,1,1]);
  assert.equal(await worker.reconcile(),0);
  const conflicted=note.replace(third.address,boxes[0].address).replace("short@example","conflict@example");
  const held=await store.ingest(boxes[0],"out","out","1",23,Buffer.from(conflicted),Date.now(),["sv1"]);
  assert.equal(store.one("SELECT kind FROM messages WHERE id=?",held).kind,"review");
  const followup=note.replace(third.address,boxes[1].address).replace("short@example","later@example");
  const later=await store.ingest(boxes[1],"out","out","1",23,Buffer.from(followup),Date.now(),["sv2"]);
  assert.equal(store.one("SELECT kind FROM messages WHERE id=?",later).kind,"sent");
  assert.equal(store.one("SELECT name FROM contacts WHERE student='s2'").name,identity.name);
  const wrong=followup.replace("later@example","wrong@example").replace("佐藤 先生","佐 先生");
  const other=await store.ingest(boxes[1],"out","out","1",24,Buffer.from(wrong),Date.now(),["sv2"]);
  assert.equal(store.one("SELECT kind FROM messages WHERE id=?",other).kind,"review");
  assert.equal(writes,0);
  assert.equal(store.one("SELECT count(*) n FROM professor_targets").n,0);
  console.log("Mail direct verified: cutover, surname-only retry, three students, replay, review, correction, merge, source refresh, no writes");
}finally{
  worker.close();monitor.close();store.close();storage.close();await temp.remove();
}
