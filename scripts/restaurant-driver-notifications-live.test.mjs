/**
 * Restaurant driver WhatsApp notification settings — live local verification.
 * LOCAL ONLY. Fixtures roll back. Does not send WhatsApp messages.
 * Run: node --test scripts/restaurant-driver-notifications-live.test.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "../lib/db/node_modules/pg/lib/index.js";

const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if (LOCAL_DB_URL !== "postgresql://postgres:postgres@127.0.0.1:54322/postgres") {
  throw new Error("Refusing to run: driver notification live test is local-only.");
}

const client = new pg.Client({ connectionString: LOCAL_DB_URL });

before(async () => {
  await client.connect();
});

after(async () => {
  await client.end();
});

async function inTx(fn) {
  await client.query("begin");
  try {
    return await fn();
  } finally {
    await client.query("rollback");
  }
}

async function asService(fn) {
  await client.query(`select set_config('request.jwt.claim.role', 'service_role', true)`);
  await client.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
  return fn();
}

async function seedCompany(label) {
  await client.query(`select set_config('vault.provisioning_bootstrap', 'true', true)`);
  await client.query(`select set_config('valueor.allow_privileged_profile_update', 'on', true)`);
  await client.query(`select set_config('valueor.is_super_admin', 'true', true)`);
  const company = await client.query(
    `insert into public.companies (
       name, status, subscription_plan, subscription_status, company_type,
       approval_status, approval_requested_at, tenant_provisioning_status
     ) values ($1, 'Active', 'Basic', 'active', 'tenant', 'approved', now(), 'pending')
     returning id`,
    [`Restaurant driver notify ${label} ${randomUUID()}`],
  );
  const companyId = company.rows[0].id;
  await client.query(
    `update public.companies
     set status = 'Active', approval_status = 'approved', subscription_status = 'active'
     where id = $1`,
    [companyId],
  );
  await client.query(
    `insert into public.company_feature_overrides (
       company_id, feature_code, override_state, source, is_active, reason, starts_at
     ) values ($1, 'restaurants', 'enabled', 'manual', true, 'driver notify live', now())
     on conflict (company_id, feature_code) where (is_active = true)
     do update set override_state = 'enabled'`,
    [companyId],
  );
  await client.query(
    `insert into public.restaurant_settings (
       company_id, enabled, business_type, default_currency, default_content_language,
       tax_percent, status
     ) values ($1, true, 'restaurant', 'EGP', 'en', 0, 'active')`,
    [companyId],
  );
  const branch = await client.query(
    `insert into public.branches (company_id, name, status, address_line1)
     values ($1, $2, 'active', '12 Pickup Street') returning id`,
    [companyId, `Branch ${label}`],
  );
  return { companyId, branchId: branch.rows[0].id };
}

async function insertDriver(fx, phone = "+201001234567") {
  const driver = await client.query(
    `insert into public.restaurant_drivers (company_id, name, phone, is_active, is_available, whatsapp_opt_in)
     values ($1, 'Driver A', $2, true, false, true) returning id, phone`,
    [fx.companyId, phone],
  );
  await client.query(
    `insert into public.restaurant_driver_branches (driver_id, branch_id, company_id)
     values ($1, $2, $3)`,
    [driver.rows[0].id, fx.branchId, fx.companyId],
  );
  return driver.rows[0];
}

async function insertReadyDelivery(fx, orderNumber) {
  const order = await client.query(
    `insert into public.restaurant_orders (
       company_id, branch_id, order_number, guest_contact, source_channel,
       fulfillment_method, order_type, currency, subtotal, delivery_fee, tax_amount, total,
       status, payment_status, fulfillment_status, delivery_status,
       delivery_address_snapshot, idempotency_key
     ) values (
       $1, $2, $3, '{"name":"Guest","phone":"+201009998887"}'::jsonb, 'website',
       'delivery', 'delivery', 'EGP', 40, 10, 0, 50,
       'pending', 'cod_pending', 'pending', 'unassigned',
       '{"formatted":"8 Delivery Street","lat":30.05,"lng":31.23,"instructions":"Call on arrival"}'::jsonb,
       $4
     ) returning id`,
    [fx.companyId, fx.branchId, orderNumber, `driver-notify-${randomUUID()}`],
  );
  const orderId = order.rows[0].id;
  await client.query(`update public.restaurant_orders set status = 'confirmed' where id = $1`, [orderId]);
  await client.query(`update public.restaurant_orders set status = 'preparing' where id = $1`, [orderId]);
  await client.query(
    `update public.restaurant_orders set status = 'ready', kitchen_status = 'ready' where id = $1`,
    [orderId],
  );
  return order.rows[0];
}

async function assign(fx, orderId, driverId) {
  const assignment = await client.query(
    `insert into public.restaurant_delivery_assignments (
       company_id, branch_id, order_id, driver_id, status, strategy
     ) values ($1, $2, $3, $4, 'assigned', 'manual') returning id, driver_id`,
    [fx.companyId, fx.branchId, orderId, driverId],
  );
  await client.query(
    `update public.restaurant_orders set delivery_status = 'assigned' where id = $1`,
    [orderId],
  );
  return assignment.rows[0];
}

describe("restaurant driver notification settings", () => {
  it("defaults both notification categories to off", async () => {
    await inTx(async () => {
      const fx = await seedCompany("defaults");
      const settings = await client.query(
        `select customer_order_notifications_enabled, driver_notifications_enabled,
                customer_notification_config, driver_notification_config
         from public.restaurant_settings where company_id = $1`,
        [fx.companyId],
      );
      assert.equal(settings.rows[0].customer_order_notifications_enabled, false);
      assert.equal(settings.rows[0].driver_notifications_enabled, false);
    });
  });

  it("keeps customer and driver notification flags independent", async () => {
    await inTx(async () => {
      const fx = await seedCompany("independent");
      await client.query(
        `update public.restaurant_settings
         set customer_order_notifications_enabled = true
         where company_id = $1`,
        [fx.companyId],
      );
      const afterCustomer = await client.query(
        `select customer_order_notifications_enabled, driver_notifications_enabled
         from public.restaurant_settings where company_id = $1`,
        [fx.companyId],
      );
      assert.equal(afterCustomer.rows[0].customer_order_notifications_enabled, true);
      assert.equal(afterCustomer.rows[0].driver_notifications_enabled, false);

      await client.query(
        `update public.restaurant_settings
         set customer_order_notifications_enabled = false,
             driver_notifications_enabled = true
         where company_id = $1`,
        [fx.companyId],
      );
      const afterDriver = await client.query(
        `select customer_order_notifications_enabled, driver_notifications_enabled
         from public.restaurant_settings where company_id = $1`,
        [fx.companyId],
      );
      assert.equal(afterDriver.rows[0].customer_order_notifications_enabled, false);
      assert.equal(afterDriver.rows[0].driver_notifications_enabled, true);
    });
  });

  it("queues a driver assignment only when that event is enabled", async () => {
    await inTx(async () => {
      const fx = await seedCompany("assign");
      const driver = await insertDriver(fx);
      const order = await insertReadyDelivery(fx, `DN-${randomUUID().slice(0, 6)}`);
      await assign(fx, order.id, driver.id);
      const disabled = await client.query(
        `select count(*)::int as n from public.restaurant_driver_notifications where order_id = $1`,
        [order.id],
      );
      assert.equal(disabled.rows[0].n, 0);

      await client.query(
        `update public.restaurant_settings
         set driver_notifications_enabled = true,
             driver_notification_config = '{"driver_assigned":{"enabled":true,"purpose":"restaurant_driver_assigned"}}'::jsonb
         where company_id = $1`,
        [fx.companyId],
      );
      const order2 = await insertReadyDelivery(fx, `DN2-${randomUUID().slice(0, 6)}`);
      const assignment = await assign(fx, order2.id, driver.id);
      const enabled = await client.query(
        `select event_key, driver_id, state from public.restaurant_driver_notifications
         where assignment_id = $1 order by event_key`,
        [assignment.id],
      );
      assert.deepEqual(enabled.rows, [{ event_key: "driver_assigned", driver_id: driver.id, state: "pending" }]);

      await client.query(
        `update public.restaurant_delivery_assignments set status = 'assigned' where id = $1`,
        [assignment.id],
      );
      const again = await client.query(
        `select count(*)::int as n from public.restaurant_driver_notifications
         where assignment_id = $1 and event_key = 'driver_assigned'`,
        [assignment.id],
      );
      assert.equal(again.rows[0].n, 1);
    });
  });

  it("queues ready-for-pickup and trip-start only when those events are enabled", async () => {
    await inTx(async () => {
      const fx = await seedCompany("later-events");
      await client.query(
        `update public.restaurant_settings
         set driver_notifications_enabled = true,
             driver_notification_config = '{"order_ready_for_pickup":{"enabled":true,"purpose":"restaurant_driver_ready_for_pickup"},"delivery_trip_started":{"enabled":true,"purpose":"restaurant_driver_trip_started"}}'::jsonb
         where company_id = $1`,
        [fx.companyId],
      );
      const driver = await insertDriver(fx);
      const order = await client.query(
        `insert into public.restaurant_orders (
           company_id, branch_id, order_number, guest_contact, source_channel,
           fulfillment_method, order_type, currency, subtotal, delivery_fee, tax_amount, total,
           status, payment_status, fulfillment_status, delivery_status,
           delivery_address_snapshot, idempotency_key
         ) values (
           $1, $2, $3, '{"name":"Guest","phone":"+201009998887"}'::jsonb, 'website',
           'delivery', 'delivery', 'EGP', 40, 10, 0, 50,
           'pending', 'cod_pending', 'pending', 'unassigned',
           '{"formatted":"8 Delivery Street"}'::jsonb, $4
         ) returning id`,
        [fx.companyId, fx.branchId, `DNL-${randomUUID().slice(0, 6)}`, `driver-notify-${randomUUID()}`],
      );
      const orderId = order.rows[0].id;
      await client.query(`update public.restaurant_orders set status = 'confirmed' where id = $1`, [orderId]);
      await client.query(`update public.restaurant_orders set status = 'preparing', kitchen_status = 'preparing' where id = $1`, [orderId]);
      const assignment = await assign(fx, orderId, driver.id);
      const beforeReady = await client.query(
        `select event_key from public.restaurant_driver_notifications where assignment_id = $1 order by event_key`,
        [assignment.id],
      );
      assert.equal(beforeReady.rows.some((row) => row.event_key === "order_ready_for_pickup"), false);
      await client.query(
        `update public.restaurant_orders set status = 'ready', kitchen_status = 'ready' where id = $1`,
        [orderId],
      );
      await client.query(
        `update public.restaurant_delivery_assignments set status = 'out_for_delivery' where id = $1`,
        [assignment.id],
      );
      const events = await client.query(
        `select event_key from public.restaurant_driver_notifications where assignment_id = $1 order by event_key`,
        [assignment.id],
      );
      assert.deepEqual(events.rows.map((row) => row.event_key), ["delivery_trip_started", "order_ready_for_pickup"]);
    });
  });

  it("does not queue a disabled driver event", async () => {
    await inTx(async () => {
      const fx = await seedCompany("event-off");
      await client.query(
        `update public.restaurant_settings
         set driver_notifications_enabled = true,
             driver_notification_config = '{"driver_assigned":{"enabled":false,"purpose":"restaurant_driver_assigned"},"delivery_trip_started":{"enabled":true,"purpose":"restaurant_driver_trip_started"}}'::jsonb
         where company_id = $1`,
        [fx.companyId],
      );
      const driver = await insertDriver(fx);
      const order = await insertReadyDelivery(fx, `DNO-${randomUUID().slice(0, 6)}`);
      const assignment = await assign(fx, order.id, driver.id);
      const rows = await client.query(
        `select event_key from public.restaurant_driver_notifications where assignment_id = $1`,
        [assignment.id],
      );
      assert.equal(rows.rows.some((row) => row.event_key === "driver_assigned"), false);
    });
  });

  it("resolves only the assigned company driver and rejects a foreign claim context", async () => {
    await inTx(async () => {
      const owner = await seedCompany("owner");
      const other = await seedCompany("other");
      await client.query(
        `update public.restaurant_settings
         set driver_notifications_enabled = true,
             driver_notification_config = '{"driver_assigned":{"enabled":true,"purpose":"restaurant_driver_assigned"}}'::jsonb
         where company_id = $1`,
        [owner.companyId],
      );
      const driver = await insertDriver(owner);
      const order = await insertReadyDelivery(owner, `DNR-${randomUUID().slice(0, 6)}`);
      await assign(owner, order.id, driver.id);
      const claimed = await asService(() =>
        client.query(`select public.restaurant_driver_notification_claim(25) as result`),
      );
      const row = claimed.rows[0].result.find((item) => item.companyId === owner.companyId);
      assert.ok(row);
      const resolved = await asService(() =>
        client.query(`select public.restaurant_driver_notification_resolve($1) as result`, [row.id]),
      );
      assert.equal(resolved.rows[0].result.ok, true);
      assert.equal(resolved.rows[0].result.driverPhone, driver.phone);
      assert.equal(resolved.rows[0].result.companyId, owner.companyId);
      assert.equal(JSON.stringify(resolved.rows[0].result).includes(other.companyId), false);
      assert.equal(Object.hasOwn(resolved.rows[0].result, "total"), false);
    });
  });

  it("skips an invalid driver WhatsApp contact and leaves the assignment intact", async () => {
    await inTx(async () => {
      const fx = await seedCompany("bad-phone");
      await client.query(
        `update public.restaurant_settings
         set driver_notifications_enabled = true,
             driver_notification_config = '{"driver_assigned":{"enabled":true,"purpose":"restaurant_driver_assigned"}}'::jsonb
         where company_id = $1`,
        [fx.companyId],
      );
      const driver = await insertDriver(fx, "123");
      const order = await insertReadyDelivery(fx, `DNB-${randomUUID().slice(0, 6)}`);
      const assignment = await assign(fx, order.id, driver.id);
      const claimed = await asService(() =>
        client.query(`select public.restaurant_driver_notification_claim(25) as result`),
      );
      const row = claimed.rows[0].result.find((item) => item.assignmentId === assignment.id);
      assert.ok(row);
      const resolved = await asService(() =>
        client.query(`select public.restaurant_driver_notification_resolve($1) as result`, [row.id]),
      );
      assert.equal(resolved.rows[0].result.ok, false);
      assert.equal(resolved.rows[0].result.reason, "invalid_driver_whatsapp");
      const still = await client.query(
        `select status, driver_id from public.restaurant_delivery_assignments where id = $1`,
        [assignment.id],
      );
      assert.equal(still.rows[0].status, "assigned");
      assert.equal(still.rows[0].driver_id, driver.id);
    });
  });

  it("skips a driver who has not opted in to WhatsApp", async () => {
    await inTx(async () => {
      const fx = await seedCompany("opt-out");
      await client.query(
        `update public.restaurant_settings
         set driver_notifications_enabled = true,
             driver_notification_config = '{"driver_assigned":{"enabled":true,"purpose":"restaurant_driver_assigned"}}'::jsonb
         where company_id = $1`,
        [fx.companyId],
      );
      const driver = await insertDriver(fx);
      await client.query(`update public.restaurant_drivers set whatsapp_opt_in = false where id = $1`, [driver.id]);
      const order = await insertReadyDelivery(fx, `DNP-${randomUUID().slice(0, 6)}`);
      const assignment = await assign(fx, order.id, driver.id);
      const claimed = await asService(() =>
        client.query(`select public.restaurant_driver_notification_claim(25) as result`),
      );
      const row = claimed.rows[0].result.find((item) => item.assignmentId === assignment.id);
      assert.ok(row);
      const resolved = await asService(() =>
        client.query(`select public.restaurant_driver_notification_resolve($1) as result`, [row.id]),
      );
      assert.equal(resolved.rows[0].result.ok, false);
      assert.equal(resolved.rows[0].result.reason, "driver_whatsapp_not_configured");
      const still = await client.query(
        `select status from public.restaurant_delivery_assignments where id = $1`,
        [assignment.id],
      );
      assert.equal(still.rows[0].status, "assigned");
    });
  });

  it("rejects claim and resolve from a non-service role", async () => {
    await inTx(async () => {
      await client.query(`select set_config('request.jwt.claim.role', 'authenticated', true)`);
      await client.query(`select set_config('request.jwt.claims', '{"role":"authenticated"}', true)`);
      await assert.rejects(
        () => client.query(`select public.restaurant_driver_notification_claim(1)`),
        /restaurant_notifications_forbidden|permission denied/,
      );
    });
    await inTx(async () => {
      await client.query(`select set_config('request.jwt.claim.role', 'authenticated', true)`);
      await client.query(`select set_config('request.jwt.claims', '{"role":"authenticated"}', true)`);
      await assert.rejects(
        () => client.query(`select public.restaurant_driver_notification_resolve($1)`, [randomUUID()]),
        /restaurant_notifications_forbidden|permission denied/,
      );
    });
  });

  it("does not enqueue a disabled customer event while customer notifications stay on", async () => {
    await inTx(async () => {
      const fx = await seedCompany("customer-event");
      await client.query(
        `update public.restaurant_settings
         set customer_order_notifications_enabled = true,
             customer_notification_config = '{"events":{"order_ready":false}}'::jsonb,
             driver_notifications_enabled = false
         where company_id = $1`,
        [fx.companyId],
      );
      const order = await insertReadyDelivery(fx, `DNE-${randomUUID().slice(0, 6)}`);
      await client.query(
        `select internal.restaurant_order_customer_notification_enqueue(o, 'order_ready')
         from public.restaurant_orders o where o.id = $1`,
        [order.id],
      );
      const notes = await client.query(
        `select count(*)::int as n from public.restaurant_order_customer_notifications
         where order_id = $1 and event_key = 'order_ready'`,
        [order.id],
      );
      assert.equal(notes.rows[0].n, 0);
      const driverFlag = await client.query(
        `select driver_notifications_enabled from public.restaurant_settings where company_id = $1`,
        [fx.companyId],
      );
      assert.equal(driverFlag.rows[0].driver_notifications_enabled, false);
    });
  });

  it("does not enqueue customer notifications when that category stays off", async () => {
    await inTx(async () => {
      const fx = await seedCompany("customer-off");
      await client.query(
        `update public.restaurant_settings set driver_notifications_enabled = true where company_id = $1`,
        [fx.companyId],
      );
      const order = await insertReadyDelivery(fx, `DNC-${randomUUID().slice(0, 6)}`);
      const notes = await client.query(
        `select count(*)::int as n from public.restaurant_order_customer_notifications where order_id = $1`,
        [order.id],
      );
      assert.equal(notes.rows[0].n, 0);
    });
  });
});
