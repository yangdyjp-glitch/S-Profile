import { sign } from "node:crypto";
import { inspectBook, patchBook } from "./professor-sheet.mjs";
import { legacyMatch, studentFolderMatches, validId } from "./professor-match.mjs";

const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const endpoint = "https://oauth2.googleapis.com/token";
const encode = (object) => Buffer.from(JSON.stringify(object)).toString("base64url");
async function request(http, url, options) {
  const response = await http(url, { ...options, redirect: "error", signal: AbortSignal.timeout(30000) });
  if (response.status === 412) throw new Error("Excel 正在编辑，下轮重试");
  if (!response.ok) throw new Error("Google Drive 请求未成功 " + response.status);
  return response;
}

export async function driveSession(credentials, http = fetch, readOnly = false) {
  const { client_email, private_key } = JSON.parse(credentials);
  if (!client_email?.endsWith(".iam.gserviceaccount.com") || !private_key)
    throw new Error("Google 服务账号配置无效");
  const iat = Math.floor(Date.now() / 1000);
  const data =
    encode({ alg: "RS256", typ: "JWT" }) +
    "." +
    encode({
      iss: client_email,
      scope: "https://www.googleapis.com/auth/drive" + (readOnly ? ".readonly" : ""),
      aud: endpoint,
      iat,
      exp: iat + 900,
    });
  const assertion = data + "." + sign("RSA-SHA256", Buffer.from(data), private_key).toString("base64url");
  const res = await request(http, endpoint, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  const token = (await res.json()).access_token;
  if (!token) throw new Error("Google 服务账号验证失败");
  return { Authorization: "Bearer " + token };
}

// The original is an Office workbook on Drive. Keep the file ID and all other XML parts intact.
function workbook(target, headers, http, readHeaders = headers, requireEdit = true) {
  if (!validId(target.file)) throw new Error("Excel 文件标识无效");
  const path = "/drive/v2/files/" + target.file;
  const fileUrl = "https://www.googleapis.com" + path;
  const meta = async () =>
    (
      await request(
        http,
        fileUrl +
          "?supportsAllDrives=true&fields=id,title,etag,version,mimeType,capabilities(canEdit),fileSize,labels(trashed)",
        { headers },
      )
    ).json();
  const guarded = async () => {
    const info = await meta();
    if (requireEdit && !(info.capabilities?.canEdit ?? info.editable)) throw new Error("Excel 缺少编辑权限");
    if (
      info.id !== target.file ||
      (!target.confirmed && !legacyMatch(info.title, target.title)) ||
      info.mimeType !== mime ||
      info.labels?.trashed ||
      !info.etag ||
      !info.version ||
      !(+info.fileSize < 16777216)
    )
      throw new Error("Excel 文件身份、版本或编辑权限异常");
    return info;
  };
  const read = async () =>
    Buffer.from(
      await (await request(http, fileUrl + "?alt=media&supportsAllDrives=true", { headers: readHeaders })).arrayBuffer(),
    );
  return { path, meta: guarded, read };
}

// Query canEdit with the existing sync scope. Use the read-only token for file contents.
export async function checkWorkbook(file, headers, http = fetch, readHeaders = headers) {
  const { meta, read } = workbook({ file, confirmed: true }, headers, http, readHeaders, false);
  const before = await meta();
  const { blankTitle } = await inspectBook(await read());
  const after = await meta();
  if (after.version !== before.version || after.etag !== before.etag)
    throw new Error("Excel 检查期间已变更，请重试");
  return { title: after.title, version: after.version, blankTitle, editable: (after.capabilities?.canEdit ?? after.editable) === true };
}

// An audit is scoped to a saved ID. Metadata uses the normal capability query,
// workbook bytes use the read-only credential. No output or upload is produced.
export async function readBoundBook(file, headers, readHeaders, http = fetch) {
  if (!readHeaders) throw new Error("Excel 缺少只读授权");
  const { meta, read } = workbook({ file, confirmed: true }, headers, http, readHeaders, false);
  const before = await meta();
  const bytes = await read();
  const after = await meta();
  if (before.etag !== after.etag || before.version !== after.version || bytes.length !== +after.fileSize)
    throw new Error("Excel 检查期间已变更，请重试");
  return { bytes, editable: (after.capabilities?.canEdit ?? after.editable) === true };
}

export async function writeContact(target, item, headers, active, http = fetch) {
  if(process.env.MAIL_EXCEL_WRITE!=="1" || !target?.explicitOfflineMigration || process.env.RAILWAY_ENVIRONMENT_ID)
    throw new Error("邮件写表已停用");
  const { path, meta, read } = workbook(target, headers, http);
  const info = await meta();
  item = { ...item, allowBlankTitle: !!target.confirmed && !!target.allowBlankTitle };
  const change = await patchBook(await read(), item);
  const after = await meta();
  if (after.etag !== info.etag || after.version !== info.version || !(await active()))
    throw new Error("Excel 或邮件已变更，下轮重试");
  let version=info.version;
  if (change.output) {
    const upload=await request(
      http,
      "https://www.googleapis.com/upload" +
        path +
        "?uploadType=media&supportsAllDrives=true&newRevision=true&fields=id"+(item.trackVersion?",version":""),
      {
        method: "PUT",
        headers: { ...headers, "Content-Type": mime, "If-Match": info.etag },
        body: change.output,
      },
    );
    // Capture a revision only for verified bytes. Extra observation failures
    // must never replay a successful upload or invalidate the business write.
    if(item.trackVersion){
      try{version=(await upload.json()).version||(await meta()).version}catch{version=null}
    }
    const check = await patchBook(await read(), { ...item, previousReply: change.hash });
    if (check.output || check.hash !== change.hash || check.row !== change.row ||
      check.emailColumn !== change.emailColumn || check.emailIssue !== change.emailIssue)
      throw new Error("Excel 回读不一致，请核对");
    if(item.trackVersion&&version){try{if((await meta()).version!==version)version=null}catch{version=null}}
  }
  return { row: change.row, hash: change.hash, ...(item.trackVersion&&{version,changed:!!change.output}), ...(change.emailIssue && { emailIssue: change.emailIssue }) };
}

const filesUrl = "https://www.googleapis.com/drive/v3/files";
const folderType = "application/vnd.google-apps.folder";
// A workbook may be in a term subfolder or directly in the student folder.
// Only return the matching student directory directly under an approved root.
export async function studentFolder(file, name, roots, headers, http = fetch) {
  async function item(id, type) {
    if (!validId(id) || roots.includes(id)) return;
    const url = filesUrl + "/" + id + "?supportsAllDrives=true&fields=id,name,mimeType,trashed,parents";
    const data = await (await request(http, url, { headers })).json();
    if (data.id === id && data.mimeType === type && !data.trashed && data.parents?.length === 1) return data;
  }
  const book = await item(file, mime);
  const parent = await item(book?.parents[0], folderType);
  if (!parent) return;
  const student = roots.includes(parent.parents[0]) ? parent : await item(parent.parents[0], folderType);
  if (student && roots.includes(student.parents[0]) && studentFolderMatches(name, student.name))
    return student.id;
}

const fileFields = "id,name,version,modifiedTime,mimeType,parents,size,trashed,capabilities(canEdit,canDownload)";
export const validDriveId = id => typeof id === "string" && /^[\w-]{10,120}$/.test(id);

// Retry transient reads only. An upload is never replayed by this helper.
async function readOnly(http,url,headers) {
  for(let attempt=0;;attempt++) {
    try { return await request(http,url,{headers}); }
    catch(e) {
      if (attempt>=3 || !(/ (429|5\d\d)$/.test(e.message) || e.name==="TimeoutError" || e.name==="TypeError")) throw e;
      await new Promise(resolve=>setTimeout(resolve,1000 * (2**attempt)));
    }
  }
}

export function listProgressBooks(roots, headers, http = fetch) {
  return listBooks(roots, headers, http, name => /(?:工作[进進][程度]表|[进進][学學]部工作表)/.test(name));
}

export const isCatalog = name => /申[请請]校信息[库庫]/.test(name.normalize("NFKC").replace(/\s/g,"")) &&
  !/工作[进進][程度]表|[进進][学學]部工作表|模板|样例|示例|测试|\bTEST\b|^~\$/i.test(name.replace(/\s/g,""));

export function listCatalogBooks(roots, headers, http = fetch, progressIds = new Set()) {
  return listBooks(roots, headers, http, (name,id) => isCatalog(name) ||
    (progressIds.has(id) && /工作[进進][程度]表|[进進][学學]部工作表/.test(name)));
}

async function listBooks(roots, headers, http, accept) {
  const files = new Map(), seen = new Set(), queue = [...roots];
  const paths = new Map(roots.map(id => [id, []]));
  if (!queue.length || !queue.every(validDriveId)) throw new Error("Google Drive 根目录无效");
  for (const id of roots) {
      const root = await (await readOnly(http, filesUrl + "/" + id + "?supportsAllDrives=true&fields=id,mimeType,trashed", headers)).json();
      if (root.id !== id || root.trashed || root.mimeType !== folderType) throw new Error("Google Drive 根目录不可用");
  }
  async function visit(ids) {
    const params = new URLSearchParams({
      q: "(" + ids.map(id=> "'" + id + "' in parents").join(" or ") + ") and trashed=false",
      fields: "nextPageToken,incompleteSearch,files(" + fileFields + ")",
      pageSize: "1000", supportsAllDrives: "true", includeItemsFromAllDrives: "true",
    });
    const tokens = new Set();
    for (;;) {
      const page = await (await readOnly(http, filesUrl + "?" + params, headers)).json();
      if (page.incompleteSearch || !Array.isArray(page.files)) throw new Error("Google Drive 目录读取不完整");
      for (const f of page.files) {
        const id=ids.find(parent=>f.parents?.includes(parent));
        if (!validDriveId(f.id) || f.trashed || !id) continue;
        if (f.mimeType === folderType) {
          if (!paths.has(f.id)) paths.set(f.id, [f.name, ...paths.get(id)].slice(0,6));
          queue.push(f.id);
        } else if (accept(f.name.normalize("NFKC").replace(/\s/g,""),f.id) && !/^~\$/.test(f.name) && !/(?:测试|\bTEST\b)/i.test(f.name))
          files.set(f.id, {...f, parent:id, path: paths.get(id)});
      }
      if (!page.nextPageToken) break;
      if (tokens.has(page.nextPageToken)) throw new Error("Google Drive 目录分页异常");
      tokens.add(page.nextPageToken);
      params.set("pageToken",page.nextPageToken);
    }
  }
  for(let offset=0; offset<queue.length;) {
    const group = queue.slice(offset,offset+60);
    offset += group.length;
    const pending = [...new Set(group.filter(id=>!seen.has(id)))];
    pending.forEach(id=>seen.add(id));
    const chunks=[];
    for(let i=0;i<pending.length;i+=15) chunks.push(pending.slice(i,i+15));
    await Promise.all(chunks.map(visit));
  }
  return [...files.values()];
}

export async function readProgressBook(file, headers, http = fetch) {
  if (!validDriveId(file.id) || file.mimeType !== mime || !file.version || file.capabilities?.canDownload === false ||
      !(+file.size > 0 && +file.size < 16777216)) throw new Error("Excel 格式、文件大小或读取权限异常");
  const url = filesUrl + "/" + file.id + "?supportsAllDrives=true";
  const response = await readOnly(http,url + "&alt=media",headers);
  const buffer = Buffer.from(await response.arrayBuffer());
  const after = await (await readOnly(http,url + "&fields=" + fileFields,headers)).json();
  if (after.version !== file.version || after.trashed || after.id !== file.id || !after.parents?.includes(file.parent) ||
      after.name !== file.name || buffer.length !== +file.size) throw new Error("Excel 位置或版本已变化，请重试");
  return buffer;
}

export async function readCatalogBook(file, headers, http = fetch) {
  if (file.mimeType !== "application/vnd.google-apps.spreadsheet") return readProgressBook(file, headers, http);
  if (!validDriveId(file.id) || !file.version || file.capabilities?.canDownload === false)
    throw new Error("Excel 文件不可读取");
  const url = filesUrl + "/" + file.id;
  const res = await readOnly(http, url + "/export?mimeType=" + encodeURIComponent(mime), headers);
  const bytes = Buffer.from(await res.arrayBuffer());
  const after = await (await readOnly(http,url + "?supportsAllDrives=true&fields=" + fileFields,headers)).json();
  if (after.version !== file.version || after.trashed || after.id !== file.id || !after.parents?.includes(file.parent) ||
      after.name !== file.name || !bytes.length || bytes.length >= 16777216) throw new Error("Excel 位置或版本已变化，请重试");
  return bytes;
}

// Only list metadata already visible to the dedicated service account.
// Direct file shares may hide parents. Do not guess a folder from a filename.
export async function listWorkbooks(headers, http = fetch) {
  const folder = "application/vnd.google-apps.folder";
  const all = new Map(),
    tokens = new Set();
  let token;
  do {
    const query = new URLSearchParams({
      q: "trashed=false and (mimeType='" + mime + "' or mimeType='" + folder + "')",
      fields: "nextPageToken,incompleteSearch,files(id,name,version,parents,mimeType,capabilities(canEdit))",
      spaces: "drive",
      pageSize: "1000",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });
    if (token) query.set("pageToken", token);
    const res = await (
      await request(http, "https://www.googleapis.com/drive/v3/files?" + query, { headers })
    ).json();
    if (res.incompleteSearch || !Array.isArray(res.files)) throw new Error("Google Drive 搜索不完整，请重试");
    for (const f of res.files) if (validId(f.id) && typeof f.name === "string") all.set(f.id, f);
    token = res.nextPageToken;
    if (token && (tokens.has(token) || tokens.size >= 99))
      throw new Error("Google Drive 目录分页异常，请分批检查");
    tokens.add(token);
  } while (token);
  return [...all.values()]
    .filter((f) => f.mimeType === mime)
    .map((f) => {
      const path = [], ancestors = [];
      let parent = all.get(f.parents?.[0]);
      while (parent?.mimeType === folder && path.length < 6) {
        path.push(parent.name);
        ancestors.push(parent.id);
        parent = all.get(parent.parents?.[0]);
      }
      return { id: f.id, name: f.name, path, ancestors, version: f.version, editable: f.capabilities?.canEdit === true };
    });
}
