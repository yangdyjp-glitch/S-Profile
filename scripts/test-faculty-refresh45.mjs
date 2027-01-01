import assert from "node:assert/strict";
import {mkdtempDisposable,writeFile,mkdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {randomBytes} from "node:crypto";
import {once} from "node:events";
import {pool,server} from "../railway/faculty-refresh-worker.mjs";
import {bridge} from "../railway/faculty-refresh-bridge.mjs";
import {freeJob,extract,shouldPay} from "../railway/faculty-refresh.mjs";
import {balance,paidEnd} from "../railway/faculty-refresh-budget.mjs";
import {digest} from "../railway/professor-ai.mjs";
const stop=()=>false;
const url="https://www.u-tokyo.ac.jp/people/yamada";
const job={id:"p1",signature:"sig",name:"山田 太郎",school:"東京大学",domain:"u-tokyo.ac.jp",
  faculty:"工学研究科",links:[url],gaps:["personalEmail","homepage"]};
const page=contact=>({url,checkedAt:Date.now(),html:"<title>山田 太郎 | 東京大学</title><main><h1>山田 太郎</h1><p>大学院工学研究科</p><p>教授</p>"+contact+"</main>"});
const mail="yamada@u-tokyo.ac.jp";
const read=async()=>page("<p>電子メール：yamada〔 AT 〕u-tokyo [ dot ] ac.jp</p>");
for(const contact of [
  "<p>メール：yamada〔 AT 〕u-tokyo [ dot ] ac.jp</p>",
  '<p>Email: <a href="mailto:yamada%40u-tokyo.ac.jp?subject=ask">こちら</a></p>',
  "<p>e-mail: yamada（アット）u-tokyo．ac．jp</p>",
  "<p>E-mail: ya&#8203;mada&#64;u-tokyo.ac.jp</p>"
]){
  const h=extract(job,page(contact));
  assert.equal(h.hits[0]?.address,mail,contact);
  assert(h.mailOnPage&&h.mailInBlock);
}
for(const contact of [
  "<p>Email: yamada [at] </p>",
  "<p>事務室 メール："+mail+"</p>",
  "<p>Email: "+mail+" / sato@u-tokyo.ac.jp</p>",
  "<footer>Email: "+mail+"</footer>",
  "<p>研究業績</p><p>Email: "+mail+"</p>"
])assert.equal(extract(job,page(contact)).hits[0]?.address,undefined,contact);
assert(!shouldPay(job,extract(job,await read())));
assert(!shouldPay({...job,gaps:["emailProof"]},{hits:[]}));
assert(!shouldPay({...job,ambiguous:true},{hits:[]}));
assert(shouldPay(job,{hits:[]}));
const roster=(a,b)=>({url,checkedAt:Date.now(),html:"<title>東京大学 教員一覧</title><main>"+a+b+"</main>"});
const first='<div class="teacher-card"><h3>山田 太郎</h3><p>工学研究科 教授</p>';
const next='<div class="teacher-card"><h3>佐藤 太郎</h3><p>工学研究科 教授</p><p>Email: sato@u-tokyo.ac.jp</p></div>';
assert.equal(extract(job,roster(first+"</div>",next)).hits[0]?.address,undefined);
assert.equal(extract(job,roster(first+"<p>Email: "+mail+"</p></div>",next)).hits[0]?.address,mail);
assert(!extract(job,page("<h2>関連教員</h2><p>佐藤 太郎</p><p>Email: sato@u-tokyo.ac.jp</p>")).hits[0]?.address);
let runs=0;
const key=randomBytes(32).toString("hex");
const handle=pool(async j=>{runs++;return freeJob(j,{read},stop)},stop);
const app=server(key,handle);
app.listen(0,"127.0.0.1");
await once(app,"listening");
try{
  const http=(_,opts)=>fetch("http://127.0.0.1:"+app.address().port+"/free",opts);
  await assert.rejects(bridge("x".repeat(64),stop,http).prime([job]));
  const api=bridge(key,stop,http);
  await api.prime([job,job]);
  const result=await api.get(job);
  assert.equal(result.hits[0].address,mail);
  const restarted=bridge(key,stop,http);
  await restarted.prime([job]);
  assert.deepEqual(await restarted.get(job),result);
  assert.equal(runs,1);
}finally{app.close()}
const tmp=await mkdtempDisposable(join(tmpdir(),"refresh45-"));
try{
  const prior={started:1798744922987,sample:11762,spend:{active:false}};
  const dir=join(tmp.path,".faculty-refresh-20270101-cost");
  await mkdir(dir);
  await writeFile(join(dir,"0"),digest(["person","previous"]));
  const fresh=(time=paidEnd-100000)=>balance(tmp.path,prior,stop,()=>time);
  const b=await fresh();
  const req=input=>({input,instructions:"search",max_tool_calls:1,max_output_tokens:350});
  assert.equal(b.status.reserved,20000);
  assert.equal(await b.reserve("person",req("previous")),false);
  assert.equal(await b.reserve("person",req("abc@xyz")),false);
  assert.equal(await b.reserve("person",req("A".repeat(101))),false);
  const p=req("site:u-tokyo.ac.jp 山田太郎 東京大学 工学研究科");
  assert.deepEqual(await Promise.all([b.reserve("person",p),b.reserve("person",p)]),[true,false]);
  assert(await b.dispatch(p));
  await b.settle(p,[{type:"web_search_call",status:"completed",action:{sources:[{url},{url:"https://example.com/" }]}}],{input_tokens:150,output_tokens:100});
  const q=req("佐藤太郎 東京大学 工学研究科");
  assert(await b.reserve("person",q));assert(await b.dispatch(q));
  await b.settle(q,null);
  const c=await fresh();
  assert.equal(c.status.reserved,60000);
  assert.deepEqual(c.replay(p.input,job.domain),{status:"recovered",urls:[url]});
  assert((await balance(tmp.path,prior,stop,()=>paidEnd-5000,4)).status.held);
  assert.deepEqual(c.metrics(),{unknown:1,requests:2,completed:1,failed:1,unconfirmed:0,
    metered:1,estimatedMicros:13420,estimatedUsd:0.01342,actualUsd:null});
  assert(!(await fresh(paidEnd)).available("person"));
  c.status.reserved=44980000;
  assert.deepEqual(await Promise.all(["last","extra"].map(x=>c.reserve("person",req(x)))),[true,false]);
  assert.equal(c.status.reserved,45000000);
  await writeFile(join(dir,"4"),"corrupt");
  assert((await fresh()).status.held);
}finally{await tmp.remove()}
console.log("Refresh 45: parsing, isolation, restart, concurrency and budget passed");
