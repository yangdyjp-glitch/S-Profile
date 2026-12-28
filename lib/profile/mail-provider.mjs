// Shared by the binding form and the server. Never accept a caller-supplied host.
/** @param {string} address */
export function mailProvider(address) {
  const match = /^[a-z0-9_.-]{1,64}@(163|126)\.com$/i.exec(address.trim());
  if (!match) return null;
  return match[1] === "126"
    ? { name: "126", host: "imap.126.com" }
    : { name: "163", host: "imap.163.com" };
}

/** @param {string | null | undefined} issue */
export function mailAuthFailed(issue) {
  return /^(?:163|126|邮箱) 授权失败/.test(issue || "");
}
