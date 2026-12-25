/**
 * Phase 4 restaurant CRM linking — live local verification.
 * LOCAL ONLY. Fixtures roll back. Does not rewrite historical orders outside the transaction.
 * Run: node --test scripts/restaurant-orders-crm-live.test.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "../lib/db/node_modules/pg/lib/index.js";

const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if (LOCAL_DB_URL !== "postgresql://postgres:postgres@127.0.0.1:54322/postgres") {
  throw new Error("Refusing to run: Phase 4 CRM live test is local-only.");
}

const WHATSAPP_CHANNEL = "7fc6a765-7592-4f19-96be-85363028f663";
const MESSENGER_CHANNEL = "5b8e322f-4481-43bb-b342-99a4d846e05a";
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
    await client.query(`select set_config('vault.provisioning_bootstrap', 'true', true)`);
    await client.query(`select set_config('valueor.allow_privileged_profile_update', 'on', true)`);
    await asServiceRole();
    await client.query(`select set_config('valueor.is_super_admin', 'true', true)`);
    return await fn();
  } finally {
    await client.query("rollback");
  }
}

async function asServiceRole() {
  await client.query("reset role");
  await client.query(`select set_config('request.jwt.claim.role', 'service_role', true)`);
  await client.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
  await client.query(`select set_config('valueor.is_super_admin', 'false', true)`);
}

async function asUser(sub, fn) {
  await client.query("savepoint sp_as_user");
  try {
    await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [sub]);
    await client.query(`select set_config('request.jwt.claim.role', 'authenticated', true)`);
    await client.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify({ sub, role: "authenticated" }),
    ]);
    await client.query(`select set_config('valueor.is_super_admin', 'false', true)`);
    await client.query("set local role authenticated");
    return await fn();
  } finally {
    try {
      await client.query("rollback to savepoint sp_as_user");
    } catch {
      /* outer transaction recovers */
    }
    try {
      await client.query("release savepoint sp_as_user");
    } catch {
      /* rolled back */
    }
    await asServiceRole();
    await client.query(`select set_config('request.jwt.claim.sub', '', true)`);
  }
}

async function expectError(fn, pattern) {
  await client.query("savepoint expected_error");
  try {
    await fn();
    assert.fail(`expected error matching ${pattern}`);
  } catch (error) {
    await client.query("rollback to savepoint expected_error");
    assert.match(String(error.message ?? error), pattern);
  }
}

async function insertAuthUser(email) {
  const userId = randomUUID();
  await client.query(
    `insert into auth.users (
       id, instance_id, aud, role, email, encrypted_password,
       email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
     ) values (
       $1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       $2, crypt('phase4-crm', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
     )`,
    [userId, email],
  );
  return userId;
}

async function attachProfile(userId, companyId, email) {
  await client.query(
    `insert into public.profiles (id, user_id, email, company_id, is_active, is_super_admin, role)
     values ($1, $1, $2, $3, true, false, 'admin')
     on conflict (id) do update
       set company_id = excluded.company_id, email = excluded.email, is_active = true, is_super_admin = false`,
    [userId, email, companyId],
  );
}

async function grantPermissions(userId, companyId, codes) {
  const role = await client.query(
    `insert into public.roles (company_id, name, description, is_system, role_type, template_key)
     values ($1, $2, 'phase4 crm', false, 'CUSTOM', null)
     returning id`,
    [companyId, `phase4-${randomUUID().slice(0, 8)}`],
  );
  await client.query(
    `insert into public.role_permissions (role_id, permission_id)
     select $1, p.id from public.permissions p where p.code = any($2::text[])
     on conflict do nothing`,
    [role.rows[0].id, codes],
  );
  await client.query(
    `insert into public.user_roles (user_id, role_id) values ($1, $2) on conflict do nothing`,
    [userId, role.rows[0].id],
  );
}

