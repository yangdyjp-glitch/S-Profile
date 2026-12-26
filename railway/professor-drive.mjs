import { sign } from "node:crypto";
import { patchBook } from "./professor-sheet.mjs";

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
export async function writeContact(target, item, headers, active, http = fetch) {
  if (!/^[\w-]{20,120}$/.test(target.file)) throw new Error("Excel 文件标识无效");
  const path = "/drive/v2/files/" + target.file;
  const fileUrl = "https://www.googleapis.com" + path;
  const meta = async () =>
    (
      await request(
        http,
        fileUrl +
          "?supportsAllDrives=true&fields=id,title,etag,version,mimeType,editable,fileSize,labels(trashed)",
        { headers },
      )
    ).json();
  const info = await meta();
  if (
    info.id !== target.file ||
    info.title !== target.title ||
    info.mimeType !== mime ||
    !info.editable ||
    info.labels?.trashed ||
    !info.etag ||
    !info.version ||
    !(+info.fileSize < 16777216)
  )
    throw new Error("Excel 文件身份、版本或编辑权限异常");
  const read = async () =>
    Buffer.from(
      await (await request(http, fileUrl + "?alt=media&supportsAllDrives=true", { headers })).arrayBuffer(),
    );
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
