import { DatabaseSync, backup } from "node:sqlite";
import { join } from "node:path";
import { mkdir, stat, statfs, rename, chmod } from "node:fs/promises";
import { gzipSync, gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { driveSession, readBoundBook } from "./professor-drive.mjs";
import { openTable } from "./professor-sheet.mjs";

// The mail/monitor WALs and the PostgreSQL directory have separate lifecycles.
// Retain a private, verified pre-cutover copy. Never restore over live data.
export async function directCheckpoint(root, db) {
  const dir=join(root,"before-direct-v1");
  await mkdir(dir,{recursive:true,mode:0o700});
  const usage=await statfs(dir);
  const files=["application-mail.sqlite","sync-monitor.sqlite"];
  const sizes=await Promise.all(files.map(f=>stat(join(root,f)).catch(()=>null)));
  if(usage.bavail*usage.bsize < 350*1024**2 + sizes.reduce((n,s)=>n+(s?.size||0),0))throw Error("space");
  const stats={};
  for(const [i,name] of files.entries()){
    if(!sizes[i]){if(!i)throw Error("mail");continue;}
    const out=join(dir,name),tmp=out+".tmp";
    const exists=await stat(out).catch(()=>null);
    if(!exists){
      const src=new DatabaseSync(join(root,name),{readOnly:true});
      try{await backup(src,tmp,{rate:128});}finally{src.close()}
      await chmod(tmp,0o600);
    }
    const copy=new DatabaseSync(exists?out:tmp,{readOnly:true});
    try{
      if(copy.prepare("PRAGMA quick_check").get().quick_check!=="ok")throw Error("integrity");
      if(i){
        stats.open=copy.prepare("SELECT count(*) n FROM incidents WHERE closed IS NULL").get().n;
        const meta=JSON.parse(copy.prepare("SELECT data FROM evidence WHERE k='meta'").get()?.data||"{}");
        stats.monitorSince=meta.since;stats.notify=meta.notify;
      }else{
        stats.mail=copy.prepare("SELECT count(*) n FROM messages").get().n;
        stats.cursors=copy.prepare("SELECT count(*) n FROM cursors").get().n;
      }
    }finally{copy.close()}
    if(!exists)await rename(tmp,out);
  }
  const out=join(dir,"directory.sqlite"),tmp=out+".tmp";
  const tables=["people","files","sources","choices"];
  if(!await stat(out).catch(()=>null)){
    const [rev,...data]=await db.batch([db.prepare("SELECT max(seq) AS seq FROM professor_events"),
      ...tables.map(k=>db.prepare("SELECT * FROM professor_"+k))]);
    const dest=new DatabaseSync(tmp);
    try{
      dest.exec("BEGIN; DROP TABLE IF EXISTS chunks; CREATE TABLE chunks(kind TEXT,part INT,hash TEXT,bytes BLOB, PRIMARY KEY(kind,part))");
      const put=dest.prepare("INSERT INTO chunks VALUES(?,?,?,?)");
      for(const [i,set] of [rev,...data].entries()){
        for(let j=0;j<set.results.length||j===0;j+=300){
          const buf=JSON.stringify(set.results.slice(j,j+300));
          put.run(i?tables[i-1]:"revision",j,createHash("sha256").update(buf).digest("hex"),gzipSync(buf,{level:2}));
        }
      }
      dest.exec("COMMIT");
    }finally{dest.close()}
    await chmod(tmp,0o600);
    await rename(tmp,out);
  }
  const copy=new DatabaseSync(out,{readOnly:true});
  try{
    for(const {kind,hash,bytes} of copy.prepare("SELECT * FROM chunks ORDER BY kind,part").iterate()){
      const buf=gunzipSync(bytes);
      if(createHash("sha256").update(buf).digest("hex")!==hash)throw Error("copy");
      const rows=JSON.parse(buf.toString());
      if(kind==="revision")stats.seq=rows[0].seq;
      else{
        for(const r of rows)if(!r.id||!JSON.parse(r.data))throw Error("row");
        stats[kind]=(stats[kind]||0)+rows.length;
      }
    }
    if(tables.some(k=>stats[k]==null))throw Error("missing");
  }finally{copy.close()}
  return stats;
}

export async function sampleNotes(store,account){
  const sample={read:0,notes:0,failed:0};
  if(!account)return sample;
  const targets=store.all("SELECT t.file,p.blank FROM professor_targets t JOIN professor_confirmations p USING(service,student,file) WHERE t.test=0 ORDER BY coalesce((SELECT json_extract(report,'$.entered') FROM mail_readiness WHERE service=t.service),0) DESC LIMIT 3");
  const headers=await driveSession(account,fetch,true);
  for(const t of targets)try{
    const {bytes}=await readBoundBook(t.file,headers,headers);
    const {rows}=await openTable(bytes,true,!!t.blank);
    for(const {n,cells} of rows.values())if(n>2&&String(cells.G?.value||"").trim())sample.notes++;
    sample.read++;
  }catch{sample.failed++}
  return sample;
}
