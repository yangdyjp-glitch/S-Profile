import { createDecipheriv, createPublicKey, generateKeyPairSync, privateDecrypt } from "node:crypto";

const aiPurpose = "professor-ai-deployment-v1";
const drivePurpose = "professor-drive-deployment-v1";

// Keep distinct, sealed deployment keys on the persistent mail volume. Never
// generate a replacement for a ciphertext if the original key is missing.
function deploymentKey(store, purpose, provision) {
  store.run("CREATE TABLE IF NOT EXISTS mail_secrets (purpose TEXT PRIMARY KEY, data BLOB NOT NULL)");
  const find = () => store.one("SELECT data FROM mail_secrets WHERE purpose=?", purpose);
  if (!find() && provision) {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
    const encoded = privateKey.export({ format: "pem", type: "pkcs8" });
    store.run("INSERT OR IGNORE INTO mail_secrets VALUES(?,?)", purpose, store.seal(purpose, encoded));
  }
  const row = find();
  if (!row) throw new Error("Deployment key unavailable");
  return store.read(purpose, row.data);
}

function unwrap(key, purpose, bytes) {
  return privateDecrypt({ key, oaepHash: "sha256", oaepLabel: Buffer.from(purpose) }, bytes);
}

export function mailCredential(store, env) {
  if (env.OPENAI_API_KEY) return { key: env.OPENAI_API_KEY };
  if (env.MAIL_AI_CIPHERTEXT) {
    const pem = deploymentKey(store, aiPurpose, false);
    return { key: unwrap(pem, aiPurpose, Buffer.from(env.MAIL_AI_CIPHERTEXT, "base64")).toString("utf8") };
  }
  if (env.MAIL_AI_PROVISION !== "1") return {};
  return { publicKey: createPublicKey(deploymentKey(store, aiPurpose, true)).export({ format: "jwk" }) };
}

export function driveCredential(store, env) {
  if (env.MAIL_GOOGLE_SERVICE_ACCOUNT) return { account: env.MAIL_GOOGLE_SERVICE_ACCOUNT };
  if (env.MAIL_DRIVE_CIPHERTEXT) {
    // RSA-OAEP-3072 wrapped key, 96-bit IV, 128-bit GCM tag, encrypted service account JSON.
    const bytes = Buffer.from(env.MAIL_DRIVE_CIPHERTEXT, "base64");
    if (bytes.length <= 412 || bytes.length > 16384) throw new Error("Invalid Drive credential");
    const pem = deploymentKey(store, drivePurpose, false);
    const key = unwrap(pem, drivePurpose, bytes.subarray(0, 384));
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(384, 396));
    decipher.setAuthTag(bytes.subarray(396, 412));
    const account = Buffer.concat([decipher.update(bytes.subarray(412)), decipher.final()]).toString("utf8");
    return { account };
  }
  if (env.MAIL_DRIVE_PROVISION !== "1") return {};
  const jwk = createPublicKey(deploymentKey(store, drivePurpose, true)).export({ format: "jwk" });
  return { publicKey: { ...jwk, kid: drivePurpose } };
}
