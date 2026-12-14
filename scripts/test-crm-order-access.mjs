import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { api } from "../dist/railway/server/api.mjs";
import { openPostgres } from "../railway/postgres.mjs";

// This fixture lives in the temporary local cluster created by test-postgres.
export async function checkCrmOrderAccess(ownerUrl, appUrl, directory) {
  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  let service;
  try {
    service = (await owner.query("SELECT id,version FROM sprofile.services ORDER BY id LIMIT 1")).rows[0];
    await owner.query("INSERT INTO crm.profile_service_tail_payments VALUES($1,'pending')", [service.id]);
    await owner.query(`
      CREATE FUNCTION crm.profile_account_active(text) RETURNS boolean LANGUAGE sql AS $$ SELECT $1 = '1' $$;
      INSERT INTO sprofile.catalogs(id,kind,name_key,data,version,updated_at)
        VALUES ('bound','channel','学管机构改名','{"name":"学管机构改名","kind":"channel","active":true,"crmChannelNo":"QDTEST"}',1,'2026-01-01');
      CREATE VIEW crm.profile_sync_orders(order_no,category,service_ids,signed_day,teaching_units,student_name,product,order_status,channel,channel_no) AS VALUES
        ('A','申请',ARRAY[]::text[],'2026-01-01',NULL::integer,'甲','硕士','IN_SERVICE','个人渠道',NULL::text),
        ('T','授课',ARRAY[]::text[],'2026-02-01',1,'单课时订单验收','数学','IN_SERVICE','CRM 机构改名','QDTEST'),
        ('L','申请',ARRAY['linked'],'2026-01-01',NULL::integer,'乙','硕士','IN_SERVICE','CRM 机构改名','QDTEST'),
        ('R','申请',ARRAY[]::text[],'2026-01-01',NULL::integer,'乙','硕士','REFUNDED','',NULL::text);
      CREATE FUNCTION crm.attach_profile_service(text,text,boolean,text) RETURNS integer LANGUAGE sql AS $$ SELECT 1 $$;
      GRANT USAGE ON SCHEMA crm TO sprofile_test_app;
      GRANT SELECT ON crm.profile_sync_orders TO sprofile_test_app`);
  } finally {
    await owner.end();
  }
  const db = await openPostgres(appUrl, directory);
  const env = { DB: db.DB, CRM_TAIL_SYNC: true, BETTER_AUTH_SECRET: randomBytes(48).toString("hex") };
  try {
    for (const role of ["admin", "user"]) for (const active of [true, false]) {
      const member = { id: "test-" + role, name: "权限测试", username: role, role };
      const portal = { member, crmLocalId: active ? "1" : "2" };
      const page = role === "admin" && active;
      const call = async (path, expected, data, method = data ? "POST" : "GET") => {
        const request = new Request("http://127.0.0.1/api/" + path, {
          method,
          headers: { origin: "http://127.0.0.1", "content-type": "application/json", "idempotency-key": randomUUID() },
          body: data && JSON.stringify(data),
        });
        const res = await api(request, env, false, portal);
        assert.equal(res.status, expected, role + " / CRM " + active + " / " + path);
        return res.json();
      };
      const access = await call("access", 200);
      assert.equal(access.canManageAccounts, false);
      portal.platformAdmin = true;
      assert.equal((await call("access", 200)).canManageAccounts, true);
      await call("admin/users", 403);
      portal.platformAdmin = false;
      assert.equal(access.canViewCrmOrders, page);
      assert.equal(access.canImportCrmOrders, active);
      assert.deepEqual(await call("tail-payments", 200), { states: { [service.id]: "pending" } });
      const denied = await call("services/" + service.id + "/tail-payment", 409, {expectedVersion:service.version,state:"received"}, "PATCH");
      assert.equal(denied.field, "tailPayment");
      for (const [path, ids] of [["crm-orders", ["A","L","R","T"]], ["crm-orders/L", ["L"]]]) {
        const result = await call(path, page ? 200 : 403);
        if (page) assert.deepEqual(result.map(o => o.order_no).sort(), ids);
      }
      const pending = await call("crm-orders?page=1&tab=pending",page ? 200 : 403);
      if (page) {
        assert.deepEqual(pending.counts,{all:4,pending:2,linked:0,review:2});
        assert.deepEqual(pending.items.map(r=>r.order_no),["A","T"]);
        assert.equal((await call("crm-orders?page=1&tab=pending&known="+pending.version,200)).unchanged,true);
        assert.deepEqual((await call("crm-orders?page=1&q=T",200)).items.map(r=>r.order_no),["T"]);
        assert.equal((await call("crm-orders/R?page=1",200)).items[0].reason,"已退款");
      }
      for (const [type, id] of [["application", "A"], ["teaching", "T"]]) {
        const result = await call("crm-orders?available=" + type, active ? 200 : 403);
        if (active) {
          assert.deepEqual(result.map(o => o.order_no), [id]);
          assert.equal(result[0].teaching_units, type === "teaching" ? 1 : null);
        }
        // Type-specific imports still reach ordinary form validation for authorized staff.
        const form = await call("crm-orders/" + id + "/" + type + "-service", active ? 422 : 403, { service: {} });
        if (active) assert.equal(form.field, "serviceType");
      }
      if (active && role === "user") {
        const draft = { student: { name: "单课时订单验收" }, service: { serviceType: "teaching" } };
        await call("crm-orders/T/teaching-service", 409, { ...draft, service: { ...draft.service, totalUnits: 2 } });
        const mismatch = await call("crm-orders/T/teaching-service", 409, { ...draft, service: { ...draft.service, channel: "other" } });
        assert.equal(mismatch.field, "channel");
        const created = await call("crm-orders/T/teaching-service", 200, draft);
        const course = await call("services/" + created.id, 200);
        assert.equal(course.teaching.totalMinutes, 60);
        assert.equal(course.channel, "bound");
      }
      if (!page) {
        await call("crm-orders/L?available=application", 403);
        await call("crm-orders/L/link", 403, {serviceId:"test"});
        await call("services", 403, {crmOrderNo:"A"});
      }
    }
    const fixture = new pg.Client({connectionString:ownerUrl});
    await fixture.connect();
    try {
      await fixture.query(`
        INSERT INTO sprofile.services(id,student_id,data,version,updated_at)
        SELECT 'linked',student_id,'{"channel":"","missing":["channel","major"],"projects":[]}',1,'2026-01-01'
          FROM sprofile.crm_service_directory LIMIT 1;
      `);
      const sync = "SELECT sprofile.apply_order_channel($1,'linked','测试')";
      await fixture.query(sync, ["T"]); // Cannot change an unrelated service.
      const read = async () => (await fixture.query("SELECT version,data::jsonb AS body FROM sprofile.services WHERE id='linked'")).rows[0];
      assert.equal((await read()).version,1);
      await fixture.query(sync, ["L"]);
      await fixture.query(sync, ["L"]);
      assert.deepEqual(await read(), {version:2,body:{channel:"bound",missing:["major"],projects:[]}});
      assert.equal((await fixture.query("SELECT count(*)::int AS n FROM sprofile.revisions WHERE entity_id='linked' AND after::jsonb->>'channel'='bound'")).rows[0].n,1);
      await fixture.query("UPDATE sprofile.services SET data='{\"channel\":\"other\",\"projects\":[]}' WHERE id='linked'");
      await assert.rejects(fixture.query(sync, ["L"]), /渠道不一致/);
      assert.equal((await read()).body.channel, "other");
      await fixture.query("DROP TABLE crm.profile_service_tail_payments");
      const failed = await api(new Request("http://127.0.0.1/api/tail-payments"), env, false,
        { member: {id:"test-user",name:"测试",username:"test",role:"user"}, crmLocalId:"2" });
      assert.equal(failed.status, 503);
    } finally { await fixture.end(); }
  } finally {
    await db.close();
  }
}
