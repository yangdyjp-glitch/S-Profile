import assert from "node:assert/strict";
import {channel,profileLink} from "../railway/faculty-channel.mjs";
import {channelAudit} from "../railway/faculty-channel-audit.mjs";
import {formalList,publicationAudit} from "../railway/professor-publication.mjs";
import {directory} from "../railway/professor-store.mjs";
import {binding} from "../railway/faculty-identity.mjs";
const host="https://www.example.ac.jp/";
for(const raw of ["",host,host+"faculty/",host+"people/list.html",host+"faculty/staff-list",
  host+"members",host+"researchers/index.html",host+"faculty/course.pdf",host+"staff/?page=1",
  "https://researchmap.jp/search","javascript:alert(1)","https://example.org/people/person"]){
  assert.equal(profileLink(raw),"",raw);
}
const personal=host+"faculty/tanaka.html";
for(const url of [personal,host+"~tanaka/index.html","https://researchmap.jp/tanaka-test",
  host+"researcher/detail?id=21"])assert.equal(profileLink(url),url);
const p={name:"田中 甲",school:"試験大学",faculty:"工学研究科",email:"",emailState:"missing"};
assert.equal(channel({...p,reference:personal,lab:personal},{}).route,"missing");
const state={people:new Map(),sources:new Map(),files:new Map(),rules:new Map()};
for(const [id,email,reference] of [
  ["a","office@example.ac.jp",host+"teachers/"],
  ["b","test@example.ac.jp",""],
  ["c","",personal],
  ["d","lab@example.ac.jp",host+"staff/mori.html"],
  ["e","",host+"staff/mori.html"],
  ["f","office@example.ac.jp",""],
  ["g","other@example.ac.jp",personal+"?lang=en"]
]){
  const edits={...p,email,reference,name:p.name+id};
  state.people.set(id,{id,edits,academicReview:{url:host+"members",values:{}},
    identityCheck:{binding:binding(edits),state:"confirmed",kind:id==="f"?"profile":"roster",
      url:id==="f"?host+"bio/12345":host+"members",batch:"identity-independent-20270101-priority"}});
}
const original=structuredClone(state);
const result=await channelAudit(state,directory(state,null));
assert.equal(result.formal,4);
assert.equal(result.groups.priority.missing,3);
assert.deepEqual(formalList(state,null).map(x=>x.profile.id),["b","c","f","g"]);
assert.deepEqual(formalList(state,null,"pending").map(x=>x.profile.id),["a","d","e"]);
assert.equal(publicationAudit(state,null).pending,3);
assert.deepEqual(state,original);
state.people.get("a").edits.email="new@example.ac.jp";
assert.equal(publicationAudit(state,null).verified,5);
console.log("Personal channels, duplicate pages, academic proof retention and automatic reentry passed");
