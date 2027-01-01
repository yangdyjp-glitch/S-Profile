import assert from "node:assert/strict";
import {queueMatches} from "../railway/professor-queue-match.mjs";
import {binding} from "../railway/faculty-identity.mjs";
import {extractPerson,mailKeys,pageKey,queueContact} from "../railway/queue-evidence.mjs";
import {compareNames,spellings} from "../railway/queue-name.mjs";

const url="https://www.example.ac.jp/people/Tanaka";
const p={id:"one",school:"東京大学",faculty:"工学研究科",name:"田中 太郎",email:"tanaka@example.ac.jp",
  emailType:"personal",emailState:"verified",identityState:"confirmed",reference:url,labName:"計算科学研究室",lab:"https://www.example.ac.jp/group/abc"};
const person={identityCheck:{state:"confirmed",binding:binding(p),url,kind:"profile"}};
const alternate="taro@example.ac.jp";
const directory=new Map([[p.id,person]]);
const lookup=(q,options={})=>queueMatches(options.rows||[p],()=>options.visible!==false,options.rules,directory)
  .find({...p,...q});
const yes=(q,opts)=>assert.equal(lookup(q,opts).reuse?.id,p.id,JSON.stringify(q));
const no=(q,opts)=>assert(!lookup(q,opts).reuse,JSON.stringify(q));
for(const [a,b] of [
  ["澤田 広志","泽田 广志 教授"],["山田 太郎","太郎 山田"],["Dr. Akira Sato","SATO, Akira"],
  ["田中 太郎（たなか たろう）","タナカ タロウ"],["タナカ タロウ","Tarō TANAKA"],
  ["田中 太郎 (Taro Tanaka)","TANAKA, Taro"],["Taro Sato","Satō Tarō"]
])assert.equal(compareNames(spellings(a),spellings(b)),"full",a);
assert.equal(compareNames(spellings("山田 平（やまだたいら）"),spellings("山田 均（やまだたいら）")),"different");
yes({school:"东京大学",name:"太郎 田中"});
yes({name:"Taro Tanaka"});
yes({email:alternate});
yes({email:alternate,reference:""});
no({email:alternate,reference:"",lab:""});
no({email:alternate,reference:"",labName:""});
no({name:"田中 次郎"});
no({school:"大阪大学"});
no({reference:"https://researchmap.jp/personA"},{rows:[{...p,reference:"https://researchmap.jp/personB"}]});
no({name:"Taro Tanaka",reference:"",lab:"",labName:""});
no({email:alternate},{visible:false});
no({email:alternate},{rules:new Map([[alternate,["personal","owned","other"]]])});
no({email:"office@example.ac.jp"});
no({},{rows:[p,{...p,id:"other"}]});
no({},{rows:[p,{...p,id:"other",status:"停止联系"}]});
no({},{rows:[{...p,emailState:"conflict"}]});
no({email:alternate},{rows:[p,{...p,id:"other",email:alternate,name:"別人"}]});
no({email:alternate},{rows:[p,{...p,id:"other",email:"another@example.ac.jp"}]});
assert.equal(pageKey("https://nrid.nii.ac.jp/ja/nrid/1000012345678/"),"kaken:12345678");
assert.equal(pageKey("https://www.example.ac.jp/people/"),"");
assert.equal(pageKey("https://www.example.ac.jp/people/%ZZ"),"");
const published=queueContact({...p,email:"office@example.ac.jp",emailState:"office",publicEmail:alternate,publicEmailUrl:url});
assert.equal(published.email,alternate);
assert.equal(queueContact({...published,emailState:"conflict",email:p.email}).email,p.email);
const block='<script type="application/ld+json">'+JSON.stringify({"@type":"Person",name:p.name,
  alternateName:"Taro Tanaka",email:[p.email,"mailto:"+alternate]})+'</script>';
assert.equal(extractPerson(block+block),null);
assert.deepEqual(extractPerson("<h1>田中 太郎</h1><footer>office@example.ac.jp</footer>").emails,[]);
let proof=null;
const web={warm:async urls=>{assert.deepEqual([...urls],[url]);proof=extractPerson(block)},evidence:()=>proof};
const row={...p,name:"Taro Tanaka",reference:"https://new.example.ac.jp/people/Taro",email:alternate};
const lookupWeb=queueMatches([p],()=>true,undefined,directory,web);
assert(!lookupWeb.find(row).reuse);
await lookupWeb.prepare([row,row]);
const confirmed=lookupWeb.find(row);
assert.equal(confirmed.reuse.id,p.id);
assert.equal(confirmed.record.verifiedMail,alternate);
const stored={...person,queueEvidence:[confirmed.record]};
assert.deepEqual(mailKeys(p,stored),[p.email,alternate]);
assert.deepEqual(mailKeys({...p,faculty:"経済学研究科"},stored),[p.email]);
assert.deepEqual(mailKeys(p,{...stored,identityCheck:null}),[p.email]);
const repeat=queueMatches([p],()=>true,undefined,new Map([[p.id,stored]]));
assert.equal(repeat.find({...p,email:alternate}).reuse.id,p.id);
assert.equal(repeat.find(row).reuse.id,p.id);
console.log("Queue identity: script, order, mailbox ownership, homepage, lab, stale proof, restrictions and public evidence passed");
