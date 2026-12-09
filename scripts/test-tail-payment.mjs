import assert from "node:assert/strict";
import { isCrmTail, isManualTail, tailInfo, tailMessage } from "../lib/profile/tail-payment.ts";

const service = { id: "service-a", tailPayment: "received" };
for (const state of ["none", "pending", "received", "review", "stopped"]) {
  assert.equal(isCrmTail(state), true);
  const info = tailInfo(service, {states:{"service-a":state}});
  assert.deepEqual(info, {state, source:"crm"});
  assert.ok(tailMessage(info));
}
assert.deepEqual(tailInfo(service, {states:{"service-b":"pending"}}), {state:"received",source:"manual"});
assert.deepEqual(tailInfo({id:"service-b"}, {states:{}}), {state:"unknown",source:"unlinked"});
assert.equal(tailInfo(service, "unavailable").state, "unavailable");
assert.equal(tailInfo(service, null).state, "loading");
assert.match(tailMessage({state:"pending",source:"crm"}), /是否已经回收/);
assert.match(tailMessage({state:"pending",source:"crm"}, true), /退款/);
assert.match(tailMessage({state:"received",source:"manual"}), /手工/);
for (const value of ["stopped","review","toString","",null]) assert.equal(isManualTail(value), false);
