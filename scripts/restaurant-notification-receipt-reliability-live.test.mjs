/**
 * Batch 1 notification ledger reliability — live local verification.
 * LOCAL ONLY. Most fixtures roll back. Concurrent claim commits then deletes
 * its fixture company. Does not send WhatsApp, Messenger, or Instagram messages.
 * Run: node --test scripts/restaurant-notification-receipt-reliability-live.test.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "../lib/db/node_modules/pg/lib/index.js";

const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if (LOCAL_DB_URL !== "postgresql://postgres:postgres@127.0.0.1:54322/postgres") {
  throw new Error("Refusing to run: notification reliability live test is local-only.");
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

async function asService(db, fn) {
  await db.query(`select set_config('request.jwt.claim.role', 'service_role', true)`);
  await db.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
  return fn();
}

async function seedCompany(db, label) {
  await db.query(`select set_config('vault.provisioning_bootstrap', 'true', true)`);
  await db.query(`select set_config('valueor.allow_privileged_profile_update', 'on', true)`);
  await db.query(`select set_config('valueor.is_super_admin', 'true', true)`);
  const company = await db.query(
    `insert into public.companies (
       name, status, subscription_plan, subscription_status, company_type,
       approval_status, approval_requested_at, tenant_provisioning_status
     ) values ($1, 'Active', 'Basic', 'active', 'tenant', 'approved', now(), 'pending')
     returning id`,
    [`Restaurant batch1 ${label} ${randomUUID()}`],
  );
  const companyId = company.rows[0].id;
  await db.query(
    `update public.companies
     set status = 'Active', approval_status = 'approved', subscription_status = 'active'
     where id = $1`,
    [companyId],
  );
  await db.query(
    `insert into public.company_feature_overrides (
       company_id, feature_code, override_state, source, is_active, reason, starts_at
     ) values ($1, 'restaurants', 'enabled', 'manual', true, 'batch1 live', now())
     on conflict (company_id, feature_code) where (is_active = true)
     do update set override_state = 'enabled'`,
    [companyId],
  );
  await db.query(
    `insert into public.restaurant_settings (
       company_id, enabled, business_type, default_currency, default_content_language,
       tax_percent, status, customer_order_notifications_enabled, customer_notification_config
     ) values (
       $1, true, 'restaurant', 'EGP', 'en', 0, 'active', true,
       '{"events":{"order_confirmed":true,"payment_confirmed":true,"payment_failed":true,"kitchen_preparing":true,"order_ready":true,"order_cancelled":true,"driver_assigned":true,"delivery_started":true,"delivery_delivered":true,"delivery_failed":true}}'::jsonb
     )`,
    [companyId],
  );
  const branch = await db.query(
    `insert into public.branches (company_id, name, status)
     values ($1, $2, 'active') returning id`,
    [companyId, `Branch ${label}`],
  );
  return { companyId, branchId: branch.rows[0].id };
}

async function insertSocialOrder(db, fx, orderNumber) {
  const order = await db.query(
    `insert into public.restaurant_orders (
       company_id, branch_id, order_number, cart_id, guest_contact, source_channel,
       fulfillment_method, order_type, currency, subtotal, delivery_fee, tax_amount, total,
       status, payment_status, fulfillment_status, idempotency_key
     ) values (
       $1, $2, $3, null, '{"name":"Guest","phone":"01000000000"}'::jsonb, 'whatsapp',
       'pickup', 'takeaway', 'EGP', 40, 0, 0, 40,
       'pending', 'pending', 'pending', $4
     ) returning id`,
    [fx.companyId, fx.branchId, orderNumber, `batch1-${randomUUID()}`],
  );
  return order.rows[0];
}

describe("restaurant notification receipt reliability ledger", () => {
  it("skips queued notifications when the company disables notifications before claim", async () => {
    await inTx(async () => {
      const fx = await seedCompany(client, "disable-claim");
      const order = await insertSocialOrder(client, fx, `B1D-${randomUUID().slice(0, 6)}`);
      const queued = await client.query(
        `select event_key, state from public.restaurant_order_customer_notifications
         where order_id = $1 and event_key = 'order_confirmed'`,
        [order.id],
      );
      assert.equal(queued.rows[0].state, "pending");
      await client.query(
        `update public.restaurant_settings set customer_order_notifications_enabled = false where company_id = $1`,
        [fx.companyId],
      );
      const claimed = await asService(client, () =>
        client.query(`select public.restaurant_order_customer_notification_claim(25) as result`),
      );
      const rows = claimed.rows[0].result.filter((row) => row.orderId === order.id);
      assert.equal(rows.length, 0);
      const after = await client.query(
        `select state, last_error from public.restaurant_order_customer_notifications
         where order_id = $1 and event_key = 'order_confirmed'`,
        [order.id],
      );
      assert.deepEqual(after.rows[0], { state: "skipped", last_error: "notifications_disabled" });

      await client.query(
        `update public.restaurant_settings set customer_order_notifications_enabled = true where company_id = $1`,
        [fx.companyId],
      );
      const again = await asService(client, () =>
        client.query(`select public.restaurant_order_customer_notification_claim(25) as result`),
      );
      assert.equal(again.rows[0].result.filter((row) => row.orderId === order.id).length, 0);
      const still = await client.query(
        `select state, last_error from public.restaurant_order_customer_notifications
         where order_id = $1 and event_key = 'order_confirmed'`,
        [order.id],
      );
      assert.equal(still.rows[0].state, "skipped");
    });
  });

  it("does not reclaim a stale processing row after the retry limit", async () => {
    await inTx(async () => {
      const fx = await seedCompany(client, "stale");
      const order = await insertSocialOrder(client, fx, `B1S-${randomUUID().slice(0, 6)}`);
      await client.query(
        `update public.restaurant_order_customer_notifications
         set state = 'processing', attempt_count = 5, updated_at = now() - interval '3 minutes'
         where order_id = $1 and event_key = 'order_confirmed'`,
        [order.id],
      );
      const claimed = await asService(client, () =>
        client.query(`select public.restaurant_order_customer_notification_claim(25) as result`),
      );
      assert.equal(claimed.rows[0].result.filter((row) => row.orderId === order.id).length, 0);
      const after = await client.query(
        `select state, last_error, attempt_count from public.restaurant_order_customer_notifications
         where order_id = $1 and event_key = 'order_confirmed'`,
        [order.id],
      );
      assert.equal(after.rows[0].state, "failed");
      assert.equal(after.rows[0].last_error, "retry_exhausted");
      assert.equal(after.rows[0].attempt_count, 5);
    });
  });

  it("does not reclaim a failed notification after the retry limit", async () => {
    await inTx(async () => {
      const fx = await seedCompany(client, "retry-cap");
      const order = await insertSocialOrder(client, fx, `B1F-${randomUUID().slice(0, 6)}`);
      await client.query(
        `update public.restaurant_order_customer_notifications
         set state = 'failed', attempt_count = 5, last_error = 'provider_down',
             updated_at = now() - interval '1 minute'
         where order_id = $1 and event_key = 'order_confirmed'`,
        [order.id],
      );
      const claimed = await asService(client, () =>
        client.query(`select public.restaurant_order_customer_notification_claim(25) as result`),
      );
      assert.equal(claimed.rows[0].result.filter((row) => row.orderId === order.id).length, 0);
      const after = await client.query(
        `select state, attempt_count, last_error from public.restaurant_order_customer_notifications
         where order_id = $1 and event_key = 'order_confirmed'`,
        [order.id],
      );
      assert.equal(after.rows[0].state, "failed");
      assert.equal(after.rows[0].attempt_count, 5);
      assert.equal(after.rows[0].last_error, "provider_down");
    });
  });

  it("records a disabled payment receipt without sending and does not resend after re-enable", async () => {
    await inTx(async () => {
      const fx = await seedCompany(client, "receipt-off");
      const order = await insertSocialOrder(client, fx, `B1R-${randomUUID().slice(0, 6)}`);
      await client.query(
        `update public.restaurant_settings set customer_order_notifications_enabled = false where company_id = $1`,
        [fx.companyId],
      );
      const skipped = await asService(client, () =>
        client.query(`select public.restaurant_payment_receipt_claim($1, $2) as result`, [fx.companyId, order.id]),
      );
      assert.equal(skipped.rows[0].result.claimed, false);
      assert.equal(skipped.rows[0].result.reason, "notifications_disabled");
      await client.query(
        `update public.restaurant_settings set customer_order_notifications_enabled = true where company_id = $1`,
        [fx.companyId],
      );
      const again = await asService(client, () =>
        client.query(`select public.restaurant_payment_receipt_claim($1, $2) as result`, [fx.companyId, order.id]),
      );
      assert.equal(again.rows[0].result.claimed, false);
      assert.equal(again.rows[0].result.reason, "notifications_disabled");
    });
  });

  it("rejects a cross-company receipt claim", async () => {
    await inTx(async () => {
      const owner = await seedCompany(client, "owner");
      const other = await seedCompany(client, "other");
      const order = await insertSocialOrder(client, owner, `B1X-${randomUUID().slice(0, 6)}`);
      const crossed = await asService(client, () =>
        client.query(`select public.restaurant_payment_receipt_claim($1, $2) as result`, [other.companyId, order.id]),
      );
      assert.equal(crossed.rows[0].result.claimed, false);
      assert.equal(crossed.rows[0].result.reason, "order_not_found");
    });
  });

  it("lets only one concurrent worker claim the same receipt", async () => {
    const left = new pg.Client({ connectionString: LOCAL_DB_URL });
    const right = new pg.Client({ connectionString: LOCAL_DB_URL });
    await left.connect();
    await right.connect();
    let companyId = null;
    try {
      await client.query("begin");
      const fx = await seedCompany(client, "concurrent");
      companyId = fx.companyId;
      const order = await insertSocialOrder(client, fx, `B1C-${randomUUID().slice(0, 6)}`);
      await client.query("commit");

      const claim = async (db) => {
        await db.query("begin");
        try {
          await asService(db, () => undefined);
          const result = await db.query(`select public.restaurant_payment_receipt_claim($1, $2) as result`, [
            fx.companyId,
            order.id,
          ]);
          await db.query("commit");
          return result.rows[0].result;
        } catch (error) {
          await db.query("rollback");
          throw error;
        }
      };
      const [first, second] = await Promise.all([claim(left), claim(right)]);
      const claimed = [first, second].filter((row) => row.claimed === true);
      const blocked = [first, second].filter((row) => row.claimed !== true);
      assert.equal(claimed.length, 1);
      assert.equal(blocked.length, 1);
      assert.equal(blocked[0].reason, "already_processing");
    } finally {
      await left.end();
      await right.end();
      if (companyId) {
        await client.query(`delete from public.restaurant_order_customer_notifications where company_id = $1`, [companyId]);
        await client.query(`delete from public.restaurant_orders where company_id = $1`, [companyId]);
        await client.query(`delete from public.restaurant_settings where company_id = $1`, [companyId]);
        await client.query(`delete from public.company_feature_overrides where company_id = $1`, [companyId]);
        await client.query(`update public.companies set status = 'Suspended' where id = $1`, [companyId]);
      }
    }
  });
});
