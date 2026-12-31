// One authorized batch. Numbers refer exclusively to the completed pending8 report.
// Pin the reviewed name + full address without copying the directory into source control.
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {change,merge} from "./professor-store.mjs";
import {fields,summarize} from "./professor-records.mjs";
import {official,formalList} from "./professor-publication.mjs";
import {approvedRows} from "./university-approved14.mjs";
import {prepare} from "./university-pending8.mjs";

const batch="pending8-1798664980843-review33-v1";
const check=(ok,reason)=>{if(!ok)throw Error(reason)};
const norm=s=>s.normalize("NFKC").replace(/\s/g,"").toLowerCase();
const signature=p=>createHash("sha256").update(norm(p.name)+"|"+p.mail.toLowerCase()).digest("hex");
const reviewed=[
  [521,"7298eb526391197df1944044abdee8df27b804bf658fd6eff6c1bf84ce084345",["https://www.omu.ac.jp/sss/graduate/human/faculty/","https://www.omu.ac.jp/admissions/assets/01%E3%80%80sss_in_M_boshuuyoukou_1001.pdf#page=50"]],
  [2405,"61d7083975bef1fd1ccbe3d816fd556ca3407ec46d212794e6612a786f219256",["https://www.hiroshima-u.ac.jp/bhs/research/lab/affiliations/Natural_Science_Center","https://www.hiroshima-u.ac.jp/system/files/303499/03_202612_D_ishiyaku.pdf#page=28"]],
  [3594,"585fdf9305357d3c6a716d8712e962c9a20bf70682f25705723e185d56b71e98",["https://www.let.kumamoto-u.ac.jp/old/staff/teramoto/","https://www.gsscs.kumamoto-u.ac.jp/staff/m02/"]],
  [6563,"db91f3a46435f1b6648f2ccbce9635dca040dd5b78e4fc48fed5667638d15fda",["https://www.tufs.ac.jp/research/researcher/people/ariane_macalinga_borlongan.html","https://www.tufs.ac.jp/tufstoday/books/2025/25122201.html"]],
  [6683,"8e6986db217a9aab148516e8e86aeeb3330d814b84536507e74f32db1435a019",["https://researchers2.ao.ocha.ac.jp/html/200000170_ja.html","https://www.ao.ocha.ac.jp/information/kyouin/body/d005525_d/fil/2025_kyouin_kyoso.pdf#page=1"]],
  [8788,"8277d30ec2c0c94f32f7788bf4e982ce962d1a6c6a44dabe03ac7d8a1a6559dd",["https://kdb.iimc.kyoto-u.ac.jp/profile/ja.7111adb62dbf7feb.html","https://www.s-ic.t.kyoto-u.ac.jp/ja/information/laboratory/x67wft.pdf/%40%40download/file/%E3%80%90%E5%AE%8C%E6%88%90%E3%80%91web%E7%94%A8_R8%E5%B9%B4%E5%BA%A6%E7%A0%94%E7%A9%B6%E5%AE%A4%E7%B4%B9%E4%BB%8B.pdf#page=53"]],
  [8990,"79fef418bc6597c31f5c397609c20b3486a43ee5a8b990b75442adf82471e171",["https://www.econ.nagasaki-u.ac.jp/teachers/teacher09.html","https://www.nagasaki-u.ac.jp/ja/guidance/kouhou/press/pdf/1245file1_20251022130734.pdf#page=2"]],
  [9017,"6dc0c75d0d7867834239734152c7de967abf0d5f742702ca46f5bd2f48f86bfa",["https://mcweb.nagaokaut.ac.jp/j/staff","https://ntic.nagaokaut.ac.jp/static/files/seeds2023.pdf#page=16"]],
  [12613,"6f173b53d9cfa4e03261ba8c9bec4bbbd662d56235023164732fb22970050f73",["https://www.aichi-pu.ac.jp/disclosure/teachers/graduate_information_science_and_technology.html","https://www.oklab.jp/member/"]],
  [13253,"f25aa5d6ba9ad500fe91bb8f05aa2596d981d650bc45131b98d7efaaa1b0dd75",["https://search.rdb.osaka-u.ac.jp/ja/364afa78aa7e1def.html","https://www.bio.sci.osaka-u.ac.jp/pdf/r07_lab_annai.pdf#page=25"]],
  [14016,"b9cfd29126095418541715e065c8b647e0a68f4d13ec00b12e6e01fe6ac01062",["https://www.r-info.tohoku.ac.jp/ja/e8257843ca84a0c619f5b55d9c454065.html","https://www.jstage.jst.go.jp/article/jscejj/80/25/80_24-25014/_pdf#page=1"]],
  [14597,"4d4b241605c9125446bb3d7030672a20f3f52bc3d5ffe0116a2e55c9015a45fd",["https://www.icredd.hokudai.ac.jp/ja/yamamoto-yasunori","https://apchem.eng.hokudai.ac.jp/lab/organictransformations/"]],
  [15030,"44728e0e867d76c40039979d9911821c0b85d24c6b2696be5fe717664977c9bc",["https://rdb.eva.saitama-u.ac.jp/search/detail.html?lang=ja&systemId=4f0ba98595e7fe9b520e17560c007669","https://kiriki.mech.saitama-u.ac.jp/staff.html"]],
  [15587,"02ae65d4174236b938a51ab8e5f1e52a3adcbf5ebbfeb1932e0d54f0d2dddcda",["https://web.tuat.ac.jp/~leading/teach_partner/teach.html","https://web.tuat.ac.jp/~kamelab/kameda/index_e.html"]],
  [592,"087e9d57cb1b5d4a4ed86c894c4fa9212667a99743624c9be7fdcb0282c86029",["https://search.rdb.osaka-u.ac.jp/ja/bedad49647951a6f.html","https://rinro.hus.osaka-u.ac.jp/"]],
  [5136,"d2e8884b53afc3d8085a66d9c74c58804a6bb5f05f80825640104350ff459134",["https://seeds.office.hiroshima-u.ac.jp/profile/ja.0618306c01586811520e17560c007669.html","https://home.hiroshima-u.ac.jp/akuroda/index.html","https://www.hiroshima-u.ac.jp/system/files/282363/R8%E7%94%9F%E7%89%A9%E5%B7%A5%E5%AD%A6%E3%83%97%E3%83%AD%E3%82%B0%E3%83%A9%E3%83%A0.pdf#page=13"]],
  [5588,"1d44f3aa6c14d3d7b7d0583210b4a49d6462b8ee4beaaa47259ae18adee871b2",["https://www.hosei.ac.jp/gs/shakai/kyoin/","https://www.hosei.ac.jp/application/files/7717/4676/5137/13_2025_syakai0509.pdf#page=7"]],
  [9019,"3c9631c1bd2d1ea04210fefd00755dde30acacdacc0a5d8241f904f40387d884",["https://whs.nagaokaut.ac.jp/system-safety/teacher.html","https://ntic.nagaokaut.ac.jp/static/files/seeds2024.pdf#page=134"]],
  [14574,"e1ce1ac8368b8df9d286d373592d1da7fae01981da304eee87fa06dd836afbed",["https://www.cse.hokudai.ac.jp/lab/721/","https://www.cat.hokudai.ac.jp/shimizu/member-shimizu.html"]],
  [14814,"02ebfc4c2c4e1f28b204500e4d884f1e23d1fad9fb8aac3be2c3b4363e7ef3a5",["https://www.mech.kit.ac.jp/course/seeds/karuno.html","https://www.mech.kit.ac.jp/course/faculty.html"]],
  [212,"dfd285d9491720c7136e5025189c3e9027351277c57fe6d984fda96d0c14cf95",["https://www.inm.u-toyama.ac.jp/resercher/nakagawa/","https://toyamacbr.wixsite.com/website/%E3%83%A1%E3%83%B3%E3%83%90%E3%83%BC"]],
  [556,"cc351893b737da5c7a3fcfe5ff8909023ec2b1089ff83b95b1e0ad58a523d048",["https://events.admb.ibaraki.ac.jp/2020/25000471.html","https://jasid.org/news/20250613-jasid-seminar/"]],
  [729,"72faf6a52f6b825359e8e165854170d196b2a5aebd33e59ba612acf07e60600f",["https://www.h.kobe-u.ac.jp/ja/staff/%E6%B4%A5%E7%94%B0%20%E8%8B%B1%E4%BA%8C","https://www2.kobe-u.ac.jp/~zda/"]],
  [748,"599ac369479733e533b62028614c02e96d90fc9590025222317fc88a4c599e0b",["https://www-p.hles.ocha.ac.jp/ito-lab/career.html","https://www.ao.ocha.ac.jp/information/kyouin/body/d005525_d/fil/2025_kyouin_hattatsu.pdf#page=1"]],
  [1114,"1466636a5990a69f88261146db1c52740951c146a28f04087b6c93994bdc77d9",["https://hyokadb02.jimu.kyutech.ac.jp/html/300_gknai_shokm_keirk_ja.html","https://www.vlab.cse.kyutech.ac.jp/~wen/index.htm"]],
  [1814,"b14b2cd951d1d14a6a686ef280207389a4bfac5b75b3efb86c73947afd7b892b",["https://wwp.shizuoka.ac.jp/history-archeology/faculty/tobe-ken/","https://www.shizuoka.ac.jp/event/detail.html?CN=8995"]],
  [6277,"01eb2424f5b31429aa3cfca8fa891646a0d3c92ccc69985a3d9b9668bee3268a",["https://search.rdb.osaka-u.ac.jp/ja/9f69e1e23f4bdc12.html","https://jikihara.labby.jp/access"]],
  [6318,"7f7893dc2bc7828c98afd3d608ae1d757cea0f922ca10a5f050f9194d51e1152",["https://seeds.office.hiroshima-u.ac.jp/profile/ja.93606a74b5ac46f4520e17560c007669.html","https://foodengine.hiroshima-u.ac.jp/lab.html","https://www.hiroshima-u.ac.jp/system/files/259482/%E2%98%862025%E9%A3%9F%E5%93%81%E7%A7%91%E5%AD%A6%E8%A9%B3%E8%BF%B0%E6%9B%B8%EF%BC%88%E6%BA%B6%E3%81%91%E8%BE%BC%E3%81%BE%E3%81%97%E3%81%BE%E3%81%A8%E3%82%81%EF%BC%89.pdf#page=17"]],
  [8378,"d3c08797025e4a085945ebbe9772541acdbcbd0c2bf19118719d5d6c0c047261",["https://radiotherapy.kuhp.kyoto-u.ac.jp/medicalphysics/member","https://radiotherapy.kuhp.kyoto-u.ac.jp/wp-content/uploads/2017/08/%E9%AB%98%E7%B2%BE%E5%BA%A6%E6%94%BE%E5%B0%84%E7%B7%9A%E6%B2%BB%E7%99%82%E3%81%AE%E7%99%BA%E5%B1%95%E3%81%AB%E8%B3%87%E3%81%99%E3%82%8B%E5%8C%BB%E5%AD%A6%E7%89%A9%E7%90%86%E7%A0%94%E7%A9%B6_%E6%83%85%E5%A0%B1%E5%85%AC%E9%96%8B%E6%96%87%E6%9B%B8_v05_fin.pdf#page=2"]],
  [9039,"da5d36e3a10add1138d2841fee11abf4a31fa1d60bcaead4d768e4f943b9fd28",["https://rdb.gunma-u.ac.jp/search/detail.html?lang=ja&st=researcher&systemId=ab3ea9c07ae2e00e520e17560c007669","https://www.ama-science.org/proceedings/download/AwHmZj%3D%3D#page=1"]],
  [11096,"3d26339b689f73aeff4e04a489588c87054abb80fb739aadbd03d0c6260dfea6",["https://www2.elec.mie-u.ac.jp/lab/yubai.html","https://kyoin.mie-u.ac.jp/profile/1925.html"]],
  [14260,"8d39399bec5b1825c0193d9b1ebf2cc94f92906e570da04f3dde9a0612a47f91",["https://whs.nagaokaut.ac.jp/sti/members.html","https://etigo.nagaokaut.ac.jp/people/staff/nky15/master_theme2024.pdf#page=1"]],
  [15603,"2b3d7632ea337d2c06646536f769a4604822e993ea600d8d568f5ba3f168fa04",["https://web.tuat.ac.jp/~ueda_lab/members.html","https://web.tuat.ac.jp/~mechsys/koubo/koubo26a.html"]]
];
const corrections=[
  [8360,9179,"e061b6f25451946f08dd3baa9cbf46786074f93ccd856adb7101a05f6ef9454b",["https://www.eng.tohoku.ac.jp/research/researchers/v-%2C-id%2C7a80665a-3b36-4da3-a774-b4eabd2fa0cf.html","https://www.bme.tohoku.ac.jp/file/edu/handbook_2026.pdf#page=159"]],
  [13860,13002,"484e63b6f9560e35841ac4ecc1e5e5025b8ddf087bcc5bfc5981ee1f35f3c3ba",["https://www.eng.tohoku.ac.jp/research/researchers/v-%2C-id%2C3f652ae9-1d4e-44be-b52b-b437c9c4725c.html","https://www.bureau.tohoku.ac.jp/kenkyo/fb/files/adviser/3.pdf#page=2"]]
];

