/**
 * Delivery notify provider-receipt reconciliation (no live WhatsApp).
 */
process.env.VITE_SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.VITE_SUPABASE_ANON_KEY ??= "test-anon-key";
process.env.VITE_SUPABASE_PUBLISHABLE_KEY ??= "test-publishable-key";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

const {
  recordDeliveryNotifyProviderReceipt,
  recordDeliveryNotifyResult,
  reconcileDeliveryNotifyFromReceipt,
} = await import("./sales-orders-query.js");

type Row = {
  delivery_notify_status: string;
  delivery_notify_message_id: string | null;
  delivery_notify_error: string | null;
  delivery_notify_idempotency_key: string;
};

function fakeClient(row: Row) {
  const updates: Record<string, unknown>[] = [];
  return {
    updates,
    client: {
      from() {
        return {
          update(patch: Record<string, unknown>) {
            const chain = {
              eq(_col: string, val: string) {
                void val;
                return chain;
              },
              then(resolve: (v: unknown) => void) {
                updates.push(patch);
                Object.assign(row, patch);
                resolve({ data: null, error: null });
              },
            };
            return chain;
          },
        };
      },
    },
  };
}

describe("delivery notify provider receipt", () => {
  it("writes message id before status becomes sent", async () => {
    const row: Row = {
      delivery_notify_status: "pending",
      delivery_notify_message_id: null,
      delivery_notify_error: null,
      delivery_notify_idempotency_key: "delivery-dispatch:o1:w1",
    };
    const { client, updates } = fakeClient(row);
    await recordDeliveryNotifyProviderReceipt(client as never, {
      companyId: "c1",
      orderId: "o1",
      idempotencyKey: "delivery-dispatch:o1:w1",
      messageId: "wamid.abc",
    });
    assert.equal(row.delivery_notify_message_id, "wamid.abc");
    assert.equal(row.delivery_notify_status, "pending");
    assert.ok(updates[0]?.delivery_notify_message_id);
  });

  it("reconciles pending+receipt to sent without requiring a new provider send", async () => {
    const row: Row = {
      delivery_notify_status: "pending",
      delivery_notify_message_id: "wamid.abc",
      delivery_notify_error: null,
      delivery_notify_idempotency_key: "delivery-dispatch:o1:w1",
    };
    const { client } = fakeClient(row);
    await reconcileDeliveryNotifyFromReceipt(client as never, {
      companyId: "c1",
      orderId: "o1",
      idempotencyKey: "delivery-dispatch:o1:w1",
      messageId: "wamid.abc",
    });
    assert.equal(row.delivery_notify_status, "sent");
    assert.equal(row.delivery_notify_message_id, "wamid.abc");
  });

  it("success path records receipt then sent", async () => {
    const row: Row = {
      delivery_notify_status: "pending",
      delivery_notify_message_id: null,
      delivery_notify_error: "prior",
      delivery_notify_idempotency_key: "delivery-dispatch:o1:w1",
    };
    const { client, updates } = fakeClient(row);
    await recordDeliveryNotifyResult(client as never, {
      companyId: "c1",
      orderId: "o1",
      idempotencyKey: "delivery-dispatch:o1:w1",
      ok: true,
      messageId: "wamid.xyz",
    });
    assert.ok(updates.length >= 2);
    assert.equal(row.delivery_notify_status, "sent");
    assert.equal(row.delivery_notify_message_id, "wamid.xyz");
    assert.equal(row.delivery_notify_error, null);
  });
});
