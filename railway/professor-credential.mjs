import { createPublicKey, generateKeyPairSync, privateDecrypt } from "node:crypto";

// Allow the deployment operator to provision the API key without printing it,
// committing it or transmitting plaintext through a deployment tool.
export function mailCredential(store, env) {
  if (env.OPENAI_API_KEY) return { key: env.OPENAI_API_KEY };
  if (!env.MAIL_AI_PROVISION && !env.MAIL_AI_CIPHERTEXT) return {};
  const purpose = "professor-ai-deployment-v1";
  store.run("CREATE TABLE IF NOT EXISTS mail_secrets (purpose TEXT PRIMARY KEY, data BLOB NOT NULL)");
  const find = () => store.one("SELECT data FROM mail_secrets WHERE purpose=?", purpose);
  if (!find() && env.MAIL_AI_PROVISION === "1" && !env.MAIL_AI_CIPHERTEXT) {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
    const encoded = privateKey.export({ format: "pem", type: "pkcs8" });
    store.run("INSERT OR IGNORE INTO mail_secrets VALUES(?,?)", purpose, store.seal(purpose, encoded));
  }
  const row = find();
  if (!row) return {};
  const pem = store.read(purpose, row.data);
  if (env.MAIL_AI_CIPHERTEXT) {
    const key = privateDecrypt(
      { key: pem, oaepHash: "sha256", oaepLabel: Buffer.from(purpose) },
      Buffer.from(env.MAIL_AI_CIPHERTEXT, "base64"),
    ).toString("utf8");
    return { key };
  }
  if (env.MAIL_AI_PROVISION === "1") return { publicKey: createPublicKey(pem).export({ format: "jwk" }) };
  return {};
}
