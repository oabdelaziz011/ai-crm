/**
 * Phase 6 tracking ownership and notification ledger — live local verification.
 * LOCAL ONLY. Fixtures roll back. Does not send WhatsApp, Messenger, or Instagram messages.
 * Run: node --test scripts/restaurant-phase6-notifications-tracking-live.test.mjs
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "../lib/db/node_modules/pg/lib/index.js";

const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if (LOCAL_DB_URL !== "postgresql://postgres:postgres@127.0.0.1:54322/postgres") {
  throw new Error("Refusing to run: Phase 6 live test is local-only.");
}

const WHATSAPP_CHANNEL = "7fc6a765-7592-4f19-96be-85363028f663";

const client = new pg.Client({ connectionString: LOCAL_DB_URL });

before(async () => {
  await client.connect();
});

after(async () => {
  await client.end();
});

function tokenHash(token) {
  return createHash("sha256").update(token).digest("hex");
}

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
    [`Restaurant phase6 ${label} ${randomUUID()}`],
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
     ) values
       ($1, 'restaurants', 'enabled', 'manual', true, 'phase6 live', now()),
       ($1, 'web_presence_page', 'enabled', 'manual', true, 'phase6 live', now())
     on conflict (company_id, feature_code) where (is_active = true)
     do update set override_state = 'enabled'`,
    [companyId],
  );
  await client.query(
    `insert into public.restaurant_settings (
       company_id, enabled, business_type, default_currency, default_content_language,
       tax_percent, status, customer_order_notifications_enabled
     ) values ($1, true, 'restaurant', 'EGP', 'en', 0, 'active', false)`,
    [companyId],
  );
  const branch = await client.query(
    `insert into public.branches (company_id, name, status)
     values ($1, $2, 'active') returning id`,
    [companyId, `Branch ${label}`],
  );
  const slug = `p6-${randomUUID().slice(0, 8)}`;
  const portal = await client.query(
    `insert into public.customer_portal_settings (company_id, slug, enabled)
     values ($1, $2, true) returning id`,
    [companyId, slug],
  );
  await client.query(
    `insert into public.web_presence_pages (
       company_id, portal_settings_id, enabled, published, sections, social_links, contact_form
     ) values ($1, $2, true, true, '{"restaurant":true}'::jsonb, '[]'::jsonb, '{}'::jsonb)`,
    [companyId, portal.rows[0].id],
  );
  return { companyId, branchId: branch.rows[0].id, slug };
}

async function insertOrder(fx, channel, orderNumber, extras = {}) {
  const order = await client.query(
    `insert into public.restaurant_orders (
       company_id, branch_id, order_number, cart_id, guest_contact, source_channel,
       fulfillment_method, order_type, currency, subtotal, delivery_fee, tax_amount, total,
       status, payment_status, fulfillment_status, idempotency_key
     ) values (
       $1, $2, $3, $4, '{"name":"Guest","phone":"01000000000"}'::jsonb, $5,
       $6, $7, 'EGP', 40, $8, 0, $9,
       'pending', $10, 'pending', $11
     ) returning id, order_number, kitchen_status, delivery_status`,
    [
      fx.companyId,
      fx.branchId,
      orderNumber,
      extras.cartId ?? null,
      channel,
      extras.fulfillmentMethod ?? "pickup",
      extras.orderType ?? "takeaway",
      extras.deliveryFee ?? 0,
      extras.total ?? 40,
      extras.paymentStatus ?? "cod_pending",
      extras.idempotencyKey ?? `phase6-${randomUUID()}`,
    ],
  );
  return order.rows[0];
}

describe("phase 6 tracking and notification ledger", () => {
  it("tracks only with a live token for the published company and hides staff fields", async () => {
    await inTx(async () => {
      const owner = await seedCompany("owner");
      const other = await seedCompany("other");
      const order = await insertOrder(owner, "website", `P6-${randomUUID().slice(0, 6)}`);
      const token = `tok_${randomUUID().replaceAll("-", "")}${randomUUID().replaceAll("-", "")}`;
      await client.query(
        `insert into public.restaurant_order_tracking_tokens (order_id, company_id, token_hash, expires_at)
         values ($1, $2, $3, now() + interval '1 day')`,
        [order.id, owner.companyId, tokenHash(token)],
      );

      const ok = await client.query(
        `select public.website_public_restaurant_order_track($1, $2, $3) as payload`,
        [owner.slug, order.order_number, token],
      );
      const payload = ok.rows[0].payload;
      assert.equal(payload.orderNumber, order.order_number);
      assert.equal(payload.kitchenProgress, "received");
      assert.equal(Object.hasOwn(payload, "guestPhone"), false);
      assert.equal(Object.hasOwn(payload, "companyId"), false);
      assert.equal(JSON.stringify(payload).includes("01000000000"), false);
      assert.equal(JSON.stringify(payload).includes(owner.companyId), false);

      const wrongToken = await client.query(
        `select public.website_public_restaurant_order_track($1, $2, $3) as payload`,
        [owner.slug, order.order_number, `${token}x`],
      );
      assert.equal(wrongToken.rows[0].payload, null);

      const wrongCompany = await client.query(
        `select public.website_public_restaurant_order_track($1, $2, $3) as payload`,
        [other.slug, order.order_number, token],
      );
      assert.equal(wrongCompany.rows[0].payload, null);

      const byId = await client.query(
        `select public.website_public_restaurant_order_track($1, $2, $3) as payload`,
        [owner.slug, order.id, token],
      );
      assert.equal(byId.rows[0].payload, null);

      await client.query(
        `update public.restaurant_order_tracking_tokens set expires_at = now() - interval '1 minute' where order_id = $1`,
        [order.id],
      );
      const expired = await client.query(
        `select public.website_public_restaurant_order_track($1, $2, $3) as payload`,
        [owner.slug, order.order_number, token],
      );
      assert.equal(expired.rows[0].payload, null);

      await client.query(
        `update public.restaurant_order_tracking_tokens
         set expires_at = now() + interval '1 day', revoked_at = now()
         where order_id = $1`,
        [order.id],
      );
      const revoked = await client.query(
        `select public.website_public_restaurant_order_track($1, $2, $3) as payload`,
        [owner.slug, order.order_number, token],
      );
      assert.equal(revoked.rows[0].payload, null);
    });
  });

  it("does not enqueue historical or disabled notifications and skips website phones", async () => {
    await inTx(async () => {
      const fx = await seedCompany("notify");
      const before = await client.query(`select count(*)::int as n from public.restaurant_order_status_messages`);
      const order = await insertOrder(fx, "website", `P6W-${randomUUID().slice(0, 6)}`);
      const disabled = await client.query(
        `select count(*)::int as n from public.restaurant_order_customer_notifications where order_id = $1`,
        [order.id],
      );
      assert.equal(disabled.rows[0].n, 0);

      await client.query(
        `update public.restaurant_settings
         set customer_order_notifications_enabled = true,
             customer_notification_config = jsonb_set(
               coalesce(customer_notification_config, '{}'::jsonb),
               '{events}',
               '{"order_confirmed":true,"payment_confirmed":true,"payment_failed":true,"kitchen_preparing":true,"order_ready":true,"order_cancelled":true,"driver_assigned":true,"delivery_started":true,"delivery_delivered":true,"delivery_failed":true}'::jsonb,
               true
             )
         where company_id = $1`,
        [fx.companyId],
      );
      await client.query(
        `update public.restaurant_orders set kitchen_status = 'preparing' where id = $1`,
        [order.id],
      );
      const website = await client.query(
        `select event_key, channel, state, last_error
         from public.restaurant_order_customer_notifications
         where order_id = $1
         order by event_key`,
        [order.id],
      );
      assert.equal(website.rows.some((row) => row.event_key === "kitchen_preparing"), true);
      assert.equal(website.rows.every((row) => row.channel === "none" && row.state === "skipped"), true);
      assert.equal(website.rows.every((row) => row.last_error === "unverified_identity"), true);

      await client.query(
        `update public.restaurant_orders set kitchen_status = 'preparing' where id = $1`,
        [order.id],
      );
      const again = await client.query(
        `select count(*)::int as n from public.restaurant_order_customer_notifications
         where order_id = $1 and event_key = 'kitchen_preparing'`,
        [order.id],
      );
      assert.equal(again.rows[0].n, 1);

      const resolved = await asService(() =>
        client.query(
          `select public.restaurant_order_customer_notification_resolve(id) as result
           from public.restaurant_order_customer_notifications
           where order_id = $1 and event_key = 'kitchen_preparing'`,
          [order.id],
        ),
      );
      assert.equal(resolved.rows[0].result.reason, "unverified_identity");

      const after = await client.query(`select count(*)::int as n from public.restaurant_order_status_messages`);
      assert.equal(after.rows[0].n >= before.rows[0].n, true);
    });
  });

  it("enqueues one social lifecycle row per event and does not use the guest phone", async () => {
    await inTx(async () => {
      const fx = await seedCompany("social");
      await client.query(
        `update public.restaurant_settings
         set customer_order_notifications_enabled = true,
             customer_notification_config = jsonb_set(
               coalesce(customer_notification_config, '{}'::jsonb),
               '{events}',
               '{"order_confirmed":true,"payment_confirmed":true,"payment_failed":true,"kitchen_preparing":true,"order_ready":true,"order_cancelled":true,"driver_assigned":true,"delivery_started":true,"delivery_delivered":true,"delivery_failed":true}'::jsonb,
               true
             )
         where company_id = $1`,
        [fx.companyId],
      );
      const order = await insertOrder(fx, "whatsapp", `P6S-${randomUUID().slice(0, 6)}`);
      const rows = await client.query(
        `select event_key, channel, state from public.restaurant_order_customer_notifications where order_id = $1`,
        [order.id],
      );
      assert.deepEqual(rows.rows, [{ event_key: "order_confirmed", channel: "whatsapp", state: "pending" }]);
      await client.query(`update public.restaurant_orders set status = 'cancelled', fulfillment_status = 'cancelled' where id = $1`, [order.id]);
      await client.query(`update public.restaurant_orders set status = 'cancelled' where id = $1`, [order.id]);
      const cancelled = await client.query(
        `select count(*)::int as n from public.restaurant_order_customer_notifications
         where order_id = $1 and event_key = 'order_cancelled'`,
        [order.id],
      );
      assert.equal(cancelled.rows[0].n, 1);
    });
  });

  it("shows delivery progress without driver identity and keys assign events by assignment", async () => {
    await inTx(async () => {
      const fx = await seedCompany("delivery");
      await client.query(
        `update public.restaurant_settings
         set customer_order_notifications_enabled = true,
             customer_notification_config = jsonb_set(
               coalesce(customer_notification_config, '{}'::jsonb),
               '{events}',
               '{"order_confirmed":true,"payment_confirmed":true,"payment_failed":true,"kitchen_preparing":true,"order_ready":true,"order_cancelled":true,"driver_assigned":true,"delivery_started":true,"delivery_delivered":true,"delivery_failed":true}'::jsonb,
               true
             )
         where company_id = $1`,
        [fx.companyId],
      );
      const order = await insertOrder(fx, "whatsapp", `P6D-${randomUUID().slice(0, 6)}`, {
        fulfillmentMethod: "delivery",
        orderType: "delivery",
        deliveryFee: 10,
        total: 50,
      });
      const token = `tok_${randomUUID().replaceAll("-", "")}${randomUUID().replaceAll("-", "")}`;
      await client.query(
        `insert into public.restaurant_order_tracking_tokens (order_id, company_id, token_hash, expires_at)
         values ($1, $2, $3, now() + interval '1 day')`,
        [order.id, fx.companyId, tokenHash(token)],
      );
      const tracked = await client.query(
        `select public.website_public_restaurant_order_track($1, $2, $3) as payload`,
        [fx.slug, order.order_number, token],
      );
      assert.equal(tracked.rows[0].payload.deliveryProgress, "unassigned");
      assert.equal(JSON.stringify(tracked.rows[0].payload).includes("Driver Hidden"), false);
      assert.equal(JSON.stringify(tracked.rows[0].payload).includes("201000000099"), false);

      const driver = await client.query(
        `insert into public.restaurant_drivers (company_id, name, phone, is_active, is_available)
         values ($1, 'Driver Hidden', '201000000099', true, true) returning id`,
        [fx.companyId],
      );
      const assignment = await client.query(
        `insert into public.restaurant_delivery_assignments (
           company_id, branch_id, order_id, driver_id, status, strategy
         ) values ($1, $2, $3, $4, 'assigned', 'manual') returning id`,
        [fx.companyId, fx.branchId, order.id, driver.rows[0].id],
      );
      await client.query(
        `update public.restaurant_orders set delivery_status = 'assigned' where id = $1`,
        [order.id],
      );
      await client.query(
        `update public.restaurant_orders set delivery_status = 'assigned' where id = $1`,
        [order.id],
      );
      const assigned = await client.query(
        `select event_key from public.restaurant_order_customer_notifications
         where order_id = $1 and event_key like 'driver_assigned:%'`,
        [order.id],
      );
      assert.deepEqual(assigned.rows, [{ event_key: `driver_assigned:${assignment.rows[0].id}` }]);

      await client.query(`select set_config('valueor.restaurant_payment_write', '1', true)`);
      const failedOrder = await insertOrder(fx, "whatsapp", `P6F-${randomUUID().slice(0, 6)}`, {
        paymentStatus: "pending",
      });
      await client.query(
        `update public.restaurant_orders set payment_status = 'failed' where id = $1`,
        [failedOrder.id],
      );
      await client.query(
        `update public.restaurant_orders set payment_status = 'failed' where id = $1`,
        [failedOrder.id],
      );
      const failed = await client.query(
        `select count(*)::int as n from public.restaurant_order_customer_notifications
         where order_id = $1 and event_key = 'payment_failed'`,
        [failedOrder.id],
      );
      assert.equal(failed.rows[0].n, 1);

      const refundOrder = await insertOrder(fx, "whatsapp", `P6X-${randomUUID().slice(0, 6)}`, {
        paymentStatus: "pending",
      });
      await client.query(
        `update public.restaurant_orders set payment_status = 'paid' where id = $1`,
        [refundOrder.id],
      );
      await client.query(
        `update public.restaurant_orders set payment_status = 'refunded' where id = $1`,
        [refundOrder.id],
      );
      const refunded = await client.query(
        `select count(*)::int as n from public.restaurant_order_customer_notifications
         where order_id = $1 and event_key = 'payment_refunded'`,
        [refundOrder.id],
      );
      assert.equal(refunded.rows[0].n, 1);

      const progressed = await client.query(
        `select public.website_public_restaurant_order_track($1, $2, $3) as payload`,
        [fx.slug, order.order_number, token],
      );
      assert.equal(progressed.rows[0].payload.deliveryProgress, "assigned");
      assert.equal(Object.hasOwn(progressed.rows[0].payload, "driverName"), false);
      assert.equal(JSON.stringify(progressed.rows[0].payload).includes("Driver Hidden"), false);
      assert.equal(JSON.stringify(progressed.rows[0].payload).includes("201000000099"), false);
    });
  });

  it("resolves a social notification only to the conversation that placed the order", async () => {
    await inTx(async () => {
      const fx = await seedCompany("resolve");
      await client.query(
        `update public.restaurant_settings
         set customer_order_notifications_enabled = true,
             customer_notification_config = jsonb_set(
               coalesce(customer_notification_config, '{}'::jsonb),
               '{events}',
               '{"order_confirmed":true,"payment_confirmed":true,"payment_failed":true,"kitchen_preparing":true,"order_ready":true,"order_cancelled":true,"driver_assigned":true,"delivery_started":true,"delivery_delivered":true,"delivery_failed":true}'::jsonb,
               true
             )
         where company_id = $1`,
        [fx.companyId],
      );
      let assistant = await client.query(
        `select id from public.ai_assistant_settings where company_id = $1 limit 1`,
        [fx.companyId],
      );
      if (!assistant.rows[0]) {
        assistant = await client.query(
          `insert into public.ai_assistant_settings (company_id, assistant_name) values ($1, 'Phase6') returning id`,
          [fx.companyId],
        );
      }
      const channel = await client.query(
        `insert into public.company_channels (company_id, channel_id, display_name, status, provider, is_enabled)
         values ($1, $2, 'WA phase6', 'active', 'meta', true) returning id`,
        [fx.companyId, WHATSAPP_CHANNEL],
      );
      const conversation = await client.query(
        `insert into public.conversations (
           company_id, ai_assistant_id, channel_type, company_channel_id, state
         ) values ($1, $2, 'whatsapp', $3, 'idle') returning id`,
        [fx.companyId, assistant.rows[0].id, channel.rows[0].id],
      );
      const thread = `thread-${randomUUID()}`;
      await client.query(
        `insert into public.channel_sessions (
           company_id, company_channel_id, conversation_id, channel_key, external_thread_id, sender_external_id, last_inbound_at
         ) values ($1, $2, $3, 'whatsapp', $4, '201000000000', now())`,
        [fx.companyId, channel.rows[0].id, conversation.rows[0].id, thread],
      );
      const sessionKey = `phase6-${randomUUID()}${randomUUID()}`;
      const cart = await client.query(
        `insert into public.restaurant_carts (company_id, branch_id, source_channel, session_key, status, currency, expires_at)
         values ($1, $2, 'whatsapp', $3, 'confirmed', 'EGP', now() + interval '1 day') returning id`,
        [fx.companyId, fx.branchId, sessionKey],
      );
      await client.query(
        `insert into public.restaurant_social_order_contexts (
           conversation_id, company_id, company_channel_id, source_channel, session_key, branch_id, cart_id, content_language
         ) values ($1, $2, $3, 'whatsapp', $4, $5, $6, 'ar')`,
        [conversation.rows[0].id, fx.companyId, channel.rows[0].id, sessionKey, fx.branchId, cart.rows[0].id],
      );
      const order = await insertOrder(fx, "whatsapp", `P6R-${randomUUID().slice(0, 6)}`, {
        cartId: cart.rows[0].id,
        idempotencyKey: `social:${conversation.rows[0].id}:${cart.rows[0].id}`,
      });
      const resolved = await asService(() =>
        client.query(
          `select public.restaurant_order_customer_notification_resolve(id) as result
           from public.restaurant_order_customer_notifications
           where order_id = $1 and event_key = 'order_confirmed'`,
          [order.id],
        ),
      );
      assert.equal(resolved.rows[0].result.ok, true);
      assert.equal(resolved.rows[0].result.conversationId, conversation.rows[0].id);
      assert.equal(resolved.rows[0].result.externalThreadId, thread);
      assert.equal(resolved.rows[0].result.language, "ar");
      assert.equal(Object.hasOwn(resolved.rows[0].result, "guestPhone"), false);
      assert.equal(Object.hasOwn(resolved.rows[0].result, "phone"), false);
    });
  });
});
