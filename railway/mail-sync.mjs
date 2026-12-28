import { mailAuthFailed, mailProvider } from "../lib/profile/mail-provider.mjs";
import { ImapFlow } from "imapflow";
import { statfsSync } from "node:fs";

const maxSize = 24 * 1024 * 1024;
const seen = (item) => item?.flags instanceof Set && [...item.flags].some(flag => flag.toLowerCase() === "\\seen");
const gap = (message) => Object.assign(new Error("mail gap"), { gap: message });
export function mailClient(address, pass) {
  const provider = mailProvider(address);
  if (!provider) throw gap("暂不支持该邮箱类型");
  const imap = new ImapFlow({
    host: provider.host,
    port: 993,
    secure: true,
    tls: { minVersion: "TLSv1.2" },
    auth: { user: address, pass },
    clientInfo: { name: "TYAI S-Profile", version: "1.0", vendor: "TYAI" },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 45000,
    maxLiteralSize: maxSize,
    maxResponseSize: maxSize + 1024 * 1024,
  });
  imap.on("error", () => imap.close());
  return imap;
}

export function synchronizer(store, directory, services, client = mailClient, monitor) {
  const { one, run, all } = store;
  const current = new Map();
  let stopped = false,
    scanning = false;
  // At most two health signals per worker lifetime. No account, UID or message data.
  let flagsReported = false, seenReported = false;
  function reportFlags(available, applied) {
    if (available && !flagsReported) {
      flagsReported = true;
      console.info("imap-seen: read-only flags received");
    }
    if (applied && !seenReported) {
      seenReported = true;
      console.info("imap-seen: remote read recorded");
    }
  }
  // Fetch only flags for existing notices, in this mailbox's current UIDVALIDITY.
  // A missing UID, an expunge or an empty response never proves a read.
  async function refreshSeen(imap, box, folder, epoch, through, active) {
    let after = 0;
    while (after < through && active()) {
      const pending = all(
        `SELECT s.uid,s.msg FROM sources s JOIN messages m ON m.id=s.msg AND m.box=s.box
         WHERE s.box=? AND s.folder=? AND s.epoch=? AND s.uid>? AND s.uid<=?
           AND m.dir='in' AND m.notice=1 AND NOT EXISTS (SELECT 1 FROM imap_seen WHERE msg=m.id)
         ORDER BY s.uid LIMIT 200`,
        box.id, folder, epoch, after, through,
      );
      if (!pending.length) return;
      const byUid = new Map(pending.map(row => [row.uid, row.msg]));
      const flags = await imap.fetchAll([...byUid.keys()].join(","), { uid: true, flags: true }, { uid: true });
      if (!active()) return;
      const matched = flags.filter(item => byUid.has(item.uid) && item.flags instanceof Set);
      const reads = matched.filter(seen);
      if (reads.length) store.tx(() => {
        for (const item of reads) store.markSeen(byUid.get(item.uid));
      });
      reportFlags(matched.length > 0, reads.length > 0);
      after = pending.at(-1).uid;
    }
  }
  async function pull(imap, box, dir, folder, ids, active) {
    const key = dir + ":" + box.id;
    const state = await imap.mailboxOpen(folder, { readOnly: true });
    const epoch = String(state.uidValidity);
    if (!state.uidValidity) throw gap("服务器未提供文件夹标识");
    const cursor = one("SELECT * FROM cursors WHERE box=? AND folder=? AND epoch=?", box.id, folder, epoch);
    const start = (cursor?.uid || 0) + 1;
    const checkEarlier = async () => {
      if (dir !== "in" || !cursor || !state.exists) return;
      try {
        await refreshSeen(imap, box, folder, epoch, cursor.uid, active);
      } catch {
        throw gap("邮箱已读状态检查失败，将自动重试");
      }
    };
    if (!state.exists || (state.uidNext && state.uidNext <= start)) {
      monitor?.record(key,{remaining:0,uid:cursor?.uid||0});
      await checkEarlier();
      return false;
    }
    const query = cursor ? { uid: start + ":*" } : { since: new Date(box.since + "T00:00:00Z") };
    const found = await imap.search(query, { uid: true });
    if (!Array.isArray(found)) throw gap("邮件检索未完成");
    const uids = found.filter((n) => n >= start).sort((a, b) => a - b);
    for (const uid of uids.slice(0, 40)) {
      if (!active()) return false;
      const stat = statfsSync(directory);
      if (stat.bavail * stat.bsize < 200 * 1024 * 1024) throw gap("存储空间不足，已暂停拉取");
      const info = await imap.fetchOne(String(uid), { size: true, internalDate: true, flags: dir === "in" }, { uid: true });
      if (!info) throw gap("邮件已移动，等待重新检索");
      const received = new Date(info.internalDate).getTime();
      if (!Number.isFinite(received)) throw gap("邮件时间异常");
      const partial = info.size > maxSize;
      const item = await imap.fetchOne(String(uid), partial ? { headers: true } : { source: true }, { uid: true });
      const bytes = partial ? item?.headers : item?.source;
      if (!bytes) throw gap("未能读取原信");
      if (!active()) return false;
      const wasRead = dir === "in" && seen(info);
      await store.ingest(box, dir, folder, epoch, uid, bytes, received, ids, partial, wasRead);
      if (dir === "in") reportFlags(info.flags instanceof Set, wasRead && received >= box.created);
      monitor?.record(key,{progress:Date.now(),uid,remaining:uids.length-uids.indexOf(uid)-1});
    }
    if(!uids.length)monitor?.record(key,{remaining:0});
    await checkEarlier();
    return uids.length > 40;
  }
  async function sync(id) {
    if (stopped || current.has(id)) return;
    const box = one("SELECT * FROM boxes WHERE id=? AND enabled=1", id);
    if (!box) return;
    const task = {};
    current.set(id, task);
    monitor?.record("mail:"+id,{start:Date.now()});
    const active = () => !stopped && !task.cancel;
    let imap;
    try {
      const ids = await services(box.student);
      if (!ids.length) throw gap("暂无有效申请服务，已停止拉取");
      if (!active()) return;
      imap = client(box.address, store.read("token:" + box.address, box.token).toString());
      task.client = imap;
      await imap.connect();
      const list = await imap.list();
      const sent =
        list.find((f) => f.specialUse === "\\Sent") ||
        list.find((f) =>
          /^(已发送(?:邮件)?|已发邮件|寄件备份|sent(?: items| messages)?)$/i.test(f.name || f.path),
        );
      run("UPDATE boxes SET sentFolder=? WHERE id=?", sent?.path || null, id);
      const issues = [];
      let more = false;
      const lastOut = () => one("SELECT MAX(id) id FROM messages WHERE box=? AND dir='out'", box.id).id;
      const before = lastOut();
      for (const [dir, folder] of [
        ["in", "INBOX"],
        ["out", sent?.path],
      ]) {
        if (!active()) return;
        const key=dir+":"+id;
        monitor?.record(key,{start:Date.now()});
        if (!folder) {
          monitor?.record(key,{end:Date.now(),ok:false,remaining:null});
          issues.push("找不到已发送文件夹，发件统计不完整");
          continue;
        }
        try {
          const pending=await pull(imap, box, dir, folder, ids, active);
          if(pending)more=true;
          if(active())monitor?.record(key,{end:Date.now(),ok:true,...(!pending&&{success:Date.now()})});
        } catch (e) {
          if(active())monitor?.record(key,{end:Date.now(),ok:false,remaining:null});
          issues.push((dir === "in" ? "收件" : "发件") + "：" + (e.gap || "拉取中断，将自动重试"));
        }
      }
      if (!active()) return;
      await store.retry(box, ids, before !== lastOut());
      if (issues.length) throw gap(issues.join(" · "));
      if (more) {
        run("UPDATE boxes SET issue='正在补拉历史邮件' WHERE id=?", id);
        setTimeout(() => sync(id), 5000).unref();
      } else {
        const partial = one("SELECT count(*) n FROM messages WHERE box=? AND partial=1", id).n;
        run(
          "UPDATE boxes SET issue=?,failedAt=NULL,last=? WHERE id=?",
          partial ? partial + " 封超大邮件仅保存信头，其余已同步" : null,
          Date.now(),
          id,
        );
      }
    } catch (e) {
      if (active()) {
        const issue = e.gap || (e.authenticationFailed
          ? `${mailProvider(box.address)?.name || "邮箱"} 授权失败，请检查 IMAP 和授权码`
          : "连接或解析失败，将自动重试");
        run("UPDATE boxes SET issue=?,failedAt=coalesce(failedAt,?) WHERE id=?", issue, Date.now(), id);
      }
    } finally {
      current.delete(id);
      if(active())monitor?.record("mail:"+id,{end:Date.now()});
      try {
        imap?.close();
      } catch {
        /* closed */
      }
    }
    return true;
  }
  function cancel(id) {
    const task = current.get(id);
    if (task) {
      task.cancel = true;
      task.client?.close();
    }
  }
  async function scan() {
    if (scanning || stopped) return;
    scanning = true;
    monitor?.pulse("mail","start");
    try {
      const queue = all("SELECT id,issue FROM boxes WHERE enabled=1 ORDER BY last ASC")
        .filter(b=>!monitor?.enabled || !mailAuthFailed(b.issue));
      async function work() {
        while (queue.length && !stopped) {
          await sync(queue.shift().id);
          monitor?.pulse("mail","progress");
        }
      }
      await Promise.all([work(), work(), work()]);
      monitor?.pulse("mail","success");
    } catch {
      monitor?.pulse("mail","failed");
      console.warn("Mail synchronization temporarily unavailable");
    } finally {
      scanning = false;
    }
  }
  const timer = setInterval(scan, 120000);
  timer.unref();
  void scan();
  return {
    sync,
    cancel,
    busy: (id) => current.has(id),
    close() {
      stopped = true;
      clearInterval(timer);
      for (const id of current.keys()) cancel(id);
    },
  };
}
