import { createHash, createPublicKey, verify } from 'node:crypto';

export class TyaiAssertionError extends Error {
  status = 401;

  constructor(reason, issuedAheadSeconds) {
    super('TYAI 身份验证失败');
    this.reason = reason;
    this.issuedAheadSeconds = issuedAheadSeconds;
  }
}

export function readTyai(raw, app, method, path) {
  if (raw == null) return null;
  if (typeof raw !== 'string' || raw.length > 6000) throw new TyaiAssertionError('format');
  const [version, body, signature, extra] = raw.split('.');
  if (version !== 'v1' || !body || !signature || extra !== undefined) throw new TyaiAssertionError('format');

  let key;
  try {
    key = createPublicKey({ key: Buffer.from(process.env.TYAI_PUBLIC_KEY || '', 'base64'), format: 'der', type: 'spki' });
  } catch {
    throw new TyaiAssertionError('verification_key');
  }
  let verified;
  try {
    verified = verify(null, Buffer.from('v1.' + body), key, Buffer.from(signature, 'base64url'));
  } catch {
    throw new TyaiAssertionError('signature');
  }
  if (!verified) throw new TyaiAssertionError('signature');
  let data;
  try {
    data = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    throw new TyaiAssertionError('format');
  }
  if (!data || data.iss !== 'tyai' || data.aud !== app || !['user', 'directory', 'provision'].includes(data.kind) || typeof data.sub !== 'string') {
    throw new TyaiAssertionError('identity');
  }
  if (data.method !== method || data.target !== createHash('sha256').update(path).digest('hex')) {
    throw new TyaiAssertionError('request_binding');
  }
  if (!Number.isSafeInteger(data.iat) || !Number.isSafeInteger(data.exp) || data.exp <= data.iat || data.exp - data.iat > 40) {
    throw new TyaiAssertionError('lifetime');
  }
  const now = Math.floor(Date.now() / 1000);
  if (data.iat > now + 5) throw new TyaiAssertionError('issued_in_future', data.iat - now);
  if (data.exp <= now) throw new TyaiAssertionError('expired', data.iat - now);
  return data;
}

export function oldEntry(app, path) {
  const origin = new URL(process.env.TYAI_ORIGIN || 'http://localhost');
  return origin.origin + '/' + app + (path.startsWith('/') ? path : '/');
}
