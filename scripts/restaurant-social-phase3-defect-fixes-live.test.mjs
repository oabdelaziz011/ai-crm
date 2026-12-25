/**
 * Phase 3 defect-fix live local regression.
 * LOCAL ONLY. Fixtures roll back. Does not call payment providers.
 * Run: node --test scripts/restaurant-social-phase3-defect-fixes-live.test.mjs
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import pg from "../lib/db/node_modules/pg/lib/index.js";

const LOCAL_DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if (LOCAL_DB_URL !== "postgresql://postgres:postgres@127.0.0.1:54322/postgres") {
  throw new Error("Refusing to run: Phase 3 defect-fix live test is local-only.");
}

const client = new pg.Client({ connectionString: LOCAL_DB_URL });
const PIN = { latitude: 30.05, longitude: 31.23 };
const WHATSAPP_CHANNEL = "7fc6a765-7592-4f19-96be-85363028f663";

before(async () => {
  await client.connect();
});

after(async () => {
  await client.end();
});

async function inTx(fn) {
  await client.query("begin");
  try {
    await client.query(`select set_config('request.jwt.claim.role', 'service_role', true)`);
    await client.query(`select set_config('request.jwt.claims', '{"role":"service_role"}', true)`);
    await client.query(`select set_config('valueor.is_super_admin', 'true', true)`);
    return await fn();
  } finally {
    await client.query("rollback");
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

async function seedCompany(label) {
  await client.query(`select set_config('vault.provisioning_bootstrap', 'true', true)`);
  await client.query(`select set_config('valueor.allow_privileged_profile_update', 'on', true)`);
  const company = await client.query(
    `insert into public.companies (
       name, status, subscription_plan, subscription_status, company_type,
       approval_status, approval_requested_at, tenant_provisioning_status
     ) values ($1, 'Active', 'Basic', 'active', 'tenant', 'approved', now(), 'pending')
     returning id`,
    [`Phase3 fix ${label} ${randomUUID()}`],
  );
  const companyId = company.rows[0].id;
  await client.query(
    `insert into public.company_feature_overrides (
       company_id, feature_code, override_state, source, is_active, reason, starts_at
     ) values ($1, 'restaurants', 'enabled', 'manual', true, 'phase3 defect fix', now())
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
      `insert into public.ai_assistant_settings (company_id, assistant_name) values ($1, 'Phase3') returning id`,
      [companyId],
    );
  }

  const channel = await client.query(
    `insert into public.company_channels (
       company_id, channel_id, display_name, status, provider, is_enabled
     ) values ($1, $2, $3, 'active', 'meta', true)
     returning id`,
    [companyId, WHATSAPP_CHANNEL, `WA ${label}`],
  );

  const userId = randomUUID();
  await client.query(
    `insert into auth.users (
       id, instance_id, aud, role, email, encrypted_password,
       email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
     ) values (
       $1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       $2, crypt('phase3-fix', gen_salt('bf')), now(),
       '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
     )`,
    [userId, `phase3-fix-${randomUUID()}@example.test`],
  );
  const customer = await client.query(
    `insert into public.customers (user_id, company_id, name, phone, status)
     values ($1, $2, $3, '01000000000', 'active')
     returning id`,
    [userId, companyId, `Customer ${label}`],
  );

  const holding = await insertBranch(companyId, `${label} Holding`, 5);
  const serving = await insertBranch(companyId, `${label} Serving`, 1);
  const altZone = await insertZone(companyId, serving.branchId, `${label} alt`, 9, 2);
  const menu = await insertMenu(companyId, userId);

  return {
    companyId,
    assistantId: assistant.rows[0].id,
    channelId: channel.rows[0].id,
    customerId: customer.rows[0].id,
    holdingBranchId: holding.branchId,
    servingBranchId: serving.branchId,
    servingBranchName: `${label} Serving`,
    servingZoneId: serving.zoneId,
    servingFee: 15,
    altZoneId: altZone,
    altFee: 9,
    menu,
  };
}

async function insertBranch(companyId, name, priority) {
  const branch = await client.query(
    `insert into public.branches (company_id, name, timezone, status, city, country, latitude, longitude)
     values ($1, $2, 'Africa/Cairo', 'active', 'Cairo', 'EG', 30.05, 31.23)
     returning id`,
    [companyId, name],
  );
  const branchId = branch.rows[0].id;
  await client.query(
    `insert into public.restaurant_branch_settings (
       branch_id, company_id, accepting_orders, pickup_enabled, delivery_enabled,
       cod_enabled, online_payment_enabled
     ) values ($1, $2, true, true, true, true, false)`,
    [branchId, companyId],
  );
  const zoneId = await insertZone(companyId, branchId, `${name} zone`, name.includes("Serving") ? 15 : 40, priority);
  return { branchId, zoneId };
}

async function insertZone(companyId, branchId, name, fee, priority) {
  const zone = await client.query(
    `insert into public.restaurant_delivery_zones (
       company_id, branch_id, name, delivery_fee, is_active, sort_order,
       coverage_kind, coverage, coverage_priority
     ) values ($1, $2, $3, $4, true, $5, 'circle', $6::jsonb, $5)
     returning id`,
    [companyId, branchId, name, fee, priority, JSON.stringify({ lat: 30.05, lng: 31.23, radius_m: 8000 })],
  );
  return zone.rows[0].id;
}

async function insertMenu(companyId, userId) {
  const burger = await client.query(
    `insert into public.catalog_products (
       company_id, product_type, name, sku, description, base_price, currency, is_active
     ) values ($1, 'restaurant_menu', 'House Burger', $2, 'Burger', 80, 'EGP', true)
     returning id`,
    [companyId, `BG-${randomUUID().slice(0, 8)}`],
  );
  const fries = await client.query(
    `insert into public.catalog_products (
       company_id, product_type, name, sku, description, base_price, currency, is_active
     ) values ($1, 'restaurant_menu', 'Fries', $2, 'Fries', 25, 'EGP', true)
     returning id`,
    [companyId, `FR-${randomUUID().slice(0, 8)}`],
  );
  const version = await client.query(
    `insert into public.restaurant_menu_versions (
       company_id, version_number, status, label, published_at, published_by, created_by
     ) values ($1, 1, 'published', 'Live', now(), $2, $2)
     returning id`,
    [companyId, userId],
  );
  for (const productId of [burger.rows[0].id, fries.rows[0].id]) {
    await client.query(
      `insert into public.restaurant_item_profiles (
         product_id, company_id, menu_version_id, sort_order, is_published, source_language
       ) values ($1, $2, $3, 0, true, 'en')`,
      [productId, companyId, version.rows[0].id],
    );
  }
  const group = await client.query(
    `insert into public.restaurant_variant_groups (company_id, product_id, name, required, min_select, max_select)
     values ($1, $2, 'Size', true, 1, 1) returning id`,
    [companyId, burger.rows[0].id],
  );
  const variant = await client.query(
    `insert into public.restaurant_variants (company_id, group_id, name, price_delta)
     values ($1, $2, 'Large', 10) returning id`,
    [companyId, group.rows[0].id],
  );
  const modGroup = await client.query(
    `insert into public.restaurant_modifier_groups (company_id, product_id, name, min_select, max_select)
     values ($1, $2, 'Extras', 0, 2) returning id`,
    [companyId, burger.rows[0].id],
  );
  const modifier = await client.query(
    `insert into public.restaurant_modifiers (company_id, group_id, name, price)
     values ($1, $2, 'Cheese', 5) returning id`,
    [companyId, modGroup.rows[0].id],
  );
  return {
    burgerId: burger.rows[0].id,
    friesId: fries.rows[0].id,
    variantId: variant.rows[0].id,
    modifierId: modifier.rows[0].id,
  };
}

async function openConversation(fx, customerId = fx.customerId) {
  const conversation = await client.query(
    `insert into public.conversations (
       company_id, ai_assistant_id, channel_type, company_channel_id, customer_id, state
     ) values ($1, $2, 'whatsapp', $3, $4, 'idle')
     returning id`,
    [fx.companyId, fx.assistantId, fx.channelId, customerId],
  );
  const conversationId = conversation.rows[0].id;
  const sessionKey = `phase3-${randomUUID()}`;
  await client.query(
    `select public.restaurant_social_context_upsert($1, $2, $3, 'whatsapp', $4, $5, null, 'en', null, false)`,
    [conversationId, fx.companyId, fx.channelId, sessionKey, fx.holdingBranchId],
  );
  const cart = await client.query(
    `select * from public.restaurant_cart_create($1, 'whatsapp', $2, 'en')`,
    [fx.holdingBranchId, sessionKey],
  );
  await client.query(
    `select public.restaurant_social_context_upsert($1, $2, null, null, null, null, $3, null, null, false)`,
    [conversationId, fx.companyId, cart.rows[0].id],
  );
  await client.query(`update public.restaurant_carts set customer_id = $2 where id = $1`, [
    cart.rows[0].id,
    customerId,
  ]);
  return { conversationId, sessionKey, cartId: cart.rows[0].id };
}

async function addHoldingItems(fx, cartId, sessionKey) {
  await client.query(
    `select public.restaurant_cart_add_item($1, $2, 2, $3, $4::uuid[], 'no onions', 'well done', $5)`,
    [cartId, fx.menu.burgerId, fx.menu.variantId, [fx.menu.modifierId, fx.menu.modifierId], sessionKey],
  );
  await client.query(
    `select public.restaurant_cart_add_item($1, $2, 1, null, '{}'::uuid[], null, null, $3)`,
    [cartId, fx.menu.friesId, sessionKey],
  );
}

async function cartState(cartId) {
  const cart = await client.query(`select * from public.restaurant_carts where id = $1`, [cartId]);
  const items = await client.query(
    `select i.product_id, i.quantity, i.variant_id, i.special_instructions, i.item_notes,
            internal.restaurant_cart_item_modifier_ids(i.id, i.company_id) as modifier_ids
     from public.restaurant_cart_items i
     where i.cart_id = $1
     order by i.sort_order, i.created_at, i.id`,
    [cartId],
  );
  return { cart: cart.rows[0], items: items.rows };
}

async function contextOf(conversationId) {
  const row = await client.query(`select * from public.restaurant_social_order_contexts where conversation_id = $1`, [
    conversationId,
  ]);
  return row.rows[0];
}

async function route(conversationId, method) {
  const fn = method === "pickup" ? "restaurant_social_route_pickup" : "restaurant_social_route_delivery";
  const result = await client.query(`select public.${fn}($1, $2::jsonb) as result`, [
    conversationId,
    JSON.stringify(PIN),
  ]);
  return result.rows[0].result;
}

async function finishFulfillment(session, method, zoneId) {
  if (method === "delivery") {
    await client.query(
      `select public.restaurant_cart_set_fulfillment($1, 'delivery', $2, $3::jsonb, $4)`,
      [session.cartId, zoneId, JSON.stringify({ line1: "12 Nile", latitude: "30.05", longitude: "31.23" }), session.sessionKey],
    );
  } else {
    await client.query(`select public.restaurant_cart_set_fulfillment($1, 'pickup', null, null, $2)`, [
      session.cartId,
      session.sessionKey,
    ]);
  }
  await client.query(`select public.restaurant_cart_set_guest_contact($1, $2::jsonb, $3)`, [
    session.cartId,
    JSON.stringify({ name: "Mona", phone: "01000000000" }),
    session.sessionKey,
  ]);
}

async function present(conversationId) {
  const row = await client.query(`select public.restaurant_social_present_summary($1, 'cash') as result`, [conversationId]);
  return row.rows[0].result;
}

async function assertSummary(conversationId) {
  const row = await client.query(`select public.restaurant_social_assert_summary($1, 'cash') as result`, [conversationId]);
  return row.rows[0].result;
}

async function confirm(session, conversationId) {
  const asserted = await assertSummary(conversationId);
  assert.equal(asserted.alreadyConfirmed, false);
  const order = await client.query(`select * from public.restaurant_order_confirm($1, $2, $3)`, [
    session.cartId,
    `social:${conversationId}:${session.cartId}`,
    session.sessionKey,
  ]);
  await client.query(
    `select public.restaurant_social_context_upsert($1, $2, null, null, null, $3, null, null, $4, false)`,
    [conversationId, session.companyId, order.rows[0].branch_id, order.rows[0].id],
  );
  return order.rows[0];
}

async function runScenarioA(method) {
  const fx = await seedCompany(method);
  const session = await openConversation(fx);
  session.companyId = fx.companyId;
  await addHoldingItems(fx, session.cartId, session.sessionKey);
  const before = await cartState(session.cartId);
  assert.equal(before.cart.branch_id, fx.holdingBranchId);
  assert.equal(before.items.length, 2);

  const routed = await route(session.conversationId, method);
  assert.equal(routed.status, "COVERED");
  assert.equal(routed.branchId, fx.servingBranchId);

  const ctx = await contextOf(session.conversationId);
  assert.equal(ctx.branch_id, fx.servingBranchId);
  assert.notEqual(ctx.cart_id, session.cartId);
  const holding = await cartState(session.cartId);
  assert.equal(holding.cart.branch_id, fx.holdingBranchId);
  assert.equal(holding.cart.status, "abandoned");

  const active = await cartState(ctx.cart_id);
  assert.equal(active.cart.branch_id, fx.servingBranchId);
  assert.equal(active.cart.status, "open");
  assert.equal(active.items.length, 2);
  assert.equal(active.items[0].product_id, fx.menu.burgerId);
  assert.equal(active.items[0].quantity, 2);
  assert.equal(active.items[0].variant_id, fx.menu.variantId);
  assert.deepEqual(active.items[0].modifier_ids, [fx.menu.modifierId, fx.menu.modifierId]);
  assert.equal(active.items[0].special_instructions, "no onions");
  assert.equal(active.items[0].item_notes, "well done");
  assert.equal(active.items[1].product_id, fx.menu.friesId);
  assert.equal(active.items[1].quantity, 1);

  const retry = await route(session.conversationId, method);
  assert.equal(retry.status, "COVERED");
  const afterRetry = await contextOf(session.conversationId);
  assert.equal(afterRetry.cart_id, ctx.cart_id);
  assert.equal((await cartState(ctx.cart_id)).items.length, 2);

  session.cartId = ctx.cart_id;
  await finishFulfillment(session, method, fx.servingZoneId);
  const priced = await client.query(`select public.restaurant_cart_price($1, $2) as price`, [
    session.cartId,
    session.sessionKey,
  ]);
  const price = priced.rows[0].price;
  // Burger 80 + large 10 + cheese 5*2 = 100, qty 2 = 200; fries 25; delivery fee 15 or 0.
  assert.equal(Number(price.subtotal), 225);
  assert.equal(Number(price.delivery_fee), method === "delivery" ? 15 : 0);
  assert.equal(String(price.currency).trim(), "EGP");
  assert.equal(Number(price.total), method === "delivery" ? 240 : 225);

  const ordersBefore = await client.query(`select count(*)::int as n from public.restaurant_orders where company_id = $1`, [
    fx.companyId,
  ]);
  assert.equal(ordersBefore.rows[0].n, 0);

  const summary = await present(session.conversationId);
  assert.equal(summary.branchId, fx.servingBranchId);
  assert.equal(summary.branchName, fx.servingBranchName);
  assert.notEqual(summary.branchName, `${method} Holding`);

  const order = await confirm(session, session.conversationId);
  assert.equal(order.branch_id, fx.servingBranchId);
  assert.equal(order.cart_id, session.cartId);
  assert.equal(Number(order.delivery_fee), method === "delivery" ? 15 : 0);
  assert.equal(String(order.currency).trim(), "EGP");
  const lines = await client.query(
    `select product_id, quantity, variant_snapshot, modifiers_snapshot, special_instructions, item_notes
     from public.restaurant_order_items where order_id = $1 order by sort_order, id`,
    [order.id],
  );
  assert.equal(lines.rowCount, 2);
  assert.equal(lines.rows[0].quantity, 2);
  assert.equal(lines.rows[0].variant_snapshot.name, "Large");
  assert.equal(lines.rows[0].modifiers_snapshot.length, 1);
  assert.equal(lines.rows[0].modifiers_snapshot[0].id, fx.menu.modifierId);
  assert.equal(Number(lines.rows[0].modifiers_snapshot[0].quantity), 2);
  assert.equal(lines.rows[0].special_instructions, "no onions");
  assert.equal(lines.rows[0].item_notes, "well done");

  await expectError(
    () => client.query(`select public.restaurant_order_confirm($1, $2, $3)`, [holding.cart.id, `abandoned-${randomUUID()}`, session.sessionKey]),
    /cart_not_open|cart_forbidden/,
  );
}

describe("restaurant phase 3 defect-fix live database", () => {
  it("scenario A pickup: items before location replace the holding cart", async () => {
    await inTx(async () => {
      await runScenarioA("pickup");
    });
  });

  it("scenario A delivery: items before location replace the holding cart", async () => {
    await inTx(async () => {
      await runScenarioA("delivery");
    });
  });

  it("scenario B: a second cart in the same conversation needs a new confirmation", async () => {
    await inTx(async () => {
      const fx = await seedCompany("second");
      const session = await openConversation(fx);
      session.companyId = fx.companyId;
      await addHoldingItems(fx, session.cartId, session.sessionKey);
      await route(session.conversationId, "pickup");
      let ctx = await contextOf(session.conversationId);
      session.cartId = ctx.cart_id;
      await finishFulfillment(session, "pickup", fx.servingZoneId);
      await present(session.conversationId);
      const first = await confirm(session, session.conversationId);

      const secondCart = await client.query(`select * from public.restaurant_cart_create($1, 'whatsapp', $2, 'en')`, [
        fx.servingBranchId,
        session.sessionKey,
      ]);
      session.cartId = secondCart.rows[0].id;
      await client.query(
        `select public.restaurant_social_context_upsert($1, $2, null, null, null, null, $3, null, null, false)`,
        [session.conversationId, fx.companyId, session.cartId],
      );
      await client.query(
        `select public.restaurant_cart_add_item($1, $2, 3, null, '{}'::uuid[], null, null, $3)`,
        [session.cartId, fx.menu.friesId, session.sessionKey],
      );
      await finishFulfillment(session, "pickup", fx.servingZoneId);

      await expectError(() => assertSummary(session.conversationId), /restaurant_confirmation_required/);
      ctx = await contextOf(session.conversationId);
      assert.equal(ctx.last_order_id, first.id);
      assert.equal(ctx.cart_id, session.cartId);

      await present(session.conversationId);
      const second = await confirm(session, session.conversationId);
      assert.notEqual(second.id, first.id);
      const count = await client.query(`select count(*)::int as n from public.restaurant_orders where company_id = $1`, [
        fx.companyId,
      ]);
      assert.equal(count.rows[0].n, 2);

      const retry = await client.query(`select * from public.restaurant_order_confirm($1, $2, $3)`, [
        session.cartId,
        `social:${session.conversationId}:${session.cartId}`,
        session.sessionKey,
      ]);
      assert.equal(retry.rows[0].id, second.id);
      const asserted = await assertSummary(session.conversationId);
      assert.equal(asserted.alreadyConfirmed, true);
      assert.equal(asserted.orderId, second.id);
    });
  });

  it("scenario C: changing only the pickup zone rejects the previous summary", async () => {
    await inTx(async () => {
      const fx = await seedCompany("pickup-zone");
      const session = await openConversation(fx);
      session.companyId = fx.companyId;
      await addHoldingItems(fx, session.cartId, session.sessionKey);
      await route(session.conversationId, "pickup");
      session.cartId = (await contextOf(session.conversationId)).cart_id;
      await finishFulfillment(session, "pickup", fx.servingZoneId);
      const summary = await present(session.conversationId);
      assert.ok(summary.fingerprint);

      await client.query(
        `update public.restaurant_social_order_contexts set fulfillment_zone_id = $2 where conversation_id = $1`,
        [session.conversationId, fx.altZoneId],
      );
      await expectError(() => assertSummary(session.conversationId), /restaurant_summary_changed|restaurant_confirmation_required/);
      const ctx = await contextOf(session.conversationId);
      assert.equal(ctx.summary_fingerprint, null);
    });
  });

  it("scenario D: changing the delivery zone rejects the previous summary", async () => {
    await inTx(async () => {
      const fx = await seedCompany("delivery-zone");
      const session = await openConversation(fx);
      session.companyId = fx.companyId;
      await addHoldingItems(fx, session.cartId, session.sessionKey);
      await route(session.conversationId, "delivery");
      session.cartId = (await contextOf(session.conversationId)).cart_id;
      await finishFulfillment(session, "delivery", fx.servingZoneId);
      await present(session.conversationId);
      await client.query(
        `update public.restaurant_carts
         set delivery_zone_id = $2, updated_at = now()
         where id = $1 and branch_id = $3 and status = 'open'`,
        [session.cartId, fx.altZoneId, fx.servingBranchId],
      );
      await client.query(
        `update public.restaurant_social_order_contexts
         set fulfillment_zone_id = $2
         where conversation_id = $1`,
        [session.conversationId, fx.altZoneId],
      );
      await expectError(() => assertSummary(session.conversationId), /restaurant_summary_changed|restaurant_confirmation_required/);
      const priced = await client.query(`select public.restaurant_cart_price($1, $2) as price`, [
        session.cartId,
        session.sessionKey,
      ]);
      assert.equal(String(priced.rows[0].price.currency).trim(), "EGP");
      assert.equal(Number(priced.rows[0].price.delivery_fee), 9);
    });
  });

  it("scenario E: carts, summaries, and idempotency keys stay inside one tenant and conversation", async () => {
    await inTx(async () => {
      const a = await seedCompany("tenant-a");
      const b = await seedCompany("tenant-b");
      const sessionA = await openConversation(a);
      sessionA.companyId = a.companyId;
      const sessionB = await openConversation(b);
      sessionB.companyId = b.companyId;
      await addHoldingItems(a, sessionA.cartId, sessionA.sessionKey);
      await addHoldingItems(b, sessionB.cartId, sessionB.sessionKey);
      await route(sessionA.conversationId, "pickup");
      await route(sessionB.conversationId, "pickup");
      sessionA.cartId = (await contextOf(sessionA.conversationId)).cart_id;
      sessionB.cartId = (await contextOf(sessionB.conversationId)).cart_id;
      await finishFulfillment(sessionA, "pickup", a.servingZoneId);
      await finishFulfillment(sessionB, "pickup", b.servingZoneId);
      await present(sessionA.conversationId);
      await present(sessionB.conversationId);
      const orderA = await confirm(sessionA, sessionA.conversationId);

      await expectError(
        () =>
          client.query(
            `select public.restaurant_social_context_upsert($1, $2, null, null, null, null, $3, null, null, false)`,
            [sessionB.conversationId, b.companyId, sessionA.cartId],
          ),
        /cart_forbidden|conversation_forbidden/,
      );
      await expectError(() => assertSummary(sessionB.conversationId), /restaurant_confirmation_required|restaurant_summary_changed/);
      const bAssert = await assertSummary(sessionB.conversationId).catch((error) => error);
      if (!(bAssert instanceof Error)) {
        assert.notEqual(bAssert.orderId, orderA.id);
      }

      await expectError(
        () =>
          client.query(`select public.restaurant_order_confirm($1, $2, $3)`, [
            sessionB.cartId,
            `social:${sessionA.conversationId}:${sessionA.cartId}`,
            sessionB.sessionKey,
          ]),
        /idempotency_key_reused|cart_not_open/,
      );
      await expectError(
        () =>
          client.query(`select public.restaurant_order_confirm($1, $2, $3)`, [
            sessionA.cartId,
            `social:${sessionA.conversationId}:${sessionA.cartId}`,
            sessionB.sessionKey,
          ]),
        /cart_forbidden/,
      );

      const leaked = await client.query(
        `select id from public.restaurant_orders where company_id = $1 and id = $2`,
        [b.companyId, orderA.id],
      );
      assert.equal(leaked.rowCount, 0);
      const payments = await client.query(
        `select count(*)::int as n from public.restaurant_orders where company_id = $1 and payment_status = 'paid'`,
        [b.companyId],
      );
      assert.equal(payments.rows[0].n, 0);
    });
  });

  it("rejects out-of-coverage and ambiguous locations without assigning a branch", async () => {
    await inTx(async () => {
      const fx = await seedCompany("reject");
      const session = await openConversation(fx);
      await addHoldingItems(fx, session.cartId, session.sessionKey);
      const outside = await client.query(`select public.restaurant_social_route_delivery($1, $2::jsonb) as result`, [
        session.conversationId,
        JSON.stringify({ latitude: 29.9, longitude: 31.2 }),
      ]);
      assert.equal(outside.rows[0].result.status, "OUT_OF_COVERAGE");
      assert.equal(outside.rows[0].result.branchAssigned, false);
      let ctx = await contextOf(session.conversationId);
      assert.equal(ctx.branch_resolved, false);
      assert.equal(ctx.cart_id, session.cartId);

      await client.query(`update public.restaurant_delivery_zones set coverage_priority = 1 where company_id = $1`, [
        fx.companyId,
      ]);
      const tied = await client.query(`select public.restaurant_social_route_pickup($1, $2::jsonb) as result`, [
        session.conversationId,
        JSON.stringify(PIN),
      ]);
      assert.equal(tied.rows[0].result.branchAssigned, false);
      ctx = await contextOf(session.conversationId);
      assert.equal(ctx.branch_id, fx.holdingBranchId);
      assert.equal((await cartState(session.cartId)).cart.status, "open");
    });
  });
});
