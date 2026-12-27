import assert from "node:assert/strict";
import test from "node:test";
import { startChannelSync } from "../railway/channel-sync.mjs";

test("automatic channel checks align to the hour and reconcile at Tokyo midnight", async t => {
  const start = Date.parse("2026-12-27T22:37:45+09:00");
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: start });
  const calls = [];
  const stop = startChannelSync({}, async (_, apply, previous) => {
    calls.push([Date.now(), apply, previous]);
    return { fingerprint: "seen" };
  }, true);
  const advance = async ms => {
    await new Promise(resolve => setImmediate(resolve));
    t.mock.timers.tick(ms);
  };
  const next = Date.parse("2026-12-27T23:00:00+09:00");
  await advance(next - start - 1);
  assert.deepEqual(calls, [[start, true, ""]]);
  await advance(1);
  await advance(3599999);
  assert.deepEqual(calls.at(-1), [next, true, "seen"]);
  await advance(1);
  assert.deepEqual(calls.at(-1), [next + 3600000, true, ""]);
  await stop();
  await advance(3600000);
  assert.equal(calls.length, 3);
});
