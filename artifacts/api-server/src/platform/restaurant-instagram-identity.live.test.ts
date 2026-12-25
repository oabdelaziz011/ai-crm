/**
 * Live local Instagram identity checks against the real webhook identity port.
 * LOCAL ONLY. Fixtures are removed after the test.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "../../../../lib/db/node_modules/pg/lib/index.js";
import { pool } from "@workspace/db";
import { createServiceDataClient } from "./service-data-client.js";
import { createWebhookChannelCustomerIdentityPort } from "./webhook-channel-customer-identity-port.js";

const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if ((process.env.DATABASE_URL ?? LOCAL_DB_URL) !== LOCAL_DB_URL && !/127\.0\.0\.1:54322/.test(process.env.DATABASE_URL ?? "")) {
  throw new Error("Refusing to run Instagram identity live test against a non-local database.");
}

const INSTAGRAM_CHANNEL = "c48fc264-1d24-4af7-9091-1ac4e52e1557";
const client = new pg.Client({ connectionString: LOCAL_DB_URL });
const createdCompanies: string[] = [];
const createdUsers: string[] = [];

before(async () => {
  process.env.DATABASE_URL ??= LOCAL_DB_URL;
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

async function seedCompany(label: string) {
  await client.query(`select set_config('vault.provisioning_bootstrap', 'true', false)`);
  await client.query(`select set_config('valueor.is_super_admin', 'true', false)`);
  const company = await client.query(
    `insert into public.companies (
       name, status, subscription_plan, subscription_status, company_type,
       approval_status, approval_requested_at, tenant_provisioning_status
     ) values ($1, 'Active', 'Basic', 'active', 'tenant', 'approved', now(), 'pending')
     returning id`,
    [`Phase4 IG port ${label} ${randomUUID()}`],
  );
  const companyId = company.rows[0].id as string;
  createdCompanies.push(companyId);
  await client.query(
    `insert into public.company_feature_overrides (
       company_id, feature_code, override_state, source, is_active, reason, starts_at
     ) values
       ($1, 'restaurants', 'enabled', 'manual', true, 'phase4 ig port', now()),
       ($1, 'instagram_channel', 'enabled', 'manual', true, 'phase4 ig port', now())
     on conflict (company_id, feature_code) where (is_active = true)
     do update set override_state = 'enabled'`,
    [companyId],
  );
  await client.query(`update public.company_resource_limits set max_branches = 10 where company_id = $1`, [companyId]);
  const userId = randomUUID();
  createdUsers.push(userId);
  const email = `phase4-ig-port-${randomUUID()}@example.test`;
  await client.query(
    `insert into auth.users (
       id, instance_id, aud, role, email, encrypted_password,
       email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
     ) values (
       $1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       $2, crypt('phase4-ig-port', gen_salt('bf')), now(),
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
  const channel = await client.query(
    `insert into public.company_channels (company_id, channel_id, display_name, status, provider, is_enabled)
     values ($1, $2, $3, 'active', 'meta', true) returning id`,
    [companyId, INSTAGRAM_CHANNEL, `IG port ${label}`],
  );
  await client.query(
    `insert into public.restaurant_channel_ordering (company_channel_id, company_id, enabled, branch_mode)
     values ($1, $2, true, 'shared')`,
    [channel.rows[0].id, companyId],
  );
  return { companyId, userId, channelId: channel.rows[0].id as string };
}

describe("restaurant Instagram identity port live", () => {
  it("does not create a customer for an unknown IGSID before purchase", async () => {
    const fx = await seedCompany("unknown");
    const port = createWebhookChannelCustomerIdentityPort(createServiceDataClient());
    const resolved = await port.resolveTrustedCustomer({
      companyId: fx.companyId,
      channelKey: "instagram",
      senderExternalId: "igsid-port-unknown",
      companyChannelId: fx.channelId,
    });
    assert.equal(resolved.status, "unknown");
    assert.equal(resolved.customerId, null);
    const customers = await client.query(`select count(*)::int as n from public.customers where company_id = $1`, [fx.companyId]);
    assert.equal(customers.rows[0].n, 0);
  });

  it("reuses a trusted IGSID and rejects the same IGSID in another company", async () => {
    const home = await seedCompany("home");
    const other = await seedCompany("other");
    const customer = await client.query(
      `insert into public.customers (user_id, company_id, name, status)
       values ($1, $2, 'Trusted IG', 'active') returning id`,
      [home.userId, home.companyId],
    );
    await client.query(
      `insert into public.customer_channel_identities (company_id, customer_id, channel_key, external_id)
       values ($1, $2, 'instagram', 'igsid-port-known')`,
      [home.companyId, customer.rows[0].id],
    );
    const port = createWebhookChannelCustomerIdentityPort(createServiceDataClient());
    const known = await port.resolveTrustedCustomer({
      companyId: home.companyId,
      channelKey: "instagram",
      senderExternalId: "igsid-port-known",
      companyChannelId: home.channelId,
    });
    assert.equal(known.status, "known");
    assert.equal(known.customerId, customer.rows[0].id);

    const foreign = await port.resolveTrustedCustomer({
      companyId: other.companyId,
      channelKey: "instagram",
      senderExternalId: "igsid-port-known",
      companyChannelId: other.channelId,
    });
    assert.equal(foreign.status, "unknown");
    assert.equal(foreign.customerId, null);
    const otherCustomers = await client.query(`select count(*)::int as n from public.customers where company_id = $1`, [other.companyId]);
    assert.equal(otherCustomers.rows[0].n, 0);
  });

  it("reports duplicate IGSID rows as ambiguous", async () => {
    const fx = await seedCompany("dup");
    const first = await client.query(
      `insert into public.customers (user_id, company_id, name, status) values ($1, $2, 'Dup A', 'active') returning id`,
      [fx.userId, fx.companyId],
    );
    const second = await client.query(
      `insert into public.customers (user_id, company_id, name, status) values ($1, $2, 'Dup B', 'active') returning id`,
      [fx.userId, fx.companyId],
    );
    await client.query(`drop index if exists public.idx_customer_channel_identities_unique`);
    try {
      await client.query(
        `insert into public.customer_channel_identities (company_id, customer_id, channel_key, external_id)
         values ($1, $2, 'instagram', 'igsid-port-dup'), ($1, $3, 'instagram', 'igsid-port-dup')`,
        [fx.companyId, first.rows[0].id, second.rows[0].id],
      );
      const port = createWebhookChannelCustomerIdentityPort(createServiceDataClient());
      const resolved = await port.resolveTrustedCustomer({
        companyId: fx.companyId,
        channelKey: "instagram",
        senderExternalId: "igsid-port-dup",
        companyChannelId: fx.channelId,
      });
      assert.equal(resolved.status, "ambiguous");
      assert.equal(resolved.customerId, null);
    } finally {
      await client.query(
        `delete from public.customer_channel_identities
         where company_id = $1 and external_id = 'igsid-port-dup'`,
        [fx.companyId],
      );
      await client.query(`
        create unique index if not exists idx_customer_channel_identities_unique
          on public.customer_channel_identities (company_id, channel_key, external_id)
      `);
    }
  });
});