async function seedCompany(label) {
  const company = await client.query(
    `insert into public.companies (
       name, status, subscription_plan, subscription_status, company_type,
       approval_status, approval_requested_at, tenant_provisioning_status
     ) values ($1, 'Active', 'Basic', 'active', 'tenant', 'approved', now(), 'pending')
     returning id`,
    [`Phase4 CRM ${label} ${randomUUID()}`],
  );
  const companyId = company.rows[0].id;
  await client.query(
    `insert into public.company_feature_overrides (
       company_id, feature_code, override_state, source, is_active, reason, starts_at
     ) values ($1, 'restaurants', 'enabled', 'manual', true, 'phase4 crm', now())
     on conflict (company_id, feature_code) where (is_active = true)
     do update set override_state = 'enabled'`,
    [companyId],
  );
  await client.query(
    `insert into public.restaurant_settings (
       company_id, enabled, business_type, default_currency, default_content_language,
       tax_percent, status, sequence_reset, kitchen_target_minutes
     ) values ($1, true, 'restaurant', 'EGP', 'en', 0, 'active', 'daily', 20)`,
    [companyId],
  );
  await client.query(`update public.company_resource_limits set max_branches = 10 where company_id = $1`, [companyId]);

  let assistant = await client.query(`select id from public.ai_assistant_settings where company_id = $1 limit 1`, [companyId]);
  if (!assistant.rows[0]) {
    assistant = await client.query(
      `insert into public.ai_assistant_settings (company_id, assistant_name) values ($1, 'Phase4') returning id`,
      [companyId],
    );
  }

  const email = `phase4-${randomUUID()}@example.test`;
  const userId = await insertAuthUser(email);
  await attachProfile(userId, companyId, email);
  await grantPermissions(userId, companyId, ["customers.view", "restaurant.orders.view", "restaurant.orders.manage"]);

  const branchA = await client.query(
    `insert into public.branches (company_id, name, timezone, is_primary) values ($1, $2, 'UTC', true) returning id`,
    [companyId, `${label} A`],
  );
  const branchB = await client.query(
    `insert into public.branches (company_id, name, timezone, is_primary) values ($1, $2, 'UTC', false) returning id`,
    [companyId, `${label} B`],
  );
  const channel = await client.query(
    `insert into public.company_channels (company_id, channel_id, display_name, status, provider, is_enabled)
     values ($1, $2, $3, 'active', 'meta', true) returning id`,
    [companyId, WHATSAPP_CHANNEL, `WA ${label}`],
  );
  const messenger = await client.query(
    `insert into public.company_channels (company_id, channel_id, display_name, status, provider, is_enabled)
     values ($1, $2, $3, 'active', 'meta', true) returning id`,
    [companyId, MESSENGER_CHANNEL, `MS ${label}`],
  );

  return {
    companyId,
    userId,
    assistantId: assistant.rows[0].id,
    channelId: channel.rows[0].id,
    messengerChannelId: messenger.rows[0].id,
    branchA: branchA.rows[0].id,
    branchB: branchB.rows[0].id,
  };
}

async function insertLead(fx, title) {
  let pipeline = await client.query(
    `select id from public.lead_pipelines where company_id = $1 and deleted_at is null order by is_default desc limit 1`,
    [fx.companyId],
  );
  if (!pipeline.rows[0]) {
    pipeline = await client.query(
      `insert into public.lead_pipelines (company_id, name, slug, is_default, is_active)
       values ($1, 'Sales', 'sales', true, true) returning id`,
      [fx.companyId],
    );
  }
  let stage = await client.query(
    `select id from public.lead_stages where pipeline_id = $1 and deleted_at is null order by sort_order limit 1`,
    [pipeline.rows[0].id],
  );
  if (!stage.rows[0]) {
    stage = await client.query(
      `insert into public.lead_stages (company_id, pipeline_id, name, slug, lifecycle_status, sort_order, probability_percent)
       values ($1, $2, 'New', 'new', 'new', 0, 0) returning id`,
      [fx.companyId, pipeline.rows[0].id],
    );
  }
  const lead = await client.query(
    `insert into public.leads (company_id, pipeline_id, stage_id, title, contact_name, lifecycle_status, phone)
     values ($1, $2, $3, $4, $4, 'new', '201000000001') returning id, lifecycle_status, customer_id`,
    [fx.companyId, pipeline.rows[0].id, stage.rows[0].id, title],
  );
  return lead.rows[0];
}