function profile(person,rows,state){
  const sources=rows.map(s=>({...s,unavailable:!!state.files.get(s.file)?.issue}));
  return summarize(person,sources,new Map()).profile;
}

export function plan(state,index,rows,now){
  const byNumber=new Map(rows.map(r=>[r.number,r]));
  check(byNumber.size===rows.length&&reviewed.length===33&&corrections.length===2,"scope");
  const work={...state,people:new Map(state.people),sources:new Map(state.sources),choices:new Map(state.choices)};
  const skipped=[],promoted=[],linked=[];
  function live(n){
    const r=byNumber.get(n),p=index.get(r?.id),old=state.people.get(r?.id);
    if(!p||!old||old.merged||official(old)||!p.mail||!p.name||!p.rawSchool||
      p.id!==r.id||p.name!==r.name||p.mail!==r.mail||p.rawSchool!==r.school||p.faculty!==r.faculty)return;
    return p;
  }
  for(const [n,hash,urls] of reviewed){
    const p=live(n);
    if(!p||signature(p)!==hash){skipped.push([n,"identity"]);continue}
    if(!p.unique||!p.mailUnique||!p.campusMail||p.inferred||!p.domain||
      byNumber.get(n).flags?.includes("conflict")){skipped.push([n,"conflict"]);continue}
    const old=state.people.get(p.id),prior=old.academicReview;
    if(prior?.checkedAt>1798667562091||old.reviewDate>"2026-12-31"){skipped.push([n,"newer"]);continue}
    const review={...prior,values:{...prior?.values},source:{...prior?.source},web:{...prior?.web},
      url:urls[0],method:"pending8-review33",date:"2026-12-31",checkedAt:now,
      approval:{batch,number:n,urls,at:now}};
    work.people.set(p.id,{...old,academicReview:review});
    promoted.push({id:p.id,n});
  }
  for(const [from,to,hash,urls] of corrections){
    const a=live(from),b=live(to);
    if(!a||!b||a.id===b.id||a.school!==b.school||!b.school||norm(a.name)!==norm(b.name)||
      signature(b)!==hash||!a.mail.endsWith(".ac.ip")||a.mail.slice(0,-2)+"jp"!==b.mail){
      skipped.push([from,"identity"]);continue
    }
    const src=state.people.get(a.id),dst=state.people.get(b.id);
    const both=[...state.sources.values()].filter(s=>s.professor===a.id||s.professor===b.id);
    const prior=both.filter(s=>s.professor===b.id);
    if(!a.mailUnique||!b.mailUnique||src.manual||src.verified||src.reviewDate||Object.keys(src.edits||{}).length||
      src.mailEvents?.length||src.mailFields||src.mailIdentity||dst.manual||!prior.length||both.length===prior.length||
      both.some(s=>!s.historical||(!s.removed&&s.email&&norm(s.email)!==(s.professor===a.id?a.mail:b.mail)))){
      skipped.push([from,"conflict"]);continue
    }
    // Preserve the canonical profile even when the misspelled source sorts first.
    const before=profile(dst,prior,state),combined=profile(dst,both,state);
    const edits={...dst.edits};
    for(const k of fields)if(k!=="status"&&before[k]!==combined[k]&&!Object.hasOwn(edits,k))edits[k]=before[k];
    if(!Object.hasOwn(edits,"email"))edits.email=before.email;
    const canonical={...dst,edits,addressCorrection:{batch,from,to,urls,at:now}};
    const after=profile(canonical,both,state);
    if(norm(after.email)!==b.mail||fields.some(k=>before[k]!==after[k])){
      skipped.push([from,"profile"]);continue
    }
    merge(work,b.id,a.id);
    work.people.set(b.id,canonical);
    linked.push({from:a.id,to:b.id,number:from});
  }
  return {work,promoted,linked,skipped};
}

