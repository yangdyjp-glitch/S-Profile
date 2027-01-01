import assert from "node:assert/strict";
import {extract,freeJob,auditMail,mailOutcome,shouldPay,inventory,applyBatch} from "../railway/faculty-refresh.mjs";
import {mkdtempDisposable} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openStorage} from "../railway/storage.mjs";
import {change,snapshot,directory} from "../railway/professor-store.mjs";
const url="https://www.u-tokyo.ac.jp/people/demo";
const job={id:"fixture",signature:"test",name:"山田 太郎",domain:"u-tokyo.ac.jp",
  school:"東京大学",faculty:"工学研究科",links:[url],gaps:["personalEmail"]};
const mail="fixture.person@sample.u-tokyo.ac.jp";
const page=(html,title="東京大学 教員一覧")=>({url,html:"<title>"+title+"</title><main>"+html+"</main>"});
const profile=(s,name="山田 太郎")=>page("<h1>"+name+"</h1><p>工学研究科 教授</p>"+s,"山田 太郎 | 東京大学");
const email="<p>メール："+mail+"</p>";
const icon='<a href="mailto:fixture.person%40sample.u-tokyo.ac.jp?subject=test"><img alt="mail"></a>';
const card='<div class="staff-card"><h3>山田 太郎</h3><p>工学研究科 教授</p>';
const other='<div class="staff-card"><h3>佐藤 一郎</h3><p>工学研究科 教授</p>'+email+'</div>';
const row="<tr><td>山田 太郎</td><td>教授</td><td>"+mail+"</td></tr>";
const table="<table>"+row+"</table>";
const stop=()=>false;
const yes=[
  page("<h1>山田 太郎</h1><h2>工学研究科 教授</h2><h3>Contact Information</h3>"+email,"山田 太郎 | 東京大学"),
  profile(email,"山田 太郎（やまだ たろう）"),
  profile(email,"<ruby>山田<rt>やまだ</rt></ruby> 太郎"),
  profile("<dt>電子メール</dt><dd>"+icon+"</dd>"),
  profile("<table><tr><th>E-mail</th><td>"+icon+"</td></tr></table>"),
  profile("<p>Email: fixture.person at sample dot u-tokyo dot ac dot jp</p>"),
  profile("<p>Email: fixture.person @ sample . u-tokyo . ac . jp</p>"),
  page("<h2>大学院工学研究科 教員一覧</h2>"+table),
  page("<table><caption>工学研究科</caption>"+row+"</table>"),
  page(card+email+"</div>"+other.replace(mail,"other@sample.u-tokyo.ac.jp"))
];
for(const p of yes){
  const r=extract(job,p);
  assert.equal(r.hits.find(h=>h.address)?.address,mail,p.html);
  assert.equal(mailOutcome(r),"matched");
  assert(!shouldPay(job,r));
}
for(const [p,reason] of [
  [page(other),"noNameOnMailPage"],
  [page(card+"</div>"+other),"outsideBlock"],
  [page("<h2>医学研究科</h2>"+table),"unit"],
  [page("<h2>工学研究科</h2><p>別表</p>"+table),"unit"],
  [page("<h2>工学研究科</h2>"+table.replace("教授","医学研究科 教授")),"unit"],
  [profile("<p>Email: office@u-tokyo.ac.jp</p>"),"shared"],
  [profile("<p>事務室</p>"+email),"shared"],
  [profile("<p>研究室共通メール："+mail+"</p>"),"shared"],
  [profile("<p>Email: fake@example.org</p>"),"domain"],
  [profile(email+"<p>Email: second@u-tokyo.ac.jp</p>"),"multiple"],
  [profile("<p>"+mail+"</p>"),"label"],
  [profile("<h2>関連教員</h2><dt>メール</dt><dd>"+icon+"</dd>"),"outsideBlock"],
  [profile("<h2>佐藤 一郎</h2>"+email),"outsideBlock"],
  [profile("<h2>佐藤一郎</h2>"+email),"outsideBlock"],
  [profile("<p>研究業績</p>"+email),"outsideBlock"],
  [page('<div class="person"><h3>山田 太郎</h3><p>工学研究科</p>'+email+"</div>"),"role"],
  [profile("<footer>"+email+"</footer>"),"noPageMail"]
]){
  const r=extract(job,p);
  assert(!r.hits.some(h=>h.address||h.exactMail),p.html);
  assert.equal(mailOutcome(r),reason,p.html);
}
assert.equal(mailOutcome(extract({...job,mail:"different@u-tokyo.ac.jp"},profile(email))),"conflict");
const blocked=await freeJob({...job,ambiguous:true},{read:()=>assert.fail()},stop);
assert.equal(blocked.hits.length,0);
const result=await freeJob(job,{read:async()=>yes[2]},stop);
assert.equal(mailOutcome(result),"matched");
let count=0;
const replay=()=>({urls:[url,"https://example.org/skip",url+"/2"]});
const client={read:async u=>{count++;assert(u.startsWith(url));return u===url?page(other):yes[0]}};
assert.equal(await auditMail(job,client,replay,stop),"matched");
assert.equal(count,2);
assert.equal(await auditMail(job,client,replay,()=>true),undefined);
assert.equal(count,2);
assert.equal(await auditMail({...job,links:[]},client,()=>undefined,stop),"noStoredURL");
const tmp=await mkdtempDisposable(join(tmpdir(),"mail-only-"));
const storage=await openStorage(tmp.path);
try{
  const db=storage.DB;
  const manual={name:job.name,school:job.school,faculty:job.faculty,email:mail};
  const academicReview={url,values:{},web:{},source:{}};
  await change(db,await snapshot(db),{actor:"test",action:"fixture",reason:"test"},s=>{
    s.people.set("p",{id:"p",manual,academicReview});
  });
  const j=inventory(await snapshot(db)).jobs[0];
  const addressOnly=(dep,addr=mail)=>page("<h1>山田 太郎</h1><p>"+dep+"</p><p>Email: "+addr+"</p>","山田 太郎 | 東京大学");
  const hit=extract(j,addressOnly("工学研究科"));
  assert.equal(hit.hits[0]?.contactOnly,true);
  assert.equal(extract({...j,confirmed:false},addressOnly("工学研究科")).hits.length,0);
  assert.equal(extract(j,addressOnly("理工学研究科")).hits.length,0);
  assert.equal(extract(j,addressOnly("工学研究科","someone@u-tokyo.ac.jp")).hits.length,0);
  const stats=await applyBatch(db,[{id:j.id,signature:j.signature,hits:hit.hits}],stop);
  assert.deepEqual(stats.fields,{emailProof:1});
  const state=await snapshot(db),person=state.people.get("p");
  assert.deepEqual(person.academicReview,academicReview);
  assert.deepEqual(person.manual,manual);
  assert.equal(person.identityCheck,undefined);
  assert.equal(directory(state,{professorEvidence:()=>[]})[0].profile.emailState,"verified");
}finally{await storage.close();await tmp.remove()}
console.log("Faculty mail checks passed: 10 attributions, 18 exclusions, queue, replay and contact-only write");
