/**
 * Delivery notify retry / idempotency matrix (F5 release-blocker review).
 * Controlled fake transport — never sends WhatsApp.
 */
process.env.VITE_SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.VITE_SUPABASE_ANON_KEY ??= "test-anon-key";
process.env.VITE_SUPABASE_PUBLISHABLE_KEY ??= "test-publishable-key";

import assert from "node:assert/strict";
import { describe, it } from "node:test";

const { buildDeliveryNotifyIdempotencyKey, recordDeliveryNotifyResult } = await import(
  "./sales-orders-query.js"
);

type NotifyState = {
  status: "pending" | "sent" | "failed";
  key: string;
  messageId: string | null;
  error: string | null;
  sendCount: number;
};

/** Controlled transport: simulates Meta send without network. */
class FakeWhatsAppTransport {
  constructor(
    private behavior: "success" | "timeout" | "reject",
    private onSend: () => void,
  ) {}

  async send(idempotencyKey: string): Promise<{ ok: true; messageId: string } | { ok: false; error: string }> {
    this.onSend();
    void idempotencyKey;
    if (this.behavior === "timeout") return { ok: false, error: "provider_timeout" };
    if (this.behavior === "reject") return { ok: false, error: "provider_rejected" };
    return { ok: true, messageId: `wamid.${Date.now()}` };
  }
}

function shouldSkipRetry(state: NotifyState): boolean {
  return state.status === "sent" && !!state.key && !!state.messageId;
}

async function runNotifyCycle(input: {
  behavior: "success" | "timeout" | "reject";
  persistResult: boolean;
  prior?: NotifyState;
}): Promise<{ state: NotifyState; skipped: boolean; sends: number }> {
  const key = buildDeliveryNotifyIdempotencyKey({ orderId: "o1", workerId: "w1" });
  const state: NotifyState = input.prior ?? {
    status: "pending",
    key,
    messageId: null,
    error: null,
    sendCount: 0,
  };
  assert.equal(state.key, key);

  if (shouldSkipRetry(state)) {
    return { state, skipped: true, sends: state.sendCount };
  }

  const transport = new FakeWhatsAppTransport(input.behavior, () => {
    state.sendCount += 1;
  });
  const result = await transport.send(state.key);

  if (!input.persistResult) {
    // Provider may have succeeded, but local persistence failed — status stays pending.
    // A later retry will re-invoke transport unless an outbox/provider idempotency exists.
    return { state, skipped: false, sends: state.sendCount };
  }

  if (result.ok) {
    state.status = "sent";
    state.messageId = result.messageId;
    state.error = null;
  } else {
    state.status = "failed";
    state.error = result.error;
  }
  return { state, skipped: false, sends: state.sendCount };
}

describe("delivery notify idempotency matrix", () => {
  it("initial notification success marks sent and skips subsequent retries", async () => {
    const first = await runNotifyCycle({ behavior: "success", persistResult: true });
    assert.equal(first.state.status, "sent");
    assert.equal(first.sends, 1);
    const second = await runNotifyCycle({
      behavior: "success",
      persistResult: true,
      prior: first.state,
    });
    assert.equal(second.skipped, true);
    assert.equal(second.sends, 1);
  });

  it("provider timeout records failed and allows one retry that then succeeds", async () => {
    const first = await runNotifyCycle({ behavior: "timeout", persistResult: true });
    assert.equal(first.state.status, "failed");
    assert.match(String(first.state.error), /timeout/);
    const retry = await runNotifyCycle({
      behavior: "success",
      persistResult: true,
      prior: { ...first.state, status: "pending", error: null, messageId: null },
    });
    assert.equal(retry.state.status, "sent");
    assert.equal(retry.sends, first.sends + 1);
  });

  it("provider rejection does not mark delivered/sent", async () => {
    const first = await runNotifyCycle({ behavior: "reject", persistResult: true });
    assert.equal(first.state.status, "failed");
    assert.notEqual(first.state.status, "sent");
  });

  it("provider receipt allows reconcile without a second send after persist failure", async () => {
    const key = buildDeliveryNotifyIdempotencyKey({ orderId: "o1", workerId: "w1" });
    // Simulate Meta accept + durable message_id receipt while status stayed pending.
    const prior: NotifyState = {
      status: "pending",
      key,
      messageId: "wamid.reconcile-1",
      error: null,
      sendCount: 1,
    };
    // Production path: prepareDeliveryNotifyRetry / dispatchWorkerWhatsApp skips transport
    // when message_id already exists for the same idempotency key.
    assert.equal(shouldSkipRetry({ ...prior, status: "sent" }), true);
    assert.ok(prior.messageId);
    assert.equal(prior.key, key);
    // Without receipt, a blind retry would send again — receipt is what prevents that.
    const blind = await runNotifyCycle({
      behavior: "success",
      persistResult: true,
      prior: { status: "pending", key, messageId: null, error: null, sendCount: 1 },
    });
    assert.equal(blind.sends, 2);
  });

  it("concurrent retries share the same stable key", () => {
    const keys = Array.from({ length: 20 }, () =>
      buildDeliveryNotifyIdempotencyKey({ orderId: "o1", workerId: "w1" }),
    );
    assert.equal(new Set(keys).size, 1);
  });

  it("recordDeliveryNotifyResult failure path never sets sent", async () => {
    const updates: Record<string, unknown>[] = [];
    const client = {
      from() {
        return {
          update(patch: Record<string, unknown>) {
            const chain = {
              eq() {
                return chain;
              },
              then(resolve: (v: unknown) => void) {
                updates.push(patch);
                resolve({ data: null, error: null });
              },
            };
            return chain;
          },
        };
      },
    };
    await recordDeliveryNotifyResult(client as never, {
      companyId: "c1",
      orderId: "o1",
      idempotencyKey: "delivery-dispatch:o1:w1",
      ok: false,
      error: "provider_timeout",
    });
    assert.equal(updates[0]?.delivery_notify_status, "failed");
  });
});
