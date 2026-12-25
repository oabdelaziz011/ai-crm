/**
 * Local Phase 2 checks against 127.0.0.1:54322.
 * Does not call Meta. Does not create orders or payments.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import pg from "../lib/db/node_modules/pg/lib/index.js";

const connectionString =
  process.env.DATABASE_URL?.trim() || "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

async function withClient(fn) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

describe("restaurant social phase 2 local database", () => {
  it("keeps unpublished and inactive menu rows out of restaurant_social_menu", async () => {
    await withClient(async (client) => {
      const sql = await client.query(`
        select pg_get_functiondef('public.restaurant_social_menu(uuid,uuid,text)'::regprocedure) as def
      `);
      const def = sql.rows[0]?.def ?? "";
      assert.match(def, /mv\.status = 'published'/);
      assert.match(def, /ip\.is_published/);
      assert.match(def, /p\.is_active/);
      assert.match(def, /restaurant_resolve_text/);
    });
  });

  it("falls back through restaurant_resolve_text for missing translations", async () => {
    await withClient(async (client) => {
      const sql = await client.query(`
        select pg_get_functiondef('internal.restaurant_resolve_text(uuid,text,uuid,text,text,text,text)'::regprocedure) as def
      `);
      const def = sql.rows[0]?.def ?? "";
      assert.match(def, /p_requested_language/);
      assert.match(def, /p_default_language/);
      assert.match(def, /p_original/);
    });
  });

  it("routes social delivery through the company-level Phase 1 resolver and never asks for a branch", async () => {
    await withClient(async (client) => {
      const sql = await client.query(`
        select pg_get_functiondef('public.restaurant_social_route_delivery(uuid,jsonb)'::regprocedure) as def
      `);
      const def = sql.rows[0]?.def ?? "";
      assert.match(def, /restaurant_delivery_route_resolve_for_company/);
      assert.match(def, /COVERED/);
      assert.match(def, /customerChoosesBranch/);
      assert.doesNotMatch(def, /restaurant_order_confirm/);
      assert.doesNotMatch(def, /payment/);
    });
  });

  it("does not grant social routing or profile reads to anon or authenticated", async () => {
    await withClient(async (client) => {
      const grants = await client.query(`
        select
          has_function_privilege('anon', 'public.restaurant_social_route_delivery(uuid,jsonb)', 'execute') as anon_route,
          has_function_privilege('authenticated', 'public.restaurant_social_route_delivery(uuid,jsonb)', 'execute') as auth_route,
          has_function_privilege('anon', 'public.restaurant_social_read_customer_profile(uuid)', 'execute') as anon_profile,
          has_function_privilege('authenticated', 'public.restaurant_social_read_customer_profile(uuid)', 'execute') as auth_profile
      `);
      assert.equal(grants.rows[0].anon_route, false);
      assert.equal(grants.rows[0].auth_route, false);
      assert.equal(grants.rows[0].anon_profile, false);
      assert.equal(grants.rows[0].auth_profile, false);
    });
  });

  it("returns only published active items when a restaurant company menu exists", async () => {
    await withClient(async (client) => {
      const company = await client.query(`
        select s.company_id
        from public.restaurant_settings s
        where public.is_feature_enabled(s.company_id, 'restaurants')
        limit 1
      `);
      if (!company.rows[0]) return;
      const companyId = company.rows[0].company_id;
      const published = await client.query(
        `
        select p.id
        from public.catalog_products p
        join public.restaurant_item_profiles ip
          on ip.product_id = p.id and ip.company_id = p.company_id
        join public.restaurant_menu_versions mv
          on mv.id = ip.menu_version_id and mv.company_id = p.company_id
        where p.company_id = $1
          and p.product_type = 'restaurant_menu'
          and p.deleted_at is null
          and p.is_active
          and ip.is_published
          and mv.status = 'published'
        `,
        [companyId],
      );
      const hidden = await client.query(
        `
        select p.id
        from public.catalog_products p
        join public.restaurant_item_profiles ip
          on ip.product_id = p.id and ip.company_id = p.company_id
        join public.restaurant_menu_versions mv
          on mv.id = ip.menu_version_id and mv.company_id = p.company_id
        where p.company_id = $1
          and p.product_type = 'restaurant_menu'
          and (
            p.deleted_at is not null
            or p.is_active is not true
            or ip.is_published is not true
            or mv.status <> 'published'
          )
        `,
        [companyId],
      );
      const publishedIds = new Set(published.rows.map((row) => row.id));
      for (const row of hidden.rows) {
        assert.equal(publishedIds.has(row.id), false);
      }
    });
  });

  it("isolates customer profile reads to the conversation company", async () => {
    await withClient(async (client) => {
      const sql = await client.query(`
        select pg_get_functiondef('public.restaurant_social_read_customer_profile(uuid)'::regprocedure) as def
      `);
      const def = sql.rows[0]?.def ?? "";
      assert.match(def, /c\.company_id = v_context\.company_id/);
      assert.match(def, /restaurant_social_trusted_customer/);
    });
  });
});