async function openSocialOrder(fx, options) {
  const conversation = await client.query(
    `insert into public.conversations (
       company_id, ai_assistant_id, channel_type, company_channel_id, customer_id, lead_id, state
     ) values ($1, $2, $3, $4, $5, $6, 'idle') returning id`,
    [fx.companyId, fx.assistantId, options.channel, options.companyChannelId ?? fx.channelId, options.customerId ?? null, options.leadId ?? null],
  );
  const conversationId = conversation.rows[0].id;
  await client.query(
    `insert into public.channel_sessions (
       company_id, company_channel_id, conversation_id, channel_key, external_thread_id, sender_external_id
     ) values ($1, $2, $3, $4, $5, $6)`,
    [fx.companyId, options.companyChannelId ?? fx.channelId, conversationId, options.channel, `thread-${randomUUID()}`, options.sender],
  );
  const sessionKey = `phase4-${randomUUID()}${randomUUID()}`;
  const cart = await client.query(
    `insert into public.restaurant_carts (company_id, branch_id, source_channel, session_key, status, currency, expires_at)
     values ($1, $2, $3, $4, 'confirmed', 'EGP', now() + interval '1 day') returning id`,
    [fx.companyId, options.branchId ?? fx.branchA, options.channel, sessionKey],
  );
  await client.query(
    `insert into public.restaurant_social_order_contexts (
       conversation_id, company_id, company_channel_id, source_channel, session_key, branch_id, cart_id
     ) values ($1, $2, $3, $4, $5, $6, $7)`,
    [conversationId, fx.companyId, options.companyChannelId ?? fx.channelId, options.channel, sessionKey, options.branchId ?? fx.branchA, cart.rows[0].id],
  );
  const order = await client.query(
    `insert into public.restaurant_orders (
       company_id, branch_id, order_number, cart_id, customer_id, guest_contact, source_channel,
       fulfillment_method, currency, subtotal, delivery_fee, tax_amount, total, pricing_breakdown,
       status, payment_status, fulfillment_status, idempotency_key
     ) values (
       $1, $2, $3, $4, $5, $6::jsonb, $7, $8, 'EGP', 80, 0, 0, 80, '{"kept":true}'::jsonb,
       'pending', 'cod_pending', 'pending', $9
     ) returning id, total, currency, pricing_breakdown, customer_id`,
    [
      fx.companyId,
      options.branchId ?? fx.branchA,
      `R-CRM-${randomUUID().slice(0, 8)}`,
      cart.rows[0].id,
      options.orderCustomerId ?? null,
      JSON.stringify({ name: options.guestName ?? "Guest", phone: options.guestPhone ?? "01099999999" }),
      options.channel,
      options.fulfillment ?? "pickup",
      `crm-${randomUUID()}`,
    ],
  );
  await client.query(
    `update public.restaurant_social_order_contexts set last_order_id = $2 where conversation_id = $1`,
    [conversationId, order.rows[0].id],
  );
  await client.query(
    `insert into public.restaurant_order_items (
       order_id, company_id, product_name, quantity, unit_price, line_subtotal, currency, sort_order
     ) values ($1, $2, 'House Burger', 1, 80, 80, 'EGP', 0)`,
    [order.rows[0].id, fx.companyId],
  );
  return { conversationId, order: order.rows[0] };
}

