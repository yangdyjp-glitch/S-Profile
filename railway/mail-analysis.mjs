import { simpleParser } from "mailparser";
import { createHash } from "node:crypto";

// Only standalone notices with explicit subjects. A no-reply address alone is not enough.
export function ordinaryNotice(from, subject) {
  if (!from || !subject) return "";
  const title = subject.normalize("NFKC").trim();
  const plain = title.replace(/^(?:【(?:网易|(?:网易)?(?:163|126))(?:免费)?(?:邮箱|帐号|账号|安全中心)?】|(?:网易|(?:网易)?(?:163|126))(?:免费)?邮箱)\s*[:·-]?\s*/, "");
  if (/^(?:新设备|异地|异常|陌生设备)登录(?:提醒|通知|警报)[!。]?$/.test(plain))
    return "系统通知 · 登录提醒";
  if (/^(?:(?:账号|帐号|邮箱|登录|安全|身份|注册)验证码|验证码)(?:\s*(?:为|是|:)?\s*\d{4,8})?[!。]?$/.test(plain))
    return "系统通知 · 验证码";
  if (/^(?:【广告】|\[广告\]|\[AD\]|【広告】|【未承諾広告※】)/i.test(title))
    return "广告标识";
  if (/@(?:[\w-]+\.)*(?:163\.com|126\.com|netease\.com|yeah\.net)$/i.test(from) &&
      /^(?:帐号|账号|邮箱)?(?:安全提醒|安全通知|登录提醒|登录通知|密码修改提醒|授权码开启提醒|客户端授权码提醒)[!。]?$/.test(plain))
    return "系统通知 · 邮箱安全";
  return "";
}

const emails = (field) => [
  ...new Set(
    [field]
      .flat()
      .flatMap((f) => f?.value || [])
      .flatMap((v) => v.group || v)
      .map((v) => v.address?.trim().toLowerCase())
      .filter(Boolean),
  ),
];
const institution = /(?:^|[\s、,，:：])((?:[\p{L}・]{1,32}大学)(?!院))/u;
const graduate = /(?:大学院|^|[\s、,，:：])([\p{L}・]{1,40}研究科)/u;
const honorific =
  /^(?:尊敬的|拝啓\s*)?([\p{Script=Han}々ぁ-んァ-ヶー]{1,8}(?:[ 　]+[\p{Script=Han}々ぁ-んァ-ヶー]{1,8})?)\s*(?:准教授|教授|先生|老师|老師)(?:様|殿)?[\s、，,:：。！!]*$/u;
export const office = (s) =>
  /事務|教務|入試|秘書|事务|秘书|招生|admission|secretar|^(?:info|admin|office|contact|kyomu|nyushi|support|noreply|no-reply|lab)[-_.@]/i.test(
    s,
  );

// The directory's separator is evidence of the surname boundary. Do not
// infer a surname from an arbitrary prefix, transliteration or unspaced name.
export function surnameOnly(short, full) {
  const parts = String(full || "").normalize("NFKC").trim().split(/\s+/u);
  return parts.length === 2 && parts[0] === String(short || "").normalize("NFKC").trim() &&
    parts.every(part => /^[\p{Script=Han}々ぁ-んァ-ヶー]{1,8}$/u.test(part)) &&
    !/事務|教務|研究室|担当|各位|教授|先生|秘書|教室/.test(full);
}

export function extract(text, to) {
  const lines = text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 8);
  const head = lines
    .join("\n")
    .slice(0, 650)
    .split(/(?:お世話に|突然の|初めまして|はじめまして|私は|您好|^\s*>)/m)[0];
  const school = head.match(institution)?.[1] || "";
  const faculty = head.replace(school || "\0", " ").match(graduate)?.[1] || "";
  const salutation = head
    .replace(school || "\0", " ")
    .replace(faculty || "\0", " ")
    .replace(/大学院/g, "");
  const names = salutation
    .split(/[\n、,，]/)
    .map((s) => s.trim().match(honorific)?.[1])
    .filter(Boolean);
  const name = names.length === 1 && to.length === 1 ? names[0] : "";
  const lab =
    text.slice(0, 2000).match(/(?:研究室|实验室|ラボ|laboratory)[^\n]{0,24}?(https?:\/\/[^\s<>"）】。]+)/i)?.[1] ||
    "";
  return { school, faculty, name, lab, addressed: names.length > 0, office: office(head.slice(0, 120)) };
}

export async function decode(raw) {
  const m = await simpleParser(raw, { skipTextToHtml: true, skipImageLinks: true, maxHtmlLengthToParse: 500000 });
  const header = (k) => String(m.headers.get(k) || "");
  const from = emails(m.from)[0] || "",
    to = emails(m.to),
    cc = emails(m.cc);
  const subject = (m.subject || "").slice(0, 1000);
  const body = m.text || (m.html ? "请下载原信查看 HTML 内容。" : "");
  const bounce =
    /^(mailer-daemon|postmaster)@/i.test(from) ||
    /^(?:undeliver|delivery (?:status notification \(failure|fail)|退信|系统退信|邮件退回|failure notice|mail delivery (?:failed|system))/i.test(
      subject,
    ) ||
    /report-type=delivery-status/i.test(header("content-type"));
  const auto =
    /^(?:auto[- ]?(?:reply|response)|automatic reply|out of (the )?office|自动回复|自動応答|自動返信|不在通知)/i.test(
      subject,
    ) ||
    (!!header("auto-submitted") && !/^no\b/i.test(header("auto-submitted"))) ||
    !!header("x-autoreply");
  const dsn = bounce
    ? [
        body,
        ...m.attachments
          .filter((a) => /message\/(delivery-status|rfc822)/.test(a.contentType))
          .map((a) => a.content.subarray(0, 8192).toString()),
      ].join("\n")
    : "";
  const originalId = header("original-message-id") || dsn.match(/^(?:Original-)?Message-ID:\s*(<[^>]+>)/im)?.[1];
  const refs = [m.inReplyTo, originalId, ...[m.references].flat().reverse()].filter(Boolean).slice(0, 20);
  const flags = bounce
    ? "bounce"
    : auto
      ? "auto"
      : office(from) ||
          office(m.from?.text || "") ||
          /^(?:秘書|事務)|(?:秘書|事務)(?:の|です)/m.test(body.slice(0, 300))
        ? "office"
        : "";
  const mid = m.messageId || "";
  const hash = createHash("sha256")
    .update(
      JSON.stringify([mid, from, to, cc, subject, m.date, body, m.html, m.attachments.map((a) => a.checksum)]),
    )
    .digest("hex");
  const failed = dsn.match(/Final-Recipient:\s*[^;\n]*;\s*([^\s<>]+@[^\s<>]+)/i)?.[1]?.toLowerCase();
  return {
    mid,
    from,
    to,
    cc,
    subject,
    refs,
    flags,
    hash,
    failed,
    body,
    attachments: m.attachments,
    at: m.date?.getTime(),
    identity: extract(body, to),
  };
}
