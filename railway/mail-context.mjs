import { decode } from "./mail-analysis.mjs";
import { compact } from "./professor-ai.mjs";
import { facts, inferRoles } from "./mail-roles.mjs";
import { testSubject } from "./sync-checks.mjs";

// Suggestions live on the message. Only the established sent/reply path owns
// contact links and only a human can record a formal application or result.
export function mailContext(store,{key,query,ai=inferRoles,manual=false,log=console.info}) {
  const {one,all,run,tx}=store;
  tx(()=>{
    run(`CREATE TABLE IF NOT EXISTS mail_context(
      msg INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
      state TEXT NOT NULL DEFAULT 'pending', retry INTEGER DEFAULT 0, attempts INTEGER DEFAULT 0,
      result TEXT, changed INTEGER, original TEXT)`);
    run("CREATE INDEX IF NOT EXISTS context_pending ON mail_context(state,retry)");
    if(!one("SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='context_enqueue'")){
      // Initial rollout processes unresolved outgoing reviews only. Do not
      // replay the historical mail archive or disturb manually resolved rows.
      run(`INSERT OR IGNORE INTO mail_context(msg) SELECT m.id FROM messages m JOIN boxes b ON b.id=m.box
        WHERE m.dir='out' AND b.enabled=1 AND m.kind='review' AND m.manual=0 AND m.partial=0
        AND m.service IS NOT NULL AND NOT EXISTS (SELECT 1 FROM links WHERE msg=m.id)`);
      run(`CREATE TRIGGER context_enqueue AFTER UPDATE OF kind ON messages
        WHEN OLD.kind='pending' AND NEW.kind IN ('review','office','sent','reply')
          AND NEW.partial=0 AND NEW.manual=0 AND NEW.service IS NOT NULL
        BEGIN INSERT OR IGNORE INTO mail_context(msg) VALUES(NEW.id); END`);
      run(`CREATE TRIGGER context_invalidate AFTER UPDATE OF kind,service,manual ON messages
        WHEN NEW.manual=1 OR NEW.service IS NOT OLD.service OR NEW.kind IS NOT OLD.kind
        BEGIN DELETE FROM mail_context WHERE msg=NEW.id AND state='done'; END`);
    }
  });
  const info=id=>JSON.parse(one("SELECT result FROM mail_context WHERE msg=? AND state='done'",id)?.result||"null");
  let busy=false,closed=false,timer;
  async function analyze(row){
    const {id,dir,student,service,box,address}=row;
    const data=await decode(store.read("original:"+address,row.raw));
    if(closed || testSubject.test(data.subject) || ["bounce","auto"].includes(data.flags) ||
        (dir==="out" && (data.from!==address || data.to.length!==1)) || (dir==="in" && !data.from))return;
    const peer=dir==="out"?data.to[0]:data.from;
    const history=data.refs.length?all(`SELECT subject FROM messages WHERE box=? AND service=? AND id<>?
      AND mid IN (SELECT value FROM json_each(?)) AND partial=0 AND at<=? AND
      ((dir='in' AND sender=?) OR (dir='out' AND json_array_length(recipients)=1 AND json_extract(recipients,'$[0]')=?))
      ORDER BY at DESC LIMIT 5`,box,service,id,JSON.stringify(data.refs),row.at,peer,peer):[];
    const direct=["sent","reply"].includes(row.kind);
    const before=facts(data,dir,history);
    if(!before.officeName && !direct && row.kind!=="office")return;
    if(!before.signals.topics.length && !before.officeName && !before.professor && !before.signals.staffMailbox)return;
    const active=await query(`SELECT data FROM services WHERE id=? AND student_id=?
      AND NOT EXISTS(SELECT 1 FROM deleted_services WHERE service_id=?)
      AND NOT EXISTS(SELECT 1 FROM deleted_students WHERE student_id=?)`,service,student,service,student);
    if(!active.length || !["progress","applying","paused"].includes(JSON.parse(active[0].data).phase))return;
    const day=new Date(row.at+9*3600000).toISOString().slice(0,10);
    const entries=await query("SELECT data FROM entries WHERE student_id=? AND id NOT IN (SELECT id FROM deleted_service_entries)",student);
    const notes=entries.map(x=>JSON.parse(x.data)).filter(e=>e.serviceId===service && !e.voided && e.date && e.date<=day &&
      ["progress","application"].includes(e.kind) && typeof e.body==="string").sort((a,b)=>b.date.localeCompare(a.date));
    const f=facts(data,dir,history,notes);
    const linked=all(`SELECT c.id,c.name,c.school,c.address FROM contacts c JOIN links l ON l.contact=c.id
      WHERE c.student=? AND c.service=? AND l.msg=?`,student,service,id);
    if(direct && (linked.length!==1 || linked[0].address!==peer))return;
    const prior=all(`SELECT DISTINCT c.id,c.name,c.address,c.school FROM contacts c JOIN links l ON l.contact=c.id
      JOIN messages m ON m.id=l.msg WHERE c.student=? AND c.service=? AND m.service=c.service
      AND m.dir='out' AND m.kind='sent' AND m.partial=0`,student,service);
    if(closed)return;
    const predicted=await ai({...f.signals,verifiedTeacherAddress:direct},key);
    if(closed)return;
    const staff=["学校教务","秘书"].includes(predicted.party) && !!f.officeName && !direct &&
      (predicted.party!=="秘书" || f.signals.secretary) &&
      !f.roleConflict && !linked.length && !prior.some(c=>c.address===peer) &&
      ["学校事务","出愿跟进"].includes(predicted.route);
    const related=f.professor && !f.roleConflict && predicted.adviser==="关联" &&
      (f.signals.sameTeacherInBoth||f.signals.priorTeacher||f.signals.teacherInBody);
    const professor=direct?linked[0].name:related?f.professor:"";
    const school=direct?linked[0].school||f.school:f.school;
    const candidates=prior.filter(c=>school && professor && compact(c.school)===compact(school) &&
      compact(c.name)===compact(professor) && c.address!==peer);
    const stage=f.signals.topics.some(t=>t.stage===predicted.stage)?predicted.stage:"待核对";
    const confident=staff && !!school && !data.cc.length && !f.roleConflict &&
      (!f.signals.teacherInTitle || related) && candidates.length<=1;
    const result={school,person:direct?linked[0].name:f.officeName,
      role:direct?"教授":staff?predicted.party:"待核对",professor,
      contact:direct?linked[0].id:candidates.length===1?candidates[0].id:null,
      stage,route:direct?"教授联系":confident?(stage==="出愿手续"?"学校事务 · 出愿跟进":"学校事务"):"待核对",
      consentDate:f.noteDate,thread:history.length>0};
    return {result,apply:confident && row.kind==="review",peer};
  }
  const eligible=` FROM mail_context q JOIN messages m ON m.id=q.msg JOIN boxes b ON b.id=m.box
    WHERE q.state='pending' AND b.enabled=1 AND m.partial=0 AND m.manual=0 AND m.service IS NOT NULL
    AND m.kind IN ('review','office','sent','reply')`;
  async function scan(){
    if(closed||busy||(!key && ai===inferRoles)||!query)return;
    busy=true;
    try{
      const pending=all("SELECT m.id"+eligible+" AND q.retry<=? ORDER BY (m.kind='review') DESC,q.msg LIMIT 12",Date.now());
      for(const {id} of pending){
        if(closed)return;
        const row=one("SELECT m.*,b.address,b.student,q.attempts"+eligible+" AND m.id=?",id);
        if(!row)continue;
        try{
          const answer=await analyze(row);
          if(closed)return;
          tx(()=>{
            const current=one("SELECT m.kind,m.service,m.hash"+eligible+" AND m.id=?",id);
            if(!current||current.kind!==row.kind||current.service!==row.service||current.hash!==row.hash)return;
            if(!answer){run("UPDATE mail_context SET state='skipped' WHERE msg=?",id);return}
            const {result,apply,peer}=answer;
            if(apply){
              if(one("SELECT 1 FROM links WHERE msg=?",id)||one("SELECT 1 FROM contacts WHERE student=? AND service=? AND address=?",row.student,row.service,peer)){
                run("UPDATE mail_context SET state='skipped' WHERE msg=?",id);return;
              }
              run("UPDATE messages SET kind='office',reason=? WHERE id=?","AI 识别 · "+result.role+" · "+result.stage,id);
              run("INSERT INTO audit(actor,at,action,detail) VALUES('system',?,'mail-role',?)",Date.now(),JSON.stringify({id,before:[row.kind,row.reason],after:"office"}));
            }
            run("UPDATE mail_context SET state='done',result=?,changed=?,original=? WHERE msg=?",JSON.stringify(result),+apply,row.kind,id);
            const saved=info(id);
            if(JSON.stringify(saved)!==JSON.stringify(result))throw Error("readback");
            const proof=one("SELECT kind,(SELECT count(*) FROM links WHERE msg=?) AS links FROM messages WHERE id=?",id,id);
            if(!saved || (apply && (proof.kind!=="office"||proof.links)))throw Error("readback");
            log("mail-roles",JSON.stringify({direction:row.dir,before:row.kind,after:proof.kind,role:saved.role,
              stage:saved.stage,associated:!!saved.professor,schoolNote:!!saved.consentDate,links:proof.links,verified:true,
              separateRoles:!!saved.person && !!saved.professor && saved.person!==saved.professor}));
          });
        }catch{
          if(closed)return;
          run("UPDATE mail_context SET attempts=attempts+1,retry=? WHERE msg=?",Date.now()+Math.min(21600000,60000*2**Math.min(row.attempts,9)),id);
          log("mail-roles deferred");
        }
      }
    }catch{if(!closed)log("mail-roles scan unavailable")}finally{busy=false}
  }
  if(!manual && query && key){timer=setInterval(scan,60000);timer.unref();void scan()}
  return {scan,info,close(){closed=true;clearInterval(timer)}};
}
