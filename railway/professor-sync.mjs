import { bindingManager } from "./professor-bindings.mjs";
import { decode, surnameOnly } from "./mail-analysis.mjs";
import { mailContext } from "./mail-context.mjs";
import { compact, digest, evidence, extractProfessor, model } from "./professor-ai.mjs";
import { driveCredential, mailCredential } from "./professor-credential.mjs";
import { eventFor, matcher, publish } from "./direct-store.mjs";
import { directCheckpoint, sampleNotes } from "./direct-checkpoint.mjs";
import { snapshot } from "./professor-store.mjs";

import { testSubject } from "./sync-checks.mjs";
const signature = (c, rows) =>
  digest([
    model,
    c.address,
    c.manual,
    c.name,
    c.school,
    c.faculty,
    c.lab,
    rows.map((r) => [r.id, r.kind, r.hash]),
  ]);
export function professorSync(store, validate, env = process.env, adapters = {}) {
  const { all, run, one, tx } = store;
  for (const sql of [
    "CREATE TABLE IF NOT EXISTS professor_targets (service TEXT PRIMARY KEY,student TEXT NOT NULL,file TEXT UNIQUE NOT NULL, enabled INTEGER DEFAULT 0, test INTEGER DEFAULT 0, issue TEXT, checked INTEGER)",
    "CREATE TABLE IF NOT EXISTS professor_profiles (contact INTEGER PRIMARY KEY, fingerprint TEXT, fields TEXT, processed INTEGER, exported TEXT, reply_hash TEXT, row_number INTEGER, issue TEXT, retry INTEGER DEFAULT 0)",
    "CREATE TABLE IF NOT EXISTS professor_confirmations (service TEXT PRIMARY KEY,student TEXT NOT NULL,file TEXT UNIQUE NOT NULL,blank INTEGER NOT NULL,approved INTEGER NOT NULL)",
    "CREATE INDEX IF NOT EXISTS mail_contact_links ON links(contact,msg)",
    "CREATE TABLE IF NOT EXISTS professor_email_exports(contact INTEGER PRIMARY KEY, stamp TEXT, issue TEXT)",
  ])
    run(sql);
  let credential = {};
  try {
    credential = mailCredential(store, env);
  } catch {
    console.warn("Mail AI credential unavailable");
  }
  let drive = {};
  try {
    drive = driveCredential(store, env);
  } catch {
    console.warn("Mail Drive credential unavailable");
  }
  const {db,directory}=adapters;
  const ai=adapters.ai||extractProfessor;
  const context=mailContext(store,{key:credential.key,query:adapters.archiveQuery,manual:adapters.manual,ai:adapters.roleAI});
  const matches=bindingManager(store,drive.account,adapters.roster,adapters,()=>{},env);
  const flags={ai:!!credential.key,drive:!!drive.account,email:false,direct:env.MAIL_DIRECT!=="0",excel:false};
  let closed=false,running=false,timer,prepared=false,lastAudit=0;
  const log=(stage,data)=>console.info("mail-direct",stage,JSON.stringify(data));
  const nowSql="CAST(unixepoch('subsec')*1000 AS INTEGER)";
  // Same SQLite transaction as classification, reassignment, removal or contact edits.
  // No dependency on Drive, background worker health or an AI credential.
  tx(()=>{
    run("CREATE TABLE IF NOT EXISTS direct_control(id INTEGER PRIMARY KEY, since INTEGER, last_id INTEGER, ready INTEGER DEFAULT 0, pilot TEXT, expanded INTEGER, stopped TEXT)");
    run("CREATE TABLE IF NOT EXISTS direct_legacy(msg INTEGER PRIMARY KEY)");
    run("CREATE TABLE IF NOT EXISTS direct_jobs(contact INTEGER PRIMARY KEY,rev INTEGER,since INTEGER,state TEXT,fp TEXT,fields TEXT,extracted INTEGER,done INTEGER,issue TEXT,retry INTEGER,proof TEXT,professor TEXT)");
    run("CREATE TABLE IF NOT EXISTS direct_cache(fp TEXT PRIMARY KEY,fields TEXT)");
    const initial=run("INSERT OR IGNORE INTO direct_control(id,since,last_id) SELECT 1,?,coalesce(max(id),0) FROM messages",Date.now()).changes;
    const mark=(id)=>"INSERT INTO direct_jobs(contact,rev,since,state) VALUES("+id+",1,"+nowSql+",'queued') ON CONFLICT(contact) DO UPDATE SET rev=rev+1,state='queued',issue=NULL,retry=0,since=CASE WHEN state IN ('queued','ai','write') THEN since ELSE excluded.since END,extracted=NULL,done=NULL";
    for(const [op,r] of [["INSERT","NEW"],["DELETE","OLD"]])
      run("CREATE TRIGGER IF NOT EXISTS direct_link_"+op+" AFTER "+op+" ON links WHEN EXISTS(SELECT 1 FROM messages m,direct_control d WHERE m.id="+r+".msg AND ((m.id>d.last_id AND m.at>=d.since) OR m.id IN(SELECT msg FROM direct_legacy))) BEGIN "+mark(r+".contact")+"; END");
    run("CREATE TRIGGER IF NOT EXISTS direct_edit AFTER UPDATE OF name,school,faculty,lab,manual ON contacts WHEN EXISTS(SELECT 1 FROM direct_jobs WHERE contact=NEW.id) BEGIN "+mark("NEW.id")+"; END");
    run("CREATE TRIGGER IF NOT EXISTS direct_kind AFTER UPDATE OF kind,service,partial ON messages BEGIN UPDATE direct_jobs SET rev=rev+1,state='queued',retry=0,done=NULL,extracted=NULL,issue=NULL,since="+nowSql+" WHERE contact IN (SELECT contact FROM links WHERE msg=NEW.id); END");
    if(initial){
      run("INSERT OR IGNORE INTO direct_legacy SELECT m.id FROM professor_profiles p JOIN links l ON l.contact=p.contact JOIN messages m ON m.id=l.msg WHERE p.fingerprint IS NOT NULL AND (p.exported IS NULL OR p.exported<>p.fingerprint) AND m.kind IN ('sent','reply') AND m.partial=0");
      run("INSERT OR IGNORE INTO direct_legacy SELECT id FROM messages WHERE kind='pending' AND partial=0");
      run("INSERT OR IGNORE INTO direct_jobs(contact,rev,since,state) SELECT DISTINCT contact,1,?,'queued' FROM links WHERE msg IN (SELECT msg FROM direct_legacy)",Date.now());
    }
  });
  const control=()=>one("SELECT * FROM direct_control WHERE id=1");
  const cutoff=control();
  const job=id=>one("SELECT * FROM direct_jobs WHERE contact=?",id);
  const contact=id=>one("SELECT * FROM contacts WHERE id=?",id);
  const rowsFor=(c,history=false)=>all(`SELECT m.id,m.mid,m.hash,m.dir,m.kind,m.at,m.box,m.subject,m.sender,m.recipients,m.manual,b.address,b.enabled FROM messages m
    JOIN links l ON l.msg=m.id JOIN boxes b ON b.id=m.box
    WHERE l.contact=? AND m.service=? AND b.student=? AND m.partial=0
    AND ((m.kind='sent' AND m.dir='out') OR (m.kind IN ('reply','bounce') AND m.dir='in'))
    AND (? OR (m.id>? AND m.at>=?) OR m.id IN (SELECT msg FROM direct_legacy)) ORDER BY m.at,m.id`,
    c.id,c.service,c.student,+history,cutoff.last_id,cutoff.since).filter(m=>!testSubject.test(m.subject));
  function item(c,history=false){
    const rows=rowsFor(c,history),unique=new Map();
    const fields={name:c.name,school:c.school,faculty:c.faculty,lab:c.lab};
    let ambiguous=false;
    for(const m of rows){
      if(m.kind==="sent"&&(!JSON.parse(m.recipients).includes(c.address)||m.sender!==m.address))ambiguous=true;
      if(m.kind==="reply"&&m.sender!==c.address)ambiguous=true;
      const e=eventFor(c,m);
      if(!unique.has(e.key))unique.set(e.key,e);
    }
    const events=[...unique.values()];
    const sent=rows.some(m=>m.kind==="sent");
    const prior=one("SELECT * FROM professor_profiles WHERE contact=?",c.id);
    const source=rowsFor(c,true).filter(m=>m.kind!=="bounce");
    const cached=prior?.fields&&prior.fingerprint===signature(c,source);
    if(cached)Object.assign(fields,JSON.parse(prior.fields));
    return {...c,fields,rows,events,sent,ambiguous,cached,fp:signature(c,rows)};
  }
  async function extract(c){
    if(c.cached||!c.events.length||c.ambiguous||c.rows.every(m=>m.kind==="bounce"))return;
    const snippets={out:[],signature:[]};
    for(const row of c.rows.filter(r=>r.kind!=="bounce").slice(-8)){
      if(row.kind==="sent"&&JSON.parse(row.recipients).length!==1)continue;
      const m=await decode(store.read("original:"+row.address,one("SELECT raw FROM messages WHERE id=?",row.id).raw));
      if(m.flags)continue;
      const part=evidence(m.body,row.dir,c.name);
      const list=row.dir==="out"?snippets.out:snippets.signature;
      if(part&&!list.includes(part))list.push(part);
    }
    snippets.out=snippets.out.slice(0,2);snippets.signature=snippets.signature.slice(-2);
    if(!snippets.out.length&&!snippets.signature.length)return;
    const fp=digest([model,c.student,c.service,c.address,snippets]);
    const cache=one("SELECT fields FROM direct_cache WHERE fp=?",fp);
    if(!cache&&!credential.key&&!adapters.ai)throw Error("ai");
    const v=cache?JSON.parse(cache.fields):await ai(snippets,credential.key);
    if(!cache)run("INSERT OR IGNORE INTO direct_cache VALUES(?,?)",fp,JSON.stringify(v));
    for(const k of ["name","school","faculty","major","title","labName","lab"]){
      if(!v[k])continue;
      // Keep independent AI name evidence for verification against the catalog.
      if(k==="name" && c.sent && surnameOnly(c.fields.name,v.name)){
        c.extractedFullName=v.name;
        continue;
      }
      if(k==="name" && c.sent && surnameOnly(v.name,c.fields.name))continue;
      if(["school","name"].includes(k)&&c.fields[k]&&compact(c.fields[k])!==compact(v[k]))c.ambiguous=true;
      c.fields[k]||=v[k];
    }
  }
  async function prepare(){
    if(prepared)return;
    if(!control().ready){
      if(env.RAILWAY_ENVIRONMENT_ID){
        const copy=await directCheckpoint(directory,db);
        log("backup",copy);
        void sampleNotes(store,drive.account).then(x=>log("sample",x)).catch(()=>log("sample",{failed:true}));
      }
      const state=await snapshot(db),{match,byId}=matcher(state);
      const people=await adapters.roster?.()||[];
      const preview={version:env.RAILWAY_GIT_COMMIT_SHA?.slice(0,8),services:people.length,mailboxes:one("SELECT count(*) n FROM boxes WHERE enabled=1").n,
        oldWrites:one("SELECT count(*) n FROM professor_targets WHERE enabled=1").n,matched:0,create:0,review:0,skip:0,sent:0,reply:0,pending:0,unfinished:inspect().length,cutoff:cutoff.since,lastId:cutoff.last_id};
      const sent=new Set();
      for(const c of all("SELECT * FROM contacts")){
        const i=item(c,true);
        if(!i.events.length){preview.skip++;continue}
        const m=match(i);
        preview[m.issue?"review":m.created?"create":"matched"]++;
        for(const e of i.events)if(e.kind!=="bounce")preview[e.kind]++;
        if(i.sent)sent.add(JSON.stringify([i.student,i.service,compact(i.address)]));
      }
      for(const [service,row] of state.choices)for(const id of row.ids)
        if(byId.has(id)&&!sent.has(JSON.stringify([row.student,service,compact(byId.get(id).email)])))preview.pending++;
      log("preview",preview);
      const pilot=people.find(x=>x.mail)?.service||people[0]?.service||"";
      tx(()=>{
        run("UPDATE professor_targets SET enabled=0 WHERE enabled<>0");
        run("UPDATE direct_control SET ready=1,pilot=? WHERE id=1",pilot);
        run("INSERT INTO audit(actor,at,action,detail) VALUES('system',?,'mail-direct-start',?)",Date.now(),JSON.stringify(preview));
      });
    }
    prepared=true;
  }
  function inspect(){
    return all("SELECT j.*,c.student,c.service,c.id FROM direct_jobs j JOIN contacts c ON c.id=j.contact");
  }
  async function reconcile(){
    const jobs=inspect(),known=new Set(jobs.map(j=>j.id));
    const ids=all("SELECT DISTINCT l.contact FROM links l JOIN messages m ON m.id=l.msg WHERE ((m.id>? AND m.at>=?) OR m.id IN (SELECT msg FROM direct_legacy)) AND m.partial=0 AND m.kind IN ('sent','reply','bounce')",cutoff.last_id,cutoff.since);
    const actual=new Map(),seen=new Set();
    const persisted=(await db.prepare(`SELECT id,data FROM professor_people WHERE data LIKE '%"mailEvents":%'`).all()).results;
    for(const row of persisted){
      const p=JSON.parse(row.data);
      if(p.merged)continue;
      for(const e of p.mailEvents||[]){
        if(seen.has(e.key))throw Error("duplicate");
        seen.add(e.key);
        if(!actual.has(e.contact))actual.set(e.contact,[]);
        actual.get(e.contact).push({...e,professor:p.id});
      }
    }
    let missing=0,verifiedSent=0,inconsistent=0;
    for(const id of new Set([...ids.map(x=>x.contact),...actual.keys()])){
      if(known.has(id))continue;
      const c=contact(id);
      if(!c||(!item(c).events.length&&!actual.has(id)))continue;
      missing+=run("INSERT OR IGNORE INTO direct_jobs(contact,rev,since,state,issue) VALUES(?,1,?,'queued','missing')",id,Date.now()).changes;
    }
    for(const j of jobs){
      if(j.state!=="done")continue;
      const c=item(contact(j.id)),found=actual.get(j.id)||[];
      // Independent V2 receipt. Only aggregates leave the hourly reconciliation.
      if(j.proof!==digest(c.events) || c.ambiguous || found.length!==c.events.length ||
         c.events.some(e=>!found.some(x=>x.professor===j.professor &&
           ["key","student","service","box","msg","contact","kind","at"].every(k=>x[k]===e[k])))) inconsistent++;
      else if(!j.issue&&j.professor)verifiedSent+=c.events.filter(e=>e.kind==="sent").length;
      if(found.length!==c.events.length||c.events.some(e=>!found.some(x=>x.key===e.key&&x.kind===e.kind&&x.student===e.student&&x.service===e.service&&x.msg===e.msg))){
        missing+=run("UPDATE direct_jobs SET state='queued',since=?,rev=rev+1,issue='missing' WHERE contact=? AND rev=?",Date.now(),j.id,j.rev).changes;
      }else if(found.length&&found.some(x=>x.professor!==j.professor)){
        const prior=(await db.prepare("SELECT data FROM professor_people WHERE id=?").bind(j.professor).first());
        if(!prior||found.some(x=>x.professor!==JSON.parse(prior.data).merged))throw Error("misbound");
        run("UPDATE direct_jobs SET professor=? WHERE contact=? AND rev=?",found[0].professor,j.id,j.rev);
      }
    }
    lastAudit=Date.now();
    store.monitor?.record("direct:check",{at:lastAudit,missing,events:seen.size,verifiedSent,inconsistent});
    log("reconcile",{missing,events:seen.size,jobs:jobs.length});
    return missing;
  }
  async function scan(only){
    if(closed||running||!db)return false;
    running=true;
    let batch=[];
    const pulse=(step)=>store.monitor?.pulse("extract",step);
    pulse("start");
    try{
      await prepare();
      const cfg=control();
      if(!flags.direct||env.MAIL_DIRECT==="0"||cfg.stopped){pulse("success");return false}
      if(!lastAudit||Date.now()-lastAudit>=3600000)await reconcile();
      const pilot=env.RAILWAY_ENVIRONMENT_ID&&!cfg.expanded;
      const eligible=j=>!pilot||j.service===cfg.pilot;
      const queue=inspect().filter(j=>eligible(j)&&(only?j.id===only.contact&&j.service===only.service&&j.student===only.student:
        !["done","review"].includes(j.state)&&!(j.retry>Date.now()))).sort((a,b)=>a.since-b.since);
      for(const j of queue.slice(0,20)){
        if(closed)return false;
        const c=item(contact(j.id));
        if(!c.events.length&&!j.professor&&!j.proof&&!j.extracted&&!j.fp&&!j.issue){run("DELETE FROM direct_jobs WHERE contact=? AND rev=?",j.id,j.rev);continue;}
        c.rev=j.rev;
        if(c.rows.length&&(!await validate(c)||!c.rows.some(r=>r.enabled))){
          run("UPDATE direct_jobs SET state='review',issue='服务或邮箱已暂停' WHERE contact=? AND rev=?",j.id,j.rev);
          continue;
        }
        pulse("progress");
        try{
          await extract(c);
          if(closed)return false;
          if(run("UPDATE direct_jobs SET state='write',fp=?,fields=?,extracted=coalesce(extracted,?),issue=NULL,retry=0 WHERE contact=? AND rev=?",c.fp,JSON.stringify(c.fields),Date.now(),j.id,j.rev).changes)batch.push(c);
        }catch{
          if(!closed)run("UPDATE direct_jobs SET state='ai',issue='提取延迟',retry=? WHERE contact=? AND rev=?",Date.now()+120000,j.id,j.rev);
        }
      }
      if(batch.length){
        const valid=async()=>{
          if(closed||env.MAIL_DIRECT==="0"||control().stopped)return false;
          for(const c of batch)if(c.events.length&&!await validate(c))return false;
          return !closed&&batch.every(c=>job(c.id)?.rev===c.rev&&item(contact(c.id)).fp===c.fp);
        };
        await publish(db,batch,valid,adapters.afterCommit);
        tx(()=>{
          for(const c of batch){
            const r=c.result;
            run("INSERT INTO audit(actor,at,action,detail) VALUES('system',?,'mail-direct-result',?)",Date.now(),
              JSON.stringify({contact:c.id,rev:c.rev,professor:r.id,review:r.issue,conflicts:r.conflicts,events:c.events.map(e=>e.msg)}));
            run("UPDATE direct_jobs SET state=?,done=?,issue=?,professor=?,proof=?,retry=0 WHERE contact=? AND rev=?",
              r.issue?"review":"done",Date.now(),r.issue||(r.conflicts?.length?"已保留原值，字段待核对":null),r.id||null,
              digest(c.events),c.id,c.rev);
          }
        });
        log("readback",{jobs:batch.length,surnameMatches:batch.filter(c=>c.result.canonical).length,review:batch.filter(c=>c.result.issue).length,linked:batch.filter(c=>c.result.id).length});
      }
      if(pilot&&store.directoryVerified>=cutoff.since&&!inspect().some(j=>eligible(j)&&!["done","review"].includes(j.state))){
        if(!await reconcile()){
          run("UPDATE direct_control SET expanded=? WHERE id=1",Date.now());
          log("expanded",{since:cfg.since,directory:store.directoryVerified,at:Date.now(),excel:false,ai:flags.ai,
            activeWrites:one("SELECT count(*) n FROM professor_targets WHERE enabled=1").n,
            queued:inspect().filter(j=>!["done","review"].includes(j.state)).length});
        }
      }
      pulse("success");
      return !!batch.length;
    }catch(e){
      if(closed)return false;
      const reason=["stale","duplicate","misbound","readback","space"].includes(e.message)?e.message:prepared?"database":"preflight";
      if(reason==="duplicate"||reason==="misbound"){
        run("UPDATE direct_control SET stopped=? WHERE id=1",reason);
        store.monitor?.record("direct:check",{at:Date.now(),missing:1,duplicate:true});
      }
      if(reason!=="stale")for(const c of batch)run("UPDATE direct_jobs SET state='write',issue=?,retry=? WHERE contact=? AND rev=?",reason,Date.now()+60000,c.id,c.rev);
      log("deferred",{reason,jobs:batch.length});
      pulse("failed");
      return false;
    }finally{running=false}
  }
  const details=c=>{
    const j=job(c.id),p=one("SELECT fields FROM professor_profiles WHERE contact=?",c.id);
    return {info:JSON.parse(j?.fields||p?.fields||"null")||undefined,profileIssue:j?.issue,
      directState:j?.state==="done"?"已入库":j?.state==="review"?"待核对":j?.state==="write"?"待入库":j?"待提取":""};
  };
  const settings=(student,ids)=>ids.map(service=>{
    const list=inspect().filter(j=>j.student===student&&j.service===service);
    return {service,enabled:flags.direct,extracted:list.filter(j=>j.extracted).length,written:list.filter(j=>j.state==="done"&&j.professor).length,
      review:list.filter(j=>j.state==="review"||j.state==="done"&&j.issue).length,
      status:!flags.direct||control().stopped?"已暂停":!prepared?"准备中":!credential.key?"等待 AI 授权":"邮件直连"};
  });
  if(!adapters.manual&&db){
    timer=setInterval(scan,60000);timer.unref();
    store.onDirectoryVerified=()=>void scan();
    void scan();
  }
  return {scan,inspect,flags,matches,settings,details,reconcile,context,publicKey:drive.publicKey||credential.publicKey,
    close(){closed=true;context.close();matches.close();clearInterval(timer);store.onDirectoryVerified=undefined}};
}
