/**
 * Phase 4 Instagram CRM identity — live local verification.
 * LOCAL ONLY. Fixtures roll back. Uses restaurant_social_attach_customer.
 * Run: node --test scripts/restaurant-instagram-identity-live.test.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "../lib/db/node_modules/pg/lib/index.js";

const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if (LOCAL_DB_URL !== "postgresql://postgres:postgres@127.0.0.1:54322/postgres") {
  throw new Error("Refusing to run: Instagram identity live test is local-only.");
}

const INSTAGRAM_CHANNEL = "c48fc264-1d24-4af7-9091-1ac4e52e1557";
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

async function insertAuthUser(email) {
  const userId = randomUUID();
  await client.query(
    `insert into auth.users (
       id, instance_id, aud, role, email, encrypted_password,
       email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
     ) values (
       $1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       $2, crypt('phase4-ig', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
     )`,
    [userId, email],
  );
  return userId;
}

async function seedCompany(label) {
  const company = await client.query(
    `insert into public.companies (
       name, status, subscription_plan, subscription_status, company_type,
       approval_status, approval_requested_at, tenant_provisioning_status
     ) values ($1, 'Active', 'Basic', 'active', 'tenant', 'approved', now(), 'pending')
     returning id`,
    [`Phase4 IG ${label} ${randomUUID()}`],
  );
  const companyId = company.rows[0].id;
  await client.query(
    `insert into public.company_feature_overrides (
       company_id, feature_code, override_state, source, is_active, reason, starts_at
     ) values ($1, 'restaurants', 'enabled', 'manual', true, 'phase4 ig', now())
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
      `insert into public.ai_assistant_settings (company_id, assistant_name) values ($1, 'Phase4 IG') returning id`,
      [companyId],
    );
  }

  const email = `phase4-ig-${randomUUID()}@example.test`;
  const userId = await insertAuthUser(email);
  await client.query(
    `insert into public.profiles (id, user_id, email, company_id, is_active, is_super_admin, role)
     values ($1, $1, $2, $3, true, false, 'admin')
     on conflict (id) do update
       set company_id = excluded.company_id, email = excluded.email, is_active = true, is_super_admin = false`,
    [userId, email, companyId],
  );

  const branch = await client.query(
    `insert into public.branches (company_id, name, timezone, is_primary) values ($1, $2, 'UTC', true) returning id`,
    [companyId, `${label} IG`],
  );
  const channel = await client.query(
    `insert into public.company_channels (company_id, channel_id, display_name, status, provider, is_enabled)
     values ($1, $2, $3, 'active', 'meta', true) returning id`,
    [companyId, INSTAGRAM_CHANNEL, `IG ${label}`],
  );
  await client.query(
    `insert into public.restaurant_channel_ordering (company_channel_id, company_id, enabled, branch_mode)
     values ($1, $2, true, 'shared')`,
    [channel.rows[0].id, companyId],
  );

  return {
    companyId,
    userId,
    assistantId: assistant.rows[0].id,
    channelId: channel.rows[0].id,
    branchId: branch.rows[0].id,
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
    `insert into public.leads (company_id, pipeline_id, stage_id, title, contact_name, lifecycle_status)
     values ($1, $2, $3, $4, $4, 'new') returning id`,
    [fx.companyId, pipeline.rows[0].id, stage.rows[0].id, title],
  );
  return lead.rows[0];
}

async function openInstagramOrder(fx, options) {
  const conversation = await client.query(
    `insert into public.conversations (
       company_id, ai_assistant_id, channel_type, company_channel_id, customer_id, lead_id, state
     ) values ($1, $2, 'instagram', $3, $4, $5, 'idle') returning id`,
    [fx.companyId, fx.assistantId, fx.channelId, options.customerId ?? null, options.leadId ?? null],
  );
  const conversationId = conversation.rows[0].id;
  await client.query(
    `insert into public.channel_sessions (
       company_id, company_channel_id, conversation_id, channel_key, external_thread_id, sender_external_id
     ) values ($1, $2, $3, 'instagram', $4, $5)`,
    [fx.companyId, fx.channelId, conversationId, `ig-thread-${randomUUID()}`, options.sender],
  );
  const sessionKey = `phase4-ig-${randomUUID()}${randomUUID()}`;
  const cart = await client.query(
    `insert into public.restaurant_carts (company_id, branch_id, source_channel, session_key, status, currency, expires_at)
     values ($1, $2, 'instagram', $3, 'confirmed', 'EGP', now() + interval '1 day') returning id`,
    [fx.companyId, fx.branchId, sessionKey],
  );
  await client.query(
    `insert into public.restaurant_social_order_contexts (
       conversation_id, company_id, company_channel_id, source_channel, session_key, branch_id, cart_id
     ) values ($1, $2, $3, 'instagram', $4, $5, $6)`,
    [conversationId, fx.companyId, fx.channelId, sessionKey, fx.branchId, cart.rows[0].id],
  );
  const order = await client.query(
    `insert into public.restaurant_orders (
       company_id, branch_id, order_number, cart_id, customer_id, guest_contact, source_channel,
       fulfillment_method, currency, subtotal, delivery_fee, tax_amount, total, pricing_breakdown,
       status, payment_status, fulfillment_status, idempotency_key
     ) values (
       $1, $2, $3, $4, $5, '{"name":"IG guest"}'::jsonb, 'instagram', 'pickup',
       'EGP', 55, 0, 0, 55, '{"kept":true}'::jsonb,
       'pending', 'cod_pending', 'pending', $6
     ) returning id, total, currency, pricing_breakdown, customer_id`,
    [
      fx.companyId,
      fx.branchId,
      `R-IG-${randomUUID().slice(0, 8)}`,
      cart.rows[0].id,
      options.orderCustomerId ?? null,
      `ig-${randomUUID()}`,
    ],
  );
  await client.query(
    `update public.restaurant_social_order_contexts set last_order_id = $2 where conversation_id = $1`,
    [conversationId, order.rows[0].id],
  );
  return { conversationId, order: order.rows[0] };
}

describe("restaurant Instagram identity live", () => {
  it("creates a customer from the trusted IGSID on the first successful order", async () => {
    await inTx(async () => {
      const fx = await seedCompany("first");
      const before = await client.query(`select count(*)::int as n from public.customers where company_id = $1`, [fx.companyId]);
      assert.equal(before.rows[0].n, 0);
      const opened = await openInstagramOrder(fx, { sender: "igsid-phase4-first" });
      const attached = await client.query(
        `select public.restaurant_social_attach_customer($1, $2) as result`,
        [opened.conversationId, opened.order.id],
      );
      assert.equal(attached.rows[0].result.linked, true);
      assert.equal(attached.rows[0].result.created, true);
      const identity = await client.query(
        `select customer_id from public.customer_channel_identities
         where company_id = $1 and channel_key = 'instagram' and external_id = 'igsid-phase4-first'`,
        [fx.companyId],
      );
      assert.equal(identity.rows[0].customer_id, attached.rows[0].result.customerId);
      const order = await client.query(`select customer_id, total, pricing_breakdown from public.restaurant_orders where id = $1`, [opened.order.id]);
      assert.equal(order.rows[0].customer_id, attached.rows[0].result.customerId);
      assert.equal(Number(order.rows[0].total), 55);
      assert.equal(order.rows[0].pricing_breakdown.kept, true);
    });
  });

  it("reuses the same customer for a later order from the same IGSID", async () => {
    await inTx(async () => {
      const fx = await seedCompany("reuse");
      const first = await openInstagramOrder(fx, { sender: "igsid-phase4-reuse" });
      const created = await client.query(
        `select public.restaurant_social_attach_customer($1, $2) as result`,
        [first.conversationId, first.order.id],
      );
      const second = await openInstagramOrder(fx, { sender: "igsid-phase4-reuse" });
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

  it("treats duplicate IGSID records as an ambiguous identity", async () => {
    await inTx(async () => {
      const fx = await seedCompany("ambiguous");
      const first = await client.query(
        `insert into public.customers (user_id, company_id, name, status) values ($1, $2, 'IG A', 'active') returning id`,
        [fx.userId, fx.companyId],
      );
      const second = await client.query(
        `insert into public.customers (user_id, company_id, name, status) values ($1, $2, 'IG B', 'active') returning id`,
        [fx.userId, fx.companyId],
      );
      await client.query(`drop index if exists public.idx_customer_channel_identities_unique`);
      await client.query(
        `insert into public.customer_channel_identities (company_id, customer_id, channel_key, external_id)
         values ($1, $2, 'instagram', 'igsid-phase4-dup'), ($1, $3, 'instagram', 'igsid-phase4-dup')`,
        [fx.companyId, first.rows[0].id, second.rows[0].id],
      );
      const opened = await openInstagramOrder(fx, { sender: "igsid-phase4-dup" });
      const refused = await client.query(
        `select public.restaurant_social_attach_customer($1, $2) as result`,
        [opened.conversationId, opened.order.id],
      );
      assert.equal(refused.rows[0].result.linked, false);
      assert.equal(refused.rows[0].result.reason, "ambiguous_channel_identity");
      const order = await client.query(`select customer_id from public.restaurant_orders where id = $1`, [opened.order.id]);
      assert.equal(order.rows[0].customer_id, null);
    });
  });

  it("rejects cross-company Instagram identity reuse", async () => {
    await inTx(async () => {
      const home = await seedCompany("home");
      const other = await seedCompany("other");
      const first = await openInstagramOrder(home, { sender: "igsid-phase4-cross" });
      const created = await client.query(
        `select public.restaurant_social_attach_customer($1, $2) as result`,
        [first.conversationId, first.order.id],
      );
      await client.query("savepoint cross_company_order");
      let blocked = false;
      try {
        await openInstagramOrder(other, {
          sender: "igsid-phase4-cross",
          orderCustomerId: created.rows[0].result.customerId,
        });
      } catch (error) {
        blocked = /customer_forbidden/.test(String(error.message ?? error));
        await client.query("rollback to savepoint cross_company_order");
      }
      assert.equal(blocked, true);

      const clean = await openInstagramOrder(other, { sender: "igsid-phase4-cross" });
      const isolated = await client.query(
        `select public.restaurant_social_attach_customer($1, $2) as result`,
        [clean.conversationId, clean.order.id],
      );
      assert.equal(isolated.rows[0].result.linked, true);
      assert.notEqual(isolated.rows[0].result.customerId, created.rows[0].result.customerId);
      const homeIdentity = await client.query(
        `select customer_id from public.customer_channel_identities
         where company_id = $1 and channel_key = 'instagram' and external_id = 'igsid-phase4-cross'`,
        [home.companyId],
      );
      assert.equal(homeIdentity.rows[0].customer_id, created.rows[0].result.customerId);
    });
  });

  it("does not create a customer from Instagram identity before a successful purchase", async () => {
    await inTx(async () => {
      const fx = await seedCompany("prepurchase");
      const lead = await insertLead(fx, "IG prospect");
      await openInstagramOrder(fx, { sender: "igsid-phase4-lead", leadId: lead.id });
      const customers = await client.query(`select count(*)::int as n from public.customers where company_id = $1`, [fx.companyId]);
      const identities = await client.query(
        `select count(*)::int as n from public.customer_channel_identities where company_id = $1`,
        [fx.companyId],
      );
      const kept = await client.query(`select lifecycle_status, customer_id from public.leads where id = $1`, [lead.id]);
      assert.equal(customers.rows[0].n, 0);
      assert.equal(identities.rows[0].n, 0);
      assert.equal(kept.rows[0].lifecycle_status, "new");
      assert.equal(kept.rows[0].customer_id, null);
    });
  });

  it("does not duplicate CRM links or conversion history when confirmation is repeated", async () => {
    await inTx(async () => {
      const fx = await seedCompany("repeat");
      const lead = await insertLead(fx, "IG buyer");
      const opened = await openInstagramOrder(fx, { sender: "igsid-phase4-repeat", leadId: lead.id });
      const first = await client.query(
        `select public.restaurant_social_attach_customer($1, $2) as result`,
        [opened.conversationId, opened.order.id],
      );
      const second = await client.query(
        `select public.restaurant_social_attach_customer($1, $2) as result`,
        [opened.conversationId, opened.order.id],
      );
      assert.equal(first.rows[0].result.linked, true);
      assert.equal(second.rows[0].result.customerId, first.rows[0].result.customerId);
      const identities = await client.query(
        `select count(*)::int as n from public.customer_channel_identities
         where company_id = $1 and channel_key = 'instagram' and external_id = 'igsid-phase4-repeat'`,
        [fx.companyId],
      );
      const history = await client.query(
        `select count(*)::int as n from public.lead_conversion_history where lead_id = $1`,
        [lead.id],
      );
      const customers = await client.query(`select count(*)::int as n from public.customers where company_id = $1`, [fx.companyId]);
      assert.equal(identities.rows[0].n, 1);
      assert.equal(history.rows[0].n, 1);
      assert.equal(customers.rows[0].n, 1);
    });
  });
});