describe("restaurant orders CRM phase 4 live", () => {
  it("keeps a prospect as a lead until an order is attached", async () => {
    await inTx(async () => {
      const fx = await seedCompany("lead");
      const lead = await insertLead(fx, "Interested prospect");
      const opened = await openSocialOrder(fx, {
        channel: "whatsapp",
        sender: "201000000001",
        leadId: lead.id,
      });
      const before = await client.query(`select lifecycle_status, customer_id from public.leads where id = $1`, [lead.id]);
      assert.equal(before.rows[0].lifecycle_status, "new");
      assert.equal(before.rows[0].customer_id, null);
      const customers = await client.query(`select count(*)::int as n from public.customers where company_id = $1`, [fx.companyId]);
      assert.equal(customers.rows[0].n, 0);
      assert.equal(opened.order.customer_id, null);
    });
  });

  it("converts the originating lead after a successful order and preserves the relationship", async () => {
    await inTx(async () => {
      const fx = await seedCompany("convert");
      const lead = await insertLead(fx, "Buyer");
      const opened = await openSocialOrder(fx, { channel: "whatsapp", sender: "201011112222", leadId: lead.id });
      const attached = await client.query(
        `select public.restaurant_social_attach_customer($1, $2) as result`,
        [opened.conversationId, opened.order.id],
      );
      const result = attached.rows[0].result;
      assert.equal(result.linked, true);
      assert.equal(result.created, true);
      const order = await client.query(`select customer_id, total, currency, pricing_breakdown from public.restaurant_orders where id = $1`, [opened.order.id]);
      assert.equal(order.rows[0].customer_id, result.customerId);
      assert.equal(Number(order.rows[0].total), 80);
      assert.equal(String(order.rows[0].currency).trim(), "EGP");
      assert.equal(order.rows[0].pricing_breakdown.kept, true);
      const converted = await client.query(`select customer_id, lifecycle_status, converted_at from public.leads where id = $1`, [lead.id]);
      assert.equal(converted.rows[0].customer_id, result.customerId);
      assert.equal(converted.rows[0].lifecycle_status, "converted");
      assert.ok(converted.rows[0].converted_at);
      const history = await client.query(
        `select customer_id, preserved_payload from public.lead_conversion_history where lead_id = $1`,
        [lead.id],
      );
      assert.equal(history.rows[0].customer_id, result.customerId);
      assert.equal(history.rows[0].preserved_payload.orderId, opened.order.id);
    });
  });

  it("reuses an existing customer and does not merge an ambiguous WhatsApp identity", async () => {
    await inTx(async () => {
      const fx = await seedCompany("reuse");
      const existing = await client.query(
        `insert into public.customers (user_id, company_id, name, phone, phone_e164, status)
         values ($1, $2, 'Existing', '201055500001', '+201055500001', 'active') returning id`,
        [fx.userId, fx.companyId],
      );
      const opened = await openSocialOrder(fx, { channel: "whatsapp", sender: "201055500001" });
      const attached = await client.query(
        `select public.restaurant_social_attach_customer($1, $2) as result`,
        [opened.conversationId, opened.order.id],
      );
      assert.equal(attached.rows[0].result.customerId, existing.rows[0].id);
      assert.equal(attached.rows[0].result.created, false);
      const count = await client.query(`select count(*)::int as n from public.customers where company_id = $1`, [fx.companyId]);
      assert.equal(count.rows[0].n, 1);

      await client.query(
        `insert into public.customers (user_id, company_id, name, phone, phone_national, status)
         values ($1, $2, 'Twin A', '201066600002', '201066600002', 'active')`,
        [fx.userId, fx.companyId],
      );
      await client.query(
        `insert into public.customers (user_id, company_id, name, phone_national, status)
         values ($1, $2, 'Twin B', '201066600002', 'active')`,
        [fx.userId, fx.companyId],
      );
      const ambiguous = await openSocialOrder(fx, { channel: "whatsapp", sender: "201066600002" });
      const refused = await client.query(
        `select public.restaurant_social_attach_customer($1, $2) as result`,
        [ambiguous.conversationId, ambiguous.order.id],
      );
      assert.equal(refused.rows[0].result.linked, false);
      assert.equal(refused.rows[0].result.reason, "ambiguous_channel_identity");
      const still = await client.query(`select customer_id from public.restaurant_orders where id = $1`, [ambiguous.order.id]);
      assert.equal(still.rows[0].customer_id, null);
    });
  });

  it("reuses a Messenger identity across a later order and stores the channel identity", async () => {
    await inTx(async () => {
      const fx = await seedCompany("messenger");
      const first = await openSocialOrder(fx, { channel: "messenger", sender: "psid-phase4-1", companyChannelId: fx.messengerChannelId });
      const created = await client.query(
        `select public.restaurant_social_attach_customer($1, $2) as result`,
        [first.conversationId, first.order.id],
      );
      assert.equal(created.rows[0].result.created, true);
      const identity = await client.query(
        `select customer_id from public.customer_channel_identities
         where company_id = $1 and channel_key = 'messenger' and external_id = 'psid-phase4-1'`,
        [fx.companyId],
      );
      assert.equal(identity.rows[0].customer_id, created.rows[0].result.customerId);

      const second = await openSocialOrder(fx, { channel: "messenger", sender: "psid-phase4-1", companyChannelId: fx.messengerChannelId });
      const reused = await client.query(
        `select public.restaurant_social_attach_customer($1, $2) as result`,
        [second.conversationId, second.order.id],
      );
      assert.equal(reused.rows[0].result.customerId, created.rows[0].result.customerId);
      assert.equal(reused.rows[0].result.created, false);
      const count = await client.query(`select count(*)::int as n from public.customers where company_id = $1`, [fx.companyId]);
      assert.equal(count.rows[0].n, 1);
    });
  });

  it("creates a website customer without matching an unverified phone", async () => {
    await inTx(async () => {
      const fx = await seedCompany("website");
      const existing = await client.query(
        `insert into public.customers (user_id, company_id, name, phone, status)
         values ($1, $2, 'Known phone', '01012345678', 'active') returning id`,
        [fx.userId, fx.companyId],
      );
      const order = await client.query(
        `insert into public.restaurant_orders (
           company_id, branch_id, order_number, guest_contact, source_channel, fulfillment_method,
           currency, subtotal, delivery_fee, tax_amount, total, pricing_breakdown, status,
           payment_status, fulfillment_status, idempotency_key
         ) values (
           $1, $2, $3, '{"name":"Site guest","phone":"01012345678"}'::jsonb, 'website', 'pickup',
           'EGP', 40, 0, 0, 40, '{}'::jsonb, 'pending', 'cod_pending', 'pending', $4
         ) returning id`,
        [fx.companyId, fx.branchA, `R-WEB-${randomUUID().slice(0, 8)}`, `web-${randomUUID()}`],
      );
      const attached = await client.query(`select public.restaurant_website_attach_customer($1) as result`, [order.rows[0].id]);
      assert.equal(attached.rows[0].result.linked, true);
      assert.notEqual(attached.rows[0].result.customerId, existing.rows[0].id);
      const created = await client.query(`select phone, phone_e164, source from public.customers where id = $1`, [attached.rows[0].result.customerId]);
      assert.equal(created.rows[0].phone, null);
      assert.equal(created.rows[0].source, "website");
      const attempt = await client.query(
        `select status, customer_id from public.restaurant_crm_attach_attempts where order_id = $1`,
        [order.rows[0].id],
      );
      assert.equal(attempt.rows[0].status, "linked");
      assert.equal(attempt.rows[0].customer_id, attached.rows[0].result.customerId);
    });
  });

  it("records a failed website attach and retries it once without duplicating the customer", async () => {
    await inTx(async () => {
      const fx = await seedCompany("retry");
      const order = await client.query(
        `insert into public.restaurant_orders (
           company_id, branch_id, order_number, guest_contact, source_channel, fulfillment_method,
           currency, subtotal, delivery_fee, tax_amount, total, pricing_breakdown, status,
           payment_status, fulfillment_status, idempotency_key
         ) values (
           $1, $2, $3, '{"name":"Retry guest","phone":"01055550000"}'::jsonb, 'website', 'pickup',
           'EGP', 40, 0, 0, 40, '{}'::jsonb, 'pending', 'cod_pending', 'pending', $4
         ) returning id, total, customer_id`,
        [fx.companyId, fx.branchA, `R-WEB-${randomUUID().slice(0, 8)}`, `web-${randomUUID()}`],
      );
      await client.query(`
        create or replace function pg_temp.fail_website_customer() returns trigger
        language plpgsql as $$
        begin
          raise exception 'forced_crm_unavailable';
        end;
        $$
      `);
      await client.query(`
        create trigger trg_phase4_fail_website_customer
        before insert on public.customers
        for each row execute function pg_temp.fail_website_customer()
      `);
      const failed = await client.query(`select public.restaurant_website_attach_customer($1) as result`, [order.rows[0].id]);
      assert.equal(failed.rows[0].result.linked, false);
      assert.equal(failed.rows[0].result.reason, "attach_failed");
      const pending = await client.query(
        `select status, last_reason, customer_id from public.restaurant_crm_attach_attempts where order_id = $1`,
        [order.rows[0].id],
      );
      assert.equal(pending.rows[0].status, "failed");
      assert.equal(pending.rows[0].last_reason, "attach_failed");
      const stillOpen = await client.query(`select customer_id, total from public.restaurant_orders where id = $1`, [order.rows[0].id]);
      assert.equal(stillOpen.rows[0].customer_id, null);
      assert.equal(Number(stillOpen.rows[0].total), 40);

      await asUser(fx.userId, async () => {
        const listed = await client.query(`select public.restaurant_crm_unlinked_order_list(25, 0) as result`);
        const ids = listed.rows[0].result.rows.map((row) => row.id);
        assert.ok(ids.includes(order.rows[0].id));
      });

      await client.query(`drop trigger trg_phase4_fail_website_customer on public.customers`);
      await client.query(`update public.restaurant_crm_attach_attempts set next_retry_at = now() where order_id = $1`, [order.rows[0].id]);
      const tick = await client.query(`select public.restaurant_crm_attach_retry_tick(10) as result`);
      assert.equal(tick.rows[0].result.linked, 1);
      const linked = await client.query(`select customer_id from public.restaurant_orders where id = $1`, [order.rows[0].id]);
      assert.ok(linked.rows[0].customer_id);
      const again = await client.query(`select public.restaurant_website_attach_customer($1) as result`, [order.rows[0].id]);
      assert.equal(again.rows[0].result.customerId, linked.rows[0].customer_id);
      assert.equal(again.rows[0].result.created, false);
      const customers = await client.query(`select count(*)::int as n from public.customers where company_id = $1`, [fx.companyId]);
      assert.equal(customers.rows[0].n, 1);
      const attempt = await client.query(`select status from public.restaurant_crm_attach_attempts where order_id = $1`, [order.rows[0].id]);
      assert.equal(attempt.rows[0].status, "linked");
    });
  });

  it("shows linked orders on the customer profile and scopes CRM list and detail", async () => {
    await inTx(async () => {
      const fx = await seedCompany("scope");
      const other = await seedCompany("other");
      const customer = await client.query(
        `insert into public.customers (user_id, company_id, name, phone, status)
         values ($1, $2, 'Profile customer', '201077700003', 'active') returning id`,
        [fx.userId, fx.companyId],
      );
      const visible = await openSocialOrder(fx, {
        channel: "whatsapp",
        sender: "201077700003",
        customerId: customer.rows[0].id,
        orderCustomerId: customer.rows[0].id,
        branchId: fx.branchA,
      });
      const hiddenBranch = await openSocialOrder(fx, {
        channel: "whatsapp",
        sender: "201077700003",
        customerId: customer.rows[0].id,
        orderCustomerId: customer.rows[0].id,
        branchId: fx.branchB,
        fulfillment: "delivery",
      });
      const foreign = await openSocialOrder(other, { channel: "whatsapp", sender: "201088800004" });

      const restrictedEmail = `phase4-branch-${randomUUID()}@example.test`;
      const restrictedId = await insertAuthUser(restrictedEmail);
      await attachProfile(restrictedId, fx.companyId, restrictedEmail);
      await grantPermissions(restrictedId, fx.companyId, ["restaurant.orders.view"]);
      await client.query(
        `insert into public.user_branch_assignments (company_id, user_id, branch_id) values ($1, $2, $3)`,
        [fx.companyId, restrictedId, fx.branchA],
      );

      await asUser(fx.userId, async () => {
        const profile = await client.query(`select public.restaurant_customer_orders($1) as rows`, [customer.rows[0].id]);
        const rows = profile.rows[0].rows;
        assert.equal(rows.length, 2);
        assert.equal(rows[0].currency.trim(), "EGP");
        assert.ok(rows.some((row) => row.id === visible.order.id && row.source_channel === "whatsapp"));
        const listed = await client.query(`select public.restaurant_crm_order_list(null, null, null, null, null, null, null, null, 25, 0) as result`);
        const ids = listed.rows[0].result.rows.map((row) => row.id);
        assert.ok(ids.includes(visible.order.id));
        assert.equal(ids.includes(foreign.order.id), false);
        const unlinked = await client.query(
          `select public.restaurant_crm_order_list(null, null, null, null, null, null, null, null, 25, 0, true) as result`,
        );
        const unlinkedIds = unlinked.rows[0].result.rows.map((row) => row.id);
        assert.equal(unlinkedIds.includes(visible.order.id), false);
        assert.ok(unlinked.rows[0].result.rows.every((row) => row.customer_id == null && row.unlinked === true));
        const detail = await client.query(`select public.restaurant_crm_order_get($1) as result`, [visible.order.id]);
        assert.equal(Number(detail.rows[0].result.order.total), 80);
        assert.equal(detail.rows[0].result.items[0].product_name, "House Burger");
        await expectError(
          () => client.query(`select public.restaurant_crm_order_get($1)`, [foreign.order.id]),
          /order_not_found/,
        );
      });

      await asUser(restrictedId, async () => {
        const listed = await client.query(`select public.restaurant_crm_order_list(null, null, null, null, null, null, null, null, 25, 0) as result`);
        const ids = listed.rows[0].result.rows.map((row) => row.id);
        assert.ok(ids.includes(visible.order.id));
        assert.equal(ids.includes(hiddenBranch.order.id), false);
        await expectError(
          () => client.query(`select public.restaurant_crm_order_get($1)`, [hiddenBranch.order.id]),
          /order_not_found/,
        );
      });

      await asUser(other.userId, async () => {
        await expectError(
          () => client.query(`select public.restaurant_customer_orders($1)`, [customer.rows[0].id]),
          /customer_not_found/,
        );
        await expectError(
          () => client.query(`select public.restaurant_crm_order_get($1)`, [visible.order.id]),
          /order_not_found/,
        );
      });
    });
  });
});
