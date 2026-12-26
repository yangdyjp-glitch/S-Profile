import { validId } from "./professor-match.mjs";

export const waiting = "【TYAI】新生建档准备";
export const cohort = "待分配批次";
export const placeholder = "待初始化（请勿编辑）";
export const xlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
export const folder = "application/vnd.google-apps.folder";
export const marker = (parent, child) => "TYAI-ARCHIVE-1/" + parent + "/" + child;
export const ensure = (condition, message) => {
  if (!condition) throw new Error("建档 " + message);
};

// A private script running under the folder owner's account supplies one unused
// tree. It never receives application data or credentials from the server.
export function ownerScript(root) {
  ensure(validId(root), "目录配置无效");
  return `function install() {
  prepareArchive();
  if (!ScriptApp.getProjectTriggers().some(t => t.getHandlerFunction() === "prepareArchive")) {
    ScriptApp.newTrigger("prepareArchive").timeBased().everyMinutes(5).create();
  }
}

function prepareArchive() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;
  try {
    const root = DriveApp.getFolderById("${root}");
    if (root.isTrashed() || root.getName() !== "学生档案") throw Error("请核对学生档案目录");
    if (root.getFoldersByName("${waiting}").hasNext()) return;
    const parent = root.createFolder("${waiting}");
    const batch = parent.createFolder("${cohort}");
    const content = "TYAI-ARCHIVE-1/" + parent.getId() + "/" + batch.getId();
    batch.createFile(Utilities.newBlob(content, "${xlsx}", "${placeholder}"));
  } finally {
    lock.releaseLock();
  }
}`;
}

const base = "https://www.googleapis.com";
const fields =
  "id,title,mimeType,etag,version,labels(trashed),parents(id),owners(permissionId),capabilities(canEdit),fileSize,shared,permissions(id,role,type,deleted)";
export function archiveDrive(headers, http = fetch) {
  async function call(path, options = {}) {
    const response = await http(base + path, {
      ...options,
      headers: { ...headers, ...options.headers },
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    ensure(
      response.ok,
      response.status === 412 ? "建档期间文件发生变化，等待复核" : "Drive 请求失败 " + response.status,
    );
    return response;
  }
  function path(id) {
    ensure(validId(id), "文件标识无效");
    return "/drive/v2/files/" + id;
  }
  async function meta(id) {
    const data = await (await call(path(id) + "?fields=" + fields)).json();
    ensure(
      data.id === id && !data.labels?.trashed && data.etag && data.capabilities?.canEdit,
      "请核对目录、原件和编辑权限",
    );
    return data;
  }
  async function children(id) {
    ensure(validId(id), "目录标识无效");
    const result = [],
      seen = new Set();
    let token;
    do {
      const query = new URLSearchParams({
        q: "'" + id + "' in parents and trashed=false",
        fields: "nextPageToken,incompleteSearch,files(id,name,mimeType,parents)",
        pageSize: "1000",
      });
      if (token) query.set("pageToken", token);
      const page = await (await call("/drive/v3/files?" + query)).json();
      ensure(
        !page.incompleteSearch &&
          Array.isArray(page.files) &&
          page.files.every((f) => validId(f.id) && f.parents?.length === 1 && f.parents[0] === id),
        "目录读取不完整",
      );
      result.push(...page.files);
      token = page.nextPageToken;
      ensure(!token || (!seen.has(token) && seen.size < 100), "目录分页异常");
      seen.add(token);
    } while (token);
    return result;
  }
  async function read(info) {
    ensure(+info.fileSize > 0 && +info.fileSize < 16 * 1024 * 1024, "工作簿大小异常");
    // Compare two metadata representations. A media download can have a
    // different ETag. Mutations still require the verified metadata ETag.
    const data = await call(path(info.id) + "?alt=media");
    const bytes = Buffer.from(await data.arrayBuffer());
    const after = await meta(info.id);
    ensure(
      info.version &&
        after.version === info.version &&
        after.etag === info.etag &&
        bytes.length === +info.fileSize &&
        bytes.length === +after.fileSize,
      "工作簿读取期间发生变化，请重试",
    );
    return bytes;
  }
  async function rename(info, title) {
    if (info.title === title) return;
    await call(path(info.id) + "?fields=id", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "If-Match": info.etag },
      body: JSON.stringify({ title }),
    });
  }
  async function write(info, bytes) {
    await call("/upload" + path(info.id) + "?uploadType=media&newRevision=true&fields=id", {
      method: "PUT",
      headers: { "Content-Type": xlsx, "If-Match": info.etag },
      body: bytes,
    });
  }
  return { meta, children, read, rename, write };
}

// Check owner and inherited readership before placing any personal information.
export async function inspectTree(api, root, ids, labels = {}) {
  const { parent, child, file } = ids;
  const [top, first, second, book, a, b] = await Promise.all([
    api.meta(root),
    api.meta(parent),
    api.meta(child),
    api.meta(file),
    api.children(parent),
    api.children(child),
  ]);
  const owner = top.owners?.[0]?.permissionId;
  const readers = new Set((top.permissions || []).filter((p) => !p.deleted).map((p) => p.id));
  ensure(
    top.mimeType === folder && top.title === "学生档案" && owner && readers.size,
    "请核对档案目录和所有者",
  );
  ensure(a.length === 1 && a[0].id === child && b.length === 1 && b[0].id === file, "准备目录中有其他文件");
  for (const [item, type, up, before, after] of [
    [first, folder, root, waiting, labels.parent],
    [second, folder, parent, cohort, labels.child],
    [book, xlsx, child, placeholder, labels.file],
  ]) {
    ensure(
      item.owners?.[0]?.permissionId === owner &&
        item.parents?.length === 1 &&
        item.parents[0].id === up &&
        item.mimeType === type &&
        (item.title === before || (after && item.title === after)),
      "准备目录归属、层级或文件名异常",
    );
    ensure(
      item.permissions?.length &&
        item.permissions.every((p) => p.deleted || (readers.has(p.id) && ["user", "group"].includes(p.type))),
      "共享范围异常，请核对原件权限",
    );
  }
  return { first, second, book };
}

export async function findSlot(api, root, entries) {
  const matches = entries.filter((f) => f.name === waiting && f.mimeType === folder);
  ensure(matches.length === 1, matches.length ? "准备目录重复" : "等待所有者账号准备空白档案");
  const parent = matches[0].id;
  const children = await api.children(parent);
  ensure(
    children.length === 1 && children[0].name === cohort && children[0].mimeType === folder,
    "请核对待分配批次目录",
  );
  const child = children[0].id;
  const books = await api.children(child);
  ensure(
    books.length === 1 && books[0].name === placeholder && books[0].mimeType === xlsx,
    "请核对待初始化文件",
  );
  const ids = { parent, child, file: books[0].id };
  const { book } = await inspectTree(api, root, ids);
  return { ids, book, bytes: await api.read(book) };
}
