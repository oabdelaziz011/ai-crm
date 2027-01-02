import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";

import { createSupabaseRestaurantOrderToolPorts } from "../../../../../lib/ai-tool-router/src/adapters/supabase-restaurant-order-tool-ports.js";

const require = createRequire(new URL("../../../../../lib/db/package.json", import.meta.url));
const pg = require("pg") as {
  Client: new (config: { connectionString: string }) => LocalPgClient;
};

const LOCAL_DB = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";

type LocalPgClient = {
  connect(): Promise<void>;
  end(): Promise<void>;
  query(sql: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
};

type Filter = { column: string; op: "eq" | "is"; value: unknown };

function createPgSupabase(client: LocalPgClient): SupabaseClient {
  return {
    async rpc(name: string, args: Record<string, unknown>) {
      if (name !== "restaurant_cart_get") return { data: null, error: { message: `unexpected rpc ${name}` } };
      const result = await client.query(
        `select id, company_id, branch_id, status, expires_at, fulfillment_method, delivery_zone_id, delivery_address, guest_contact
         from restaurant_carts where id = $1`,
        [args.p_cart_id],
      );
      const cart = result.rows[0];
      return { data: cart ? { cart, items: [] } : null, error: null };
    },
    from(table: string) {
      const filters: Filter[] = [];
      let patch: Record<string, unknown> | null = null;
      const builder = {
        select() {
          return builder;
        },
        update(values: Record<string, unknown>) {
          patch = values;
          return builder;
        },
        eq(column: string, value: unknown) {
          filters.push({ column, op: "eq", value });
          return builder;
        },
        is(column: string, value: unknown) {
          filters.push({ column, op: "is", value });
          return builder;
        },
        order() {
          return builder;
        },
        limit() {
          return builder;
        },
        async maybeSingle() {
          const values: unknown[] = [];
          const where = filters.map((filter) => {
            if (filter.op === "is") return `${filter.column} is null`;
            values.push(filter.value);
            return `${filter.column} = $${values.length}`;
          });
          if (patch) {
            const sets = Object.keys(patch).map((column, index) => `${column} = $${values.length + index + 1}`);
            const result = await client.query(
              `update ${table} set ${sets.join(", ")} where ${where.join(" and ")} returning *`,
              [...values, ...Object.values(patch).map((value) => (value && typeof value === "object" ? JSON.stringify(value) : value))],
            );
            return { data: result.rows[0] ?? null, error: null };
          }
          const result = await client.query(
            `select * from ${table} where ${where.join(" and ")} limit 1`,
            values,
          );
          return { data: result.rows[0] ?? null, error: null };
        },
        then(resolve: (value: { data: unknown; error: null }) => unknown, reject?: (reason: unknown) => unknown) {
          return builder.maybeSingle().then((result) => resolve({ data: result.data, error: null }), reject);
        },
      };
      return builder;
    },
  } as unknown as SupabaseClient;
}

describe("restaurant delivery location persistence fixtures", () => {
  const client = new pg.Client({ connectionString: LOCAL_DB });

  before(async () => {
    await client.connect();
  });

  after(async () => {
    await client.end();
  });

  it("saves coordinates on disposable cart, conversation, and CRM rows, then rolls them back", async () => {
    await client.query("begin");
    try {
      const scope = await client.query(`
        select c.id as company_id, a.id as assistant_id, ch.id as channel_id, b.id as branch_id
        from companies c
        join ai_assistant_settings a on a.company_id = c.id
        join company_channels ch on ch.company_id = c.id
        join communication_channels cc on cc.id = ch.channel_id and cc.key = 'whatsapp'
        join branches b on b.company_id = c.id
        where ch.deleted_at is null
        limit 1
      `);
      const row = scope.rows[0] as {
        company_id: string;
        assistant_id: string;
        channel_id: string;
        branch_id: string;
      } | undefined;
      assert.ok(row, "local company scope is required for disposable fixtures");

      const owner = await client.query(`select id as user_id from auth.users limit 1`);
      assert.ok(owner.rows[0]?.user_id, "a local owner user is required for disposable customer fixtures");
      const customers = await client.query(
        `insert into customers (company_id, user_id, name, delivery_address)
         values ($1, $2, 'LOC-TEST-A', 'keep-address-a'), ($1, $2, 'LOC-TEST-B', 'keep-address-b')
         returning id`,
        [row.company_id, String(owner.rows[0]!.user_id)],
      );
      const customerA = String(customers.rows[0]!.id);
      const customerB = String(customers.rows[1]!.id);
      const addresses = await client.query(
        `insert into customer_delivery_addresses
           (company_id, customer_id, is_default, street, building_number, floor, apartment, landmark, address_line)
         values
           ($1, $2, true, 'Old Street', '9', '1', '2', 'Mosque', 'Old Street 9'),
           ($1, $2, false, 'Work Street', '8', '4', '1', 'Office', 'Work Street 8'),
           ($1, $3, true, 'Other Street', '4', '3', '1', 'School', 'Other Street 4')
         returning id, street`,
        [row.company_id, customerA, customerB],
      );
      const workAddressId = String(addresses.rows.find((item) => item.street === "Work Street")?.id ?? "");
      assert.ok(workAddressId);

      const conversations = await client.query(
        `insert into conversations
           (company_id, ai_assistant_id, company_channel_id, channel_type, customer_id, conversation_number, external_thread_id)
         values
           ($1, $2, $3, 'whatsapp', $4, 'LOC-TEST-A', '201000000001'),
           ($1, $2, $3, 'whatsapp', $5, 'LOC-TEST-B', '201000000002')
         returning id`,
        [row.company_id, row.assistant_id, row.channel_id, customerA, customerB],
      );
      const conversationA = String(conversations.rows[0]!.id);
      const conversationB = String(conversations.rows[1]!.id);

      const carts = await client.query(
        `insert into restaurant_carts
           (company_id, branch_id, customer_id, source_channel, currency, status, expires_at, session_key, delivery_address)
         values
           ($1, $2, $3, 'internal', 'EGP', 'open', now() + interval '2 hours', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '{"line1":"16 شارع النصر"}'::jsonb),
           ($1, $2, $4, 'internal', 'EGP', 'open', now() - interval '1 hour', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', '{"line1":"expired"}'::jsonb)
         returning id`,
        [row.company_id, row.branch_id, customerA, customerA],
      );
      const openCart = String(carts.rows[0]!.id);
      const expiredCart = String(carts.rows[1]!.id);

      await client.query(
        `insert into restaurant_social_order_contexts
           (conversation_id, company_id, company_channel_id, source_channel, session_key, cart_id)
         values
           ($1, $2, $3, 'whatsapp', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', $4),
           ($5, $2, $3, 'whatsapp', 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc', null)`,
        [conversationA, row.company_id, row.channel_id, openCart, conversationB],
      );

      const ports = createSupabaseRestaurantOrderToolPorts(createPgSupabase(client));
      await ports.saveConversationDeliveryPoint!({
        companyId: row.company_id,
        conversationId: conversationA,
        latitude: 30.037214279174805,
        longitude: 31.346052169799805,
      });
      await ports.cartSetDeliveryAddress!({
        companyId: row.company_id,
        cartId: openCart,
        sessionKey: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        deliveryAddress: {
          line1: "16 شارع النصر",
          latitude: 30.037214279174805,
          longitude: 31.346052169799805,
        },
      });
      const crm = await ports.saveCustomerDeliveryCoordinates!({
        companyId: row.company_id,
        conversationId: conversationA,
        latitude: 30.037214279174805,
        longitude: 31.346052169799805,
      });
      assert.equal(crm.saved, true);
      assert.equal(crm.customerId, customerA);
      assert.equal(crm.addressBookUpdated, false);
      const selectedUpdate = await ports.saveCustomerDeliveryCoordinates!({
        companyId: row.company_id,
        conversationId: conversationA,
        latitude: 30.06,
        longitude: 31.25,
        addressId: workAddressId,
      });
      assert.equal(selectedUpdate.addressBookUpdated, true);

      await assert.rejects(
        () => ports.cartSetDeliveryAddress!({
          companyId: row.company_id,
          cartId: expiredCart,
          sessionKey: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          deliveryAddress: { latitude: 30.05, longitude: 31.23 },
        }),
        /cart_expired|cart_not_found/,
      );

      const saved = await client.query(
        `select
           ctx.last_latitude, ctx.last_longitude,
           cart.delivery_address as cart_delivery_address,
           cust.delivery_lat, cust.delivery_lng, cust.delivery_address,
           addr.latitude, addr.longitude, addr.street, addr.building_number, addr.floor, addr.apartment, addr.landmark
         from restaurant_social_order_contexts ctx
         join restaurant_carts cart on cart.id = ctx.cart_id
         join conversations conv on conv.id = ctx.conversation_id
         join customers cust on cust.id = conv.customer_id
         join customer_delivery_addresses addr on addr.customer_id = cust.id and addr.is_default
         where ctx.conversation_id = $1`,
        [conversationA],
      );
      const persisted = saved.rows[0]!;
      const cartAddress = persisted.cart_delivery_address as { latitude?: unknown; longitude?: unknown; line1?: unknown };
      assert.ok(Math.abs(Number(persisted.last_latitude) - 30.037214279174805) < 1e-9);
      assert.ok(Math.abs(Number(persisted.last_longitude) - 31.346052169799805) < 1e-9);
      assert.ok(Math.abs(Number(cartAddress.latitude) - 30.037214279174805) < 1e-9);
      assert.ok(Math.abs(Number(cartAddress.longitude) - 31.346052169799805) < 1e-9);
      assert.equal(cartAddress.line1, "16 شارع النصر");
      assert.ok(Math.abs(Number(persisted.delivery_lat) - 30.06) < 1e-9);
      assert.ok(Math.abs(Number(persisted.delivery_lng) - 31.25) < 1e-9);
      assert.equal(persisted.delivery_address, "keep-address-a");
      assert.equal(persisted.latitude, null);
      assert.equal(persisted.street, "Old Street");
      const work = await client.query(
        `select latitude, longitude, street from customer_delivery_addresses where id = $1`,
        [workAddressId],
      );
      assert.ok(Math.abs(Number(work.rows[0]?.latitude) - 30.06) < 1e-9);
      assert.equal(work.rows[0]?.street, "Work Street");
      assert.equal(persisted.building_number, "9");
      assert.equal(persisted.floor, "1");
      assert.equal(persisted.apartment, "2");
      assert.equal(persisted.landmark, "Mosque");

      const other = await client.query(
        `select ctx.last_latitude, cust.delivery_lat, addr.latitude, addr.street
         from restaurant_social_order_contexts ctx
         join conversations conv on conv.id = ctx.conversation_id
         join customers cust on cust.id = conv.customer_id
         join customer_delivery_addresses addr on addr.customer_id = cust.id and addr.is_default
         where ctx.conversation_id = $1`,
        [conversationB],
      );
      assert.equal(other.rows[0]?.last_latitude, null);
      assert.equal(other.rows[0]?.delivery_lat, null);
      assert.equal(other.rows[0]?.latitude, null);
      assert.equal(other.rows[0]?.street, "Other Street");

      const expired = await client.query(`select delivery_address from restaurant_carts where id = $1`, [expiredCart]);
      const expiredAddress = expired.rows[0]?.delivery_address as { line1?: unknown; latitude?: unknown } | undefined;
      assert.equal(expiredAddress?.line1, "expired");
      assert.equal(expiredAddress?.latitude ?? null, null);
    } finally {
      await client.query("rollback");
    }

    const leftover = await client.query(
      `select count(*)::int as count from customers where name in ('LOC-TEST-A', 'LOC-TEST-B')`,
    );
    assert.equal(leftover.rows[0]?.count, 0);
  });
});
