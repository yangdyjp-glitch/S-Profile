import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";

export async function checkTyaiClock(runtime, origin) {
  const before = Date.now();
  const health = await runtime.dispatchFetch(origin + "/healthz");
  const clock = Number(health.headers.get("x-tyai-clock-ms"));
  assert.equal(health.status, 200);
  assert.ok(clock >= before && clock <= Date.now());
  assert.equal((await health.json()).status, "ok");

  const previousKey = process.env.TYAI_PUBLIC_KEY;
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  process.env.TYAI_PUBLIC_KEY = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  async function page(seconds, signedPath = "/") {
    const iat = Math.floor(Date.now() / 1000) + seconds;
    const body = Buffer.from(JSON.stringify({
      iss: "tyai", aud: "s-profile", kind: "user", sub: "clock-fixture", method: "GET",
      target: createHash("sha256").update(signedPath).digest("hex"), iat, exp: iat + 35,
    })).toString("base64url");
    const signature = sign(null, Buffer.from("v1." + body), privateKey).toString("base64url");
    return runtime.dispatchFetch(origin + "/", { headers: { "x-tyai-identity": "v1." + body + "." + signature } });
  }
  try {
    const valid = await page(0);
    assert.equal(valid.status, 200);
    assert.equal(valid.headers.has("x-tyai-assertion-rejected-at"), false);
    assert.match(await valid.text(), /S-Profile/);
    for (const seconds of [10, -40]) {
      const invalid = await page(seconds);
      assert.equal(invalid.status, 401);
      assert.ok(Number(invalid.headers.get("x-tyai-assertion-rejected-at")) >= before);
      assert.deepEqual(await invalid.json(), { error: "TYAI 身份验证失败" });
    }
    // A different path must never be mistaken for a clock error, even with a future issue time.
    const unbound = await page(10, "/another-page");
    assert.equal(unbound.status, 401);
    assert.equal(unbound.headers.has("x-tyai-assertion-rejected-at"), false);
    assert.deepEqual(await unbound.json(), { error: "TYAI 身份验证失败" });
  } finally {
    if (previousKey === undefined) delete process.env.TYAI_PUBLIC_KEY;
    else process.env.TYAI_PUBLIC_KEY = previousKey;
  }
}
