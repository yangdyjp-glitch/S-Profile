import { DatabaseSync, backup } from "node:sqlite";
import { statfs, stat, rename, unlink } from "node:fs/promises";
import { join } from "node:path";

// Explicit zero is the preflight release. Keep one private, closed, verified
// database on the existing volume. Do not delay the mail worker for the copy.
export async function checkpoint(directory) {
  const source = join(directory, "application-mail.sqlite");
  const dest = join(directory, "pre-sync-monitor-v1.sqlite");
  const tmp = dest + ".partial";
  let original;
  const verify = (file) => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      if (db.prepare("PRAGMA quick_check").get().quick_check !== "ok") throw new Error();
      db.prepare("SELECT id FROM boxes LIMIT 1").get();
      db.prepare("SELECT uid FROM cursors LIMIT 1").get();
    } finally {
      db.close();
    }
  };
  try {
    const prior = await stat(dest).catch(() => null);
    if (prior) {
      verify(dest);
      return { verified: true, at: Math.round(prior.mtimeMs) };
    }
    const [disk, size] = await Promise.all([statfs(directory), stat(source)]);
    if (disk.bsize * disk.bavail < size.size * 2 + 350 * 1024 ** 2) return { verified: false, reason: "capacity" };
    original = new DatabaseSync(source, { readOnly: true });
    await backup(original, tmp, { rate: 128 });
    verify(tmp);
    await rename(tmp, dest);
    return { verified: true, at: Date.now() };
  } catch {
    await unlink(tmp).catch(() => {});
    return { verified: false, reason: "unavailable" };
  } finally {
    original?.close();
  }
}
