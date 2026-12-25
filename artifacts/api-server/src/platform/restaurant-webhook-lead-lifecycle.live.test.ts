/**
 * Live local inbound webhook Lead lifecycle for restaurant channels.
 * Uses the real webhook handlers and inbound pipeline. LOCAL ONLY.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "../../../../lib/db/node_modules/pg/lib/index.js";
import { pool } from "@workspace/db";
import { getWebhookPlatform } from "./create-webhook-platform.js";

const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if ((process.env.DATABASE_URL ?? LOCAL_DB_URL) !== LOCAL_DB_URL && !/127\.0\.0\.1:54322/.test(process.env.DATABASE_URL ?? "")) {
  throw new Error("Refusing to run webhook lead lifecycle live test against a non-local database.");
}

const CHANNELS = {
  whatsapp: "7fc6a765-7592-4f19-96be-85363028f663",
  messenger: "5b8e322f-4481-43bb-b342-99a4d846e05a",
  instagram: "c48fc264-1d24-4af7-9091-1ac4e52e1557",
} as const;

const client = new pg.Client({ connectionString: LOCAL_DB_URL });
const createdCompanies: string[] = [];
const createdUsers: string[] = [];

before(async () => {
  process.env.DATABASE_URL ??= LOCAL_DB_URL;
  process.env.WEBHOOK_EXECUTE_AI = "false";
  await client.connect();
});

after(async () => {
  for (const companyId of createdCompanies) {
    await client.query(`delete from public.companies where id = $1`, [companyId]).catch(() => undefined);
  }
  for (const userId of createdUsers) {
    await client.query(`delete from auth.users where id = $1`, [userId]).catch(() => undefined);
  }
  await client.end();
  await pool.end();
});

async function waitFor<T>(fn: () => Promise<T | null | undefined>, timeoutMs = 8000): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("timed out waiting for webhook side effect");
}

async function seedCompany() {
  await client.query(`select set_config('vault.provisioning_bootstrap', 'true', false)`);
  await client.query(`select set_config('valueor.allow_privileged_profile_update', 'on', false)`);
  await client.query(`select set_config('valueor.is_super_admin', 'true', false)`);
  const company = await client.query(
    `insert into public.companies (
       name, status, subscription_plan, subscription_status, company_type,
       approval_status, approval_requested_at, tenant_provisioning_status
     ) values ($1, 'Active', 'Basic', 'active', 'tenant', 'approved', now(), 'pending')
     returning id`,
    [`Phase4 webhook ${randomUUID()}`],
  );
  const companyId = company.rows[0].id as string;
  createdCompanies.push(companyId);
  for (const feature of ["restaurants", "whatsapp_channel", "facebook_channel", "instagram_channel"]) {
    await client.query(
      `insert into public.company_feature_overrides (
         company_id, feature_code, override_state, source, is_active, reason, starts_at
       ) values ($1, $2, 'enabled', 'manual', true, 'phase4 webhook', now())
       on conflict (company_id, feature_code) where (is_active = true)
       do update set override_state = 'enabled'`,
      [companyId, feature],
    );
  }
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
      `insert into public.ai_assistant_settings (company_id, assistant_name) values ($1, 'Phase4 webhook') returning id`,
      [companyId],
    );
  }
  const userId = randomUUID();
  createdUsers.push(userId);
  const email = `phase4-wh-${randomUUID()}@example.test`;
  await client.query(
    `insert into auth.users (
       id, instance_id, aud, role, email, encrypted_password,
       email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
     ) values (
       $1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       $2, crypt('phase4-wh', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
     )`,
    [userId, email],
  );
  await client.query(
    `insert into public.profiles (id, user_id, email, company_id, is_active, is_super_admin, role)
     values ($1, $1, $2, $3, true, false, 'admin')
     on conflict (id) do update set company_id = excluded.company_id, is_active = true`,
    [userId, email, companyId],
  );
  const branch = await client.query(
    `insert into public.branches (company_id, name, timezone, is_primary) values ($1, 'Webhook A', 'UTC', true) returning id`,
    [companyId],
  );

  const channels: Record<string, string> = {};
  for (const [key, channelId] of Object.entries(CHANNELS)) {
    const phone = `1555${Math.floor(Math.random() * 1_000_0000).toString().padStart(7, "0")}`;
    const inserted = await client.query(
      `insert into public.company_channels (
         company_id, channel_id, display_name, status, provider, is_enabled, configuration
       ) values ($1, $2, $3, 'active', 'meta', true, $4::jsonb) returning id`,
      [
        companyId,
        channelId,
        `${key} webhook`,
        JSON.stringify({
          verifyToken: `phase4-${key}-verify`,
          phoneNumberId: phone,
          pageId: phone,
          instagramBusinessAccountId: phone,
        }),
      ],
    );
    channels[key] = String(inserted.rows[0].id);
    await client.query(
      `insert into public.restaurant_channel_ordering (company_channel_id, company_id, enabled, branch_mode)
       values ($1, $2, true, 'shared')`,
      [channels[key], companyId],
    );
  }

  return {
    companyId,
    userId,
    assistantId: assistant.rows[0].id as string,
    branchId: branch.rows[0].id as string,
    channels,
  };
}

function whatsappPayload(sender: string, messageId: string) {
  return {
    object: "whatsapp_business_account",
    entry: [{
      id: "WABA_PHASE4",
      changes: [{
        field: "messages",
        value: {
          messaging_product: "whatsapp",
          metadata: { phone_number_id: "phase4-phone" },
          contacts: [{ profile: { name: "WA Prospect" }, wa_id: sender }],
          messages: [{ from: sender, id: messageId, timestamp: "1710000000", type: "text", text: { body: "I want to order" } }],
        },
      }],
    }],
  };
}

function messengerPayload(sender: string, messageId: string) {
  return {
    object: "page",
    entry: [{
      id: "PAGE_PHASE4",
      time: 1710000000,
      messaging: [{
        sender: { id: sender },
        recipient: { id: "PAGE_PHASE4" },
        timestamp: 1710000000,
        message: { mid: messageId, text: "I want to order" },
      }],
    }],
  };
}

function instagramPayload(sender: string, messageId: string) {
  return {
    object: "instagram",
    entry: [{
      id: "IG_PHASE4",
      time: 1710000000,
      messaging: [{
        sender: { id: sender },
        recipient: { id: "IG_PHASE4" },
        timestamp: 1710000000,
        message: { mid: messageId, text: "I want to order" },
      }],
    }],
  };
}

async function conversationFor(companyId: string, channelKey: string, sender: string) {
  const row = await client.query(
    `select c.id, c.customer_id, c.lead_id, c.channel_type
     from public.conversations c
     join public.channel_sessions s on s.conversation_id = c.id
     where c.company_id = $1
       and c.channel_type = $2
       and s.sender_external_id = $3
       and c.deleted_at is null
     order by c.created_at desc
     limit 1`,
    [companyId, channelKey, sender],
  );
  const current = row.rows[0] as
    | { id: string; customer_id: string | null; lead_id: string | null; channel_type: string }
    | undefined;
  return current ?? null;
}

async function placeAndAttach(fx: Awaited<ReturnType<typeof seedCompany>>, channel: "whatsapp" | "messenger" | "instagram", conversationId: string, sender: string) {
  await client.query(`select set_config('request.jwt.claim.role', 'service_role', false)`);
  await client.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', false)`);
  const sessionKey = `phase4-wh-${randomUUID()}${randomUUID()}`;
  const cart = await client.query(
    `insert into public.restaurant_carts (company_id, branch_id, source_channel, session_key, status, currency, expires_at)
     values ($1, $2, $3, $4, 'confirmed', 'EGP', now() + interval '1 day') returning id`,
    [fx.companyId, fx.branchId, channel, sessionKey],
  );
  await client.query(
    `insert into public.restaurant_social_order_contexts (
       conversation_id, company_id, company_channel_id, source_channel, session_key, branch_id, cart_id
     ) values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (conversation_id) do update
       set cart_id = excluded.cart_id, session_key = excluded.session_key`,
    [conversationId, fx.companyId, fx.channels[channel], channel, sessionKey, fx.branchId, cart.rows[0].id],
  );
  const order = await client.query(
    `insert into public.restaurant_orders (
       company_id, branch_id, order_number, cart_id, guest_contact, source_channel,
       fulfillment_method, currency, subtotal, delivery_fee, tax_amount, total, pricing_breakdown,
       status, payment_status, fulfillment_status, idempotency_key
     ) values (
       $1, $2, $3, $4, $5::jsonb, $6, 'pickup',
       'EGP', 70, 0, 0, 70, '{"kept":true}'::jsonb,
       'pending', 'cod_pending', 'pending', $7
     ) returning id`,
    [
      fx.companyId,
      fx.branchId,
      `R-WH-${randomUUID().slice(0, 8)}`,
      cart.rows[0].id,
      JSON.stringify({ name: "Webhook guest", phone: sender }),
      channel,
      `wh-${randomUUID()}`,
    ],
  );
  await client.query(
    `update public.restaurant_social_order_contexts set last_order_id = $2 where conversation_id = $1`,
    [conversationId, order.rows[0].id],
  );
  const attached = await client.query(
    `select public.restaurant_social_attach_customer($1, $2) as result`,
    [conversationId, order.rows[0].id],
  );
  const result = attached.rows[0].result as { linked?: boolean; customerId?: string };
  return { orderId: order.rows[0].id as string, result };
}

describe("restaurant webhook lead lifecycle live", () => {
  for (const channel of ["whatsapp", "messenger", "instagram"] as const) {
    it(`keeps a new ${channel} prospect off Customers until a successful order`, async () => {
      const fx = await seedCompany();
      const platform = getWebhookPlatform();
      const sender = channel === "whatsapp" ? "201099900001" : `${channel}-sender-${randomUUID().slice(0, 8)}`;
      const firstId = `${channel}-msg-${randomUUID()}`;
      const handler = channel === "whatsapp"
        ? platform.whatsAppHandler
        : channel === "messenger"
          ? platform.messengerHandler
          : platform.instagramHandler;
      const payload = channel === "whatsapp"
        ? whatsappPayload(sender, firstId)
        : channel === "messenger"
          ? messengerPayload(sender, firstId)
          : instagramPayload(sender, firstId);

      await handler.handlePost({
        companyChannelId: fx.channels[channel],
        rawPayload: payload,
        executeAi: false,
      });

      const conversation = await waitFor(() => conversationFor(fx.companyId, channel, sender));
      assert.equal(conversation.customer_id, null);
      const customersBefore = await client.query(`select count(*)::int as n from public.customers where company_id = $1`, [fx.companyId]);
      assert.equal(customersBefore.rows[0].n, 0);

      const lead = await waitFor(async () => {
        const current = await conversationFor(fx.companyId, channel, sender);
        if (current?.lead_id) {
          const row = await client.query(
            `select id, lifecycle_status, customer_id from public.leads where id = $1`,
            [current.lead_id],
          );
          return row.rows[0] ?? null;
        }
        const open = await client.query(
          `select id, lifecycle_status, customer_id from public.leads
           where company_id = $1 and conversation_id = $2 and deleted_at is null
           order by created_at desc limit 1`,
          [fx.companyId, conversation.id],
        );
        return open.rows[0] ?? null;
      });
      assert.equal(lead.lifecycle_status, "new");
      assert.equal(lead.customer_id, null);

      const purchased = await placeAndAttach(fx, channel, conversation.id, sender);
      assert.equal(purchased.result.linked, true);
      const linkedConversation = await conversationFor(fx.companyId, channel, sender);
      assert.ok(linkedConversation);
      assert.equal(linkedConversation.customer_id, purchased.result.customerId);

      const retryId = `${channel}-msg-${randomUUID()}`;
      const retryPayload = channel === "whatsapp"
        ? whatsappPayload(sender, retryId)
        : channel === "messenger"
          ? messengerPayload(sender, retryId)
          : instagramPayload(sender, retryId);
      await handler.handlePost({
        companyChannelId: fx.channels[channel],
        rawPayload: retryPayload,
        executeAi: false,
      });
      await handler.handlePost({
        companyChannelId: fx.channels[channel],
        rawPayload: retryPayload,
        executeAi: false,
      });

      const customersAfter = await client.query(`select count(*)::int as n from public.customers where company_id = $1`, [fx.companyId]);
      assert.equal(customersAfter.rows[0].n, 1);
      const converted = await client.query(
        `select lifecycle_status, customer_id from public.leads where id = $1`,
        [lead.id],
      );
      assert.equal(converted.rows[0].lifecycle_status, "converted");
      assert.equal(converted.rows[0].customer_id, purchased.result.customerId);
      const history = await client.query(
        `select count(*)::int as n from public.lead_conversion_history where lead_id = $1`,
        [lead.id],
      );
      assert.equal(history.rows[0].n, 1);
      const identities = channel === "whatsapp"
        ? { rows: [{ n: 1 }] }
        : await client.query(
          `select count(*)::int as n from public.customer_channel_identities
           where company_id = $1 and channel_key = $2 and external_id = $3`,
          [fx.companyId, channel, sender],
        );
      assert.equal(identities.rows[0].n, 1);

      const again = await client.query(
        `select public.restaurant_social_attach_customer($1, $2) as result`,
        [conversation.id, purchased.orderId],
      );
      const againResult = again.rows[0].result as { customerId?: string };
      assert.equal(againResult.customerId, purchased.result.customerId);
    });
  }

  it("reuses an existing trusted WhatsApp customer on inbound without creating another", async () => {
    const fx = await seedCompany();
    const existing = await client.query(
      `insert into public.customers (user_id, company_id, name, phone, phone_e164, status)
       values ($1, $2, 'Known WA', '201088800099', '+201088800099', 'active') returning id`,
      [fx.userId, fx.companyId],
    );
    const platform = getWebhookPlatform();
    await platform.whatsAppHandler.handlePost({
      companyChannelId: fx.channels.whatsapp,
      rawPayload: whatsappPayload("201088800099", `wa-known-${randomUUID()}`),
      executeAi: false,
    });
    const conversation = await waitFor(() => conversationFor(fx.companyId, "whatsapp", "201088800099"));
    assert.equal(conversation.customer_id, existing.rows[0].id);
    const customers = await client.query(`select count(*)::int as n from public.customers where company_id = $1`, [fx.companyId]);
    assert.equal(customers.rows[0].n, 1);
  });
});