export async function publish33({db,state,store,env,info,closed}){
  const allowed=()=>!closed()&&Date.now()>=Date.parse("2026-12-31T08:40:00Z")&&Date.now()<Date.parse("2027-01-01T04:00:00Z")&&
    env.RAILWAY_SERVICE_ID==="6698fe26-d4b6-4535-b3a1-ae908005cf70"&&
    env.RAILWAY_ENVIRONMENT_ID==="b1df6f60-94fc-4c3c-ae90-31fe67a2dbfe"&&
    env.RAILWAY_PROJECT_ID==="f8bde49b-2021-4838-9812-bbca7f46d1cf"&&!!env.RAILWAY_VOLUME_MOUNT_PATH;
  if(!allowed())return;
  const receipt=()=>db.prepare("SELECT data FROM professor_runs WHERE id=?").bind(batch).first();
  if(await receipt()){info("approved33-skip",{alreadyCommitted:true});return}
  const sealed=JSON.parse(await readFile(join(env.RAILWAY_VOLUME_MOUNT_PATH,"s-profile",".faculty-pending8-20261231.json"),"utf8"));
  approvedRows(sealed);
  const {index,verified}=prepare(state,store,[]);
  const now=Date.now(),pending=index.size;
  const {work,promoted,linked,skipped}=plan(state,index,sealed.rows,now);
  const stats={officialBefore:verified,pendingBefore:pending,promoted:promoted.length,linked:linked.length,skipped};
  info("approved33-check",stats);
  check(allowed()&&promoted.length+linked.length>0,"precheck");
  const data=JSON.stringify({batch,now,promoted,linked,skipped});
  const marker=db.prepare("INSERT INTO professor_runs(id,started,data) VALUES(?,?,?)").bind(batch,now,data);
  const committed={...state};
  const modified=["people","sources","choices"].flatMap(k=>[...work[k]].filter(([id,v])=>v!==state[k].get(id)).map(([id])=>[k,id]));
  await change(db,committed,{actor:"system",batch,extra:[marker],action:"授权核查入库及错址归并",
    reason:"12月31日逐条查重后转入正式库 "+promoted.length+" 人，东北大学邮箱后缀纠错归并 "+linked.length+" 组"},
    s=>Object.assign(s,work));
  Object.assign(state,committed);
  check((await receipt())?.data===data,"journal");
  const read=await db.batch(modified.map(([k,id])=>db.prepare("SELECT data FROM professor_"+k+" WHERE id=?").bind(id)));
  for(const [i,[k,id]] of modified.entries()){
    const value=JSON.parse(read[i].results[0].data);
    check(JSON.stringify(value)===JSON.stringify(work[k].get(id)),"readback");
    state[k].set(id,value);
  }
  const visible=new Set(formalList(state,store,true).map(x=>x.profile.id));
  const waiting=new Map(formalList(state,store,"pending").map(x=>[x.profile.id,x.profile]));
  check(visible.size===verified+promoted.length&&waiting.size===pending-promoted.length-linked.length&&
    promoted.every(p=>visible.has(p.id)&&!waiting.has(p.id))&&linked.every(p=>!waiting.has(p.from)&&
      state.people.get(p.from).merged===p.to&&norm(waiting.get(p.to).email)===index.get(p.to).mail&&
      ![...state.sources.values()].some(s=>s.professor===p.from)),"publication");
  info("approved33-finish",{...stats,official:visible.size,pending:waiting.size,readback:modified.length,journal:true});
}
