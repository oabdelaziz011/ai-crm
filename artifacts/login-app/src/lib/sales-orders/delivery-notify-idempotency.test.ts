process.env.VITE_SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.VITE_SUPABASE_ANON_KEY ??= "test-anon-key";
process.env.VITE_SUPABASE_PUBLISHABLE_KEY ??= "test-publishable-key";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { buildDeliveryNotifyIdempotencyKey } = await import("./sales-orders-query.js");

describe("buildDeliveryNotifyIdempotencyKey", () => {
  const orderId = "ord-abc";
  const workerId = "worker-1";

  it("assign key is delivery-dispatch:order:worker without timestamp", () => {
    const key = buildDeliveryNotifyIdempotencyKey({ orderId, workerId });
    assert.equal(key, `delivery-dispatch:${orderId}:${workerId}`);
    assert.doesNotMatch(key, /\d{4}-\d{2}-\d{2}/);
    assert.doesNotMatch(key, /reassign/);
  });

  it("reassign key includes previous worker", () => {
    const key = buildDeliveryNotifyIdempotencyKey({
      orderId,
      workerId: "worker-new",
      previousWorkerId: "worker-old",
      reassign: true,
    });
    assert.equal(
      key,
      `delivery-dispatch:${orderId}:worker-new:reassign-from:worker-old`,
    );
  });

  it("reassign with empty previous worker uses none placeholder", () => {
    const key = buildDeliveryNotifyIdempotencyKey({
      orderId,
      workerId,
      previousWorkerId: "  ",
      reassign: true,
    });
    assert.equal(key, `delivery-dispatch:${orderId}:${workerId}:reassign-from:none`);
  });

  it("same assign inputs always produce identical keys", () => {
    const input = { orderId, workerId };
    const a = buildDeliveryNotifyIdempotencyKey(input);
    const b = buildDeliveryNotifyIdempotencyKey(input);
    const c = buildDeliveryNotifyIdempotencyKey({ ...input });
    assert.equal(a, b);
    assert.equal(b, c);
  });
});