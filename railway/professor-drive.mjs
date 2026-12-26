import { sign } from "node:crypto";
import { inspectBook, patchBook } from "./professor-sheet.mjs";
import { legacyMatch, validId } from "./professor-match.mjs";

const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const endpoint = "https://oauth2.googleapis.com/token";
const encode = (object) => Buffer.from(JSON.stringify(object)).toString("base64url");
async function request(http, url, options) {
  const response = await http(url, { ...options, redirect: "error", signal: AbortSignal.timeout(30000) });
  if (response.status === 412) throw new Error("Excel 正在编辑，下轮重试");
  if (!response.ok) throw new Error("Google Drive 请求未成功 " + response.status);
  return response;
}

export async function driveSession(credentials, http = fetch) {
  const { client_email, private_key } = JSON.parse(credentials);
  if (!client_email?.endsWith(".iam.gserviceaccount.com") || !private_key)
    throw new Error("Google 服务账号配置无效");
  const iat = Math.floor(Date.now() / 1000);
  const data =
    encode({ alg: "RS256", typ: "JWT" }) +
    "." +
    encode({
      iss: client_email,
      scope: "https://www.googleapis.com/auth/drive",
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
function workbook(target, headers, http) {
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
    if (
      info.id !== target.file ||
      (!target.confirmed && !legacyMatch(info.title, target.title)) ||
      info.mimeType !== mime ||
      !(info.capabilities?.canEdit ?? info.editable) ||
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
      await (await request(http, fileUrl + "?alt=media&supportsAllDrives=true", { headers })).arrayBuffer(),
    );
  return { path, meta: guarded, read };
}

export async function checkWorkbook(file, headers, http = fetch) {
  const { meta, read } = workbook({ file, confirmed: true }, headers, http);
  const before = await meta();
  const { blankTitle } = await inspectBook(await read());
  const after = await meta();
  if (after.version !== before.version || after.etag !== before.etag)
    throw new Error("Excel 检查期间已变更，请重试");
  return { title: after.title, version: after.version, blankTitle };
}

export async function writeContact(target, item, headers, active, http = fetch) {
  const { path, meta, read } = workbook(target, headers, http);
  const info = await meta();
  item = { ...item, allowBlankTitle: !!target.confirmed && !!target.allowBlankTitle };
  const change = await patchBook(await read(), item);
  const after = await meta();
  if (after.etag !== info.etag || after.version !== info.version || !(await active()))
    throw new Error("Excel 或邮件已变更，下轮重试");
  if (change.output) {
    await request(
      http,
      "https://www.googleapis.com/upload" +
        path +
        "?uploadType=media&supportsAllDrives=true&newRevision=true&fields=id",
      {
        method: "PUT",
        headers: { ...headers, "Content-Type": mime, "If-Match": info.etag },
        body: change.output,
      },
    );
    const check = await patchBook(await read(), { ...item, previousReply: change.hash });
    if (check.output || check.hash !== change.hash || check.row !== change.row)
      throw new Error("Excel 回读不一致，请核对");
  }
  return { row: change.row, hash: change.hash };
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
      fields: "nextPageToken,incompleteSearch,files(id,name,parents,mimeType,capabilities(canEdit))",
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
      const path = [];
      let parent = all.get(f.parents?.[0]);
      while (parent?.mimeType === folder && path.length < 6) {
        path.push(parent.name);
        parent = all.get(parent.parents?.[0]);
      }
      return { id: f.id, name: f.name, path, editable: f.capabilities?.canEdit === true };
    });
}
