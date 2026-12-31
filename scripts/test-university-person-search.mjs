import assert from "node:assert/strict";
import {replayCampus,buildCampus,inspectCampus,decideCandidate,planPilot} from "../railway/university-person-search.mjs";
const domain="example.ac.jp",base="https://www.example.ac.jp/";
const p={id:"one",name:"検証　甲",mail:"alpha@example.ac.jp",rawSchool:"見本大学",
  faculty:"工学研究科",unique:true,mailUnique:true,campusMail:true,domain,urls:[]};
const q={...p,id:"two",name:"検証　乙",mail:"beta@example.ac.jp"};
const site=buildCampus(domain,[p,q]);
const check=(html,url=base)=>inspectCampus(site,{url,html,checkedAt:1798667562091});
const list=check('<title>教員一覧</title><table><tr><td>検証 甲</td><td>工学研究科</td><td><a href="/alpha">詳細</a></td></tr><tr><td>検証乙</td><td><a href="mailto:beta%40example.ac.jp">メール</a></td></tr></table>');
assert.equal(list.routes.find(x=>x.id==="one").url,base+"alpha");
assert.equal(decideCandidate(p,[list]).points[2],0);
assert.equal(decideCandidate(q,[list]).grade,"A");
const profile=check("<main><h1>検証　甲</h1><p>所属</p><p>見本大学 大学院工学研究科 機械専攻</p><p>alpha [at] example [dot] ac [dot] jp</p></main>",base+"alpha");
const strong=decideCandidate(p,[list,profile]);
assert.equal(strong.grade,"S");
assert.equal(strong.points[5],10);
assert.equal(strong.major,"機械専攻");
const reverse=check('<ul><li>alpha＠example.ac.jp<a href="/alpha">詳細</a></li></ul>');
assert.equal(reverse.routes[0].type,"emailLead");
assert.equal(decideCandidate(p,[reverse]).status,"unmatched");
const mixed=check("<li><strong>検証甲</strong><strong>検証乙</strong>alpha@example.ac.jp</li>");
assert.equal(decideCandidate(p,[mixed,profile]).status,"manual");
const conflict=check("<li><strong>検証甲</strong>beta@example.ac.jp</li>");
assert.equal(decideCandidate(p,[conflict]).status,"manual");
const old=check("<title>退職教員</title><li><strong>検証甲</strong>alpha@example.ac.jp</li>");
assert.equal(old.hits.length,0);
assert.equal(check("<h1>検証甲</h1>alpha@example.ac.jp","https://elsewhere.ac.jp/").hits.length,0);
assert.equal(check('<li><strong>検証甲</strong><a href="https://example.org/">詳細</a></li>').routes.length,0);
assert.equal(decideCandidate({...p,unique:false},[profile]).status,"manual");
const row=(p,scope,grade)=>({id:p.id,school:p.rawSchool,name:p.name,mail:p.mail,faculty:p.faculty,flags:[],scope,grade});
const prior={report:{started:1798664980843,at:1798667562091,final:true,queueDrained:true,sample:3,detailRows:3},
 rows:[row(p,"matched","B"),row(q,"indexOnly","—"),{id:"approved",grade:"S"}]};
const result=planPilot(new Map([[p.id,p],[q.id,q]]),prior);
assert.deepEqual(result.selected.map(x=>x.key),["B","school"]);
assert.deepEqual(result.shortage,{B:29,name:20,link:15,school:34});
assert.throws(()=>planPilot(new Map(),{...prior,report:{...prior.report,final:false}}));
console.log("Person search: isolated contacts, same-row links, cross-checks, affiliation and exclusions passed");

const fixture=(path,html)=>[base+path,{url:base+path,html,checkedAt:1798667562091}];
const pages=new Map([
  fixture("",'<a href="/eng">大学院工学研究科 教員一覧</a><a href="/unused">研究者検索</a>'),
  fixture("eng",'<title>教員一覧</title><a href="/eng2">2</a>'),
  fixture("eng2",'<li><strong>検証甲</strong><a href="/alpha">詳細</a></li><a href="/eng">教員一覧</a>'),
  fixture("alpha",'<h1>検証甲</h1><p>工学研究科</p><p>alpha＠example.ac.jp</p>')
]);
const replay=replayCampus({domain,people:[p,q],entries:[base,base],pages,limit:4});
assert.equal(replay.read,4);
assert.equal(replay.queued,1);
assert.equal(replay.decisions.get(p.id).grade,"S");
assert.equal(replay.decisions.get(q.id).status,"unmatched");
console.log("Replay: department navigation, pagination, priority and deduplication passed");
