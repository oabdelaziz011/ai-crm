import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createSupabaseRestaurantWebsiteStore,
  type RestaurantWebsiteDb,
} from "./supabase-restaurant-website-store.js";

describe("restaurant website service store", () => {
  it("creates a website cart with the checkout session id and no client price", async () => {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const client: RestaurantWebsiteDb = {
      async rpc(name, args = {}) {
        calls.push({ name, args });
        return {
          data: {
            id: "11111111-1111-4111-8111-111111111111",
            company_id: "22222222-2222-4222-8222-222222222222",
            branch_id: args.p_branch_id,
            session_key: args.p_session_key,
          },
          error: null,
        };
      },
      from() {
        throw new Error("table access is not part of cart create");
      },
    };

    const cart = await createSupabaseRestaurantWebsiteStore(client).cartCreate(
      "33333333-3333-4333-8333-333333333333",
      "44444444-4444-4444-8444-444444444444",
    );

    assert.equal(calls[0]?.name, "restaurant_cart_create");
    assert.deepEqual(calls[0]?.args, {
      p_branch_id: "33333333-3333-4333-8333-333333333333",
      p_source_channel: "website",
      p_session_key: "44444444-4444-4444-8444-444444444444",
      p_content_language: null,
    });
    assert.equal(Object.hasOwn(calls[0]?.args ?? {}, "p_price"), false);
    assert.equal(Object.hasOwn(calls[0]?.args ?? {}, "companyId"), false);
    assert.equal(cart.sessionKey, "44444444-4444-4444-8444-444444444444");
  });

  it("treats a duplicate tracking token as already issued", async () => {
    const client: RestaurantWebsiteDb = {
      async rpc() {
        return { data: null, error: null };
      },
      from() {
        return {
          insert() {
            return this;
          },
          select() {
            return this;
          },
          update() {
            return this;
          },
          eq() {
            return this;
          },
          is() {
            return this;
          },
          order() {
            return this;
          },
          maybeSingle() {
            return Promise.resolve({ data: null, error: null });
          },
          then(onfulfilled) {
            return Promise.resolve({
              data: null,
              error: { message: 'duplicate key value violates unique constraint "restaurant_order_tracking_tokens_pkey"' },
            }).then(onfulfilled);
          },
        };
      },
    };

    const result = await createSupabaseRestaurantWebsiteStore(client).insertTrackingToken({
      orderId: "11111111-1111-4111-8111-111111111111",
      companyId: "22222222-2222-4222-8222-222222222222",
      tokenHash: "a".repeat(64),
      expiresAt: "2026-01-15T00:00:00.000Z",
    });
    assert.equal(result, "exists");
  });
});
