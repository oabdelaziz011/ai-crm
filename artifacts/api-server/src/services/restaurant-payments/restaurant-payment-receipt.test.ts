/**
 * MOCKED receipt delivery. Providers and the database are fakes.
 * These tests do not send WhatsApp, Messenger, or Instagram messages.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createRestaurantReceiptSender,
  type RestaurantReceiptMessage,
} from "./restaurant-payment-receipt.js";

const COMPANY_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const COMPANY_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ORDER = "11111111-1111-4111-8111-111111111111";
const CONVERSATION = "33333333-3333-4333-8333-333333333333";
const CART = "44444444-4444-4444-8444-444444444444";

type Row = Record<string, unknown>;

function fakeDb(rpcs: Record<string, (args: Row) => unknown>, tables: Record<string, Row[]>) {
  const calls: Array<{ name: string; args: Row }> = [];
  const db = {
    async rpc(name: string, args: Row = {}) {
      calls.push({ name, args });
      const handler = rpcs[name];
      if (!handler) return { data: null, error: { message: `unexpected ${name}` } };
      const result = handler(args);
      if (result && typeof result === "object" && "error" in (result as Row)) {
        return result;
      }
      return { data: result, error: null };
    },
    from(table: string) {
      const filters: Array<[string, unknown]> = [];
      const query = {
        select: () => query,
        eq: (column: string, value: unknown) => (filters.push([column, value]), query),
        is: (column: string, value: unknown) => (filters.push([column, value]), query),
        order: () => query,
        limit: () => query,
        maybeSingle: async () => ({
          data:
            (tables[table] ?? []).filter((row) =>
              filters.every(([column, value]) => (row[column] ?? null) === value),
            )[0] ?? null,
          error: null,
        }),
      };
      return query;
    },
  };
  return { db: db as unknown as SupabaseClient, calls, tables };
}

function tables(over: {
  enabled?: boolean;
  lastInboundAt?: string | null;
  channel?: string;
  conversationCompany?: string;
  orderCompany?: string;
} = {}): Record<string, Row[]> {
  const channel = over.channel ?? "whatsapp";
  const companyId = over.orderCompany ?? COMPANY_A;
  return {
    restaurant_orders: [
      {
        id: ORDER,
        company_id: companyId,
        order_number: "R-1",
        payment_status: "paid",
        source_channel: channel,
        cart_id: CART,
        idempotency_key: `social:${CONVERSATION}:${CART}`,
        total: "25.00",
        currency: "EGP",
      },
    ],
    conversations: [
      {
        id: CONVERSATION,
        company_id: over.conversationCompany ?? companyId,
        deleted_at: null,
      },
    ],
    restaurant_settings: [
      {
        company_id: companyId,
        customer_order_notifications_enabled: over.enabled ?? true,
      },
    ],
    restaurant_social_order_contexts: [
      {
        company_id: companyId,
        conversation_id: CONVERSATION,
        company_channel_id: "channel-1",
        source_channel: channel,
        session_key: "session-own",
        content_language: "en",
      },
    ],
    restaurant_carts: [{ id: CART, company_id: companyId, session_key: "session-own" }],
    channel_sessions: [
      {
        company_id: companyId,
        conversation_id: CONVERSATION,
        channel_key: channel,
        company_channel_id: "channel-1",
        external_thread_id: "customer-thread",
        last_inbound_at: over.lastInboundAt === undefined ? new Date().toISOString() : over.lastInboundAt,
      },
    ],
  };
}

describe("restaurant payment receipt reliability (mocked)", () => {
  it("skips the receipt when notifications are disabled during payment confirmation", async () => {
    const sent: RestaurantReceiptMessage[] = [];
    const marks: Row[] = [];
    const rows = tables({ enabled: false });
    const { db } = fakeDb(
      {
        restaurant_payment_receipt_claim: () => ({ claimed: false, reason: "notifications_disabled", id: "note-1" }),
        restaurant_order_customer_notification_mark: (args) => {
          marks.push(args);
          return null;
        },
      },
      rows,
    );
    const result = await createRestaurantReceiptSender({
      db,
      dispatch: async (message) => void sent.push(message),
    })({ companyId: COMPANY_A, orderId: ORDER });
    assert.deepEqual(result, { sent: false, reason: "notifications_disabled" });
    assert.equal(sent.length, 0);
    assert.equal(marks.length, 0);
  });

  it("sends a receipt when notifications are enabled and the originating conversation is valid", async () => {
    const sent: RestaurantReceiptMessage[] = [];
    const { db } = fakeDb(
      {
        restaurant_payment_receipt_claim: () => ({ claimed: true, id: "note-1" }),
        restaurant_order_customer_notification_mark: () => null,
      },
      tables(),
    );
    const result = await createRestaurantReceiptSender({
      db,
      dispatch: async (message) => void sent.push(message),
    })({ companyId: COMPANY_A, orderId: ORDER });
    assert.deepEqual(result, { sent: true });
    assert.equal(sent[0]?.conversationId, CONVERSATION);
    assert.equal(sent[0]?.externalThreadId, "customer-thread");
  });

  it("does not send when the originating conversation is missing or belongs to another company", async () => {
    const sent: RestaurantReceiptMessage[] = [];
    const missing = tables();
    missing.conversations = [];
    const missingResult = await createRestaurantReceiptSender({
      db: fakeDb({ restaurant_payment_receipt_claim: () => ({ claimed: true, id: "note-1" }) }, missing).db,
      dispatch: async (message) => void sent.push(message),
    })({ companyId: COMPANY_A, orderId: ORDER });
    const crossed = await createRestaurantReceiptSender({
      db: fakeDb(
        { restaurant_payment_receipt_claim: () => ({ claimed: true, id: "note-1" }) },
        tables({ conversationCompany: COMPANY_B }),
      ).db,
      dispatch: async (message) => void sent.push(message),
    })({ companyId: COMPANY_A, orderId: ORDER });
    assert.deepEqual(missingResult, { sent: false, reason: "conversation_unknown" });
    assert.deepEqual(crossed, { sent: false, reason: "conversation_unknown" });
    assert.equal(sent.length, 0);
  });

  it("sends freeform WhatsApp while the customer-care window is open", async () => {
    let templates = 0;
    const sent: RestaurantReceiptMessage[] = [];
    const result = await createRestaurantReceiptSender({
      db: fakeDb(
        {
          restaurant_payment_receipt_claim: () => ({ claimed: true, id: "note-1" }),
          restaurant_order_customer_notification_mark: () => null,
        },
        tables({ lastInboundAt: new Date().toISOString() }),
      ).db,
      dispatch: async (message) => void sent.push(message),
      sendWhatsAppTemplate: async () => {
        templates += 1;
        return { sent: true, messageId: "tmpl-1" };
      },
    })({ companyId: COMPANY_A, orderId: ORDER });
    assert.deepEqual(result, { sent: true });
    assert.equal(sent.length, 1);
    assert.equal(templates, 0);
  });

  it("uses an approved WhatsApp template after the window closes", async () => {
    const sent: RestaurantReceiptMessage[] = [];
    const marks: string[] = [];
    const result = await createRestaurantReceiptSender({
      db: fakeDb(
        {
          restaurant_payment_receipt_claim: () => ({ claimed: true, id: "note-1" }),
          restaurant_order_customer_notification_mark: (args) => {
            marks.push(String(args.p_state));
            return null;
          },
        },
        tables({ lastInboundAt: "2020-01-01T00:00:00.000Z" }),
      ).db,
      dispatch: async (message) => void sent.push(message),
      sendWhatsAppTemplate: async () => ({ sent: true, messageId: "tmpl-1" }),
    })({ companyId: COMPANY_A, orderId: ORDER });
    assert.deepEqual(result, { sent: true });
    assert.equal(sent.length, 0);
    assert.deepEqual(marks, ["processing", "processing", "sent"]);
  });

  it("skips WhatsApp after the window closes when no approved template exists", async () => {
    const sent: RestaurantReceiptMessage[] = [];
    const marks: Array<{ state: unknown; error: unknown }> = [];
    const result = await createRestaurantReceiptSender({
      db: fakeDb(
        {
          restaurant_payment_receipt_claim: () => ({ claimed: true, id: "note-1" }),
          restaurant_order_customer_notification_mark: (args) => {
            marks.push({ state: args.p_state, error: args.p_error });
            return null;
          },
        },
        tables({ lastInboundAt: "2020-01-01T00:00:00.000Z" }),
      ).db,
      dispatch: async (message) => void sent.push(message),
      sendWhatsAppTemplate: async () => ({ sent: false, reason: "template_not_approved" }),
    })({ companyId: COMPANY_A, orderId: ORDER });
    assert.deepEqual(result, { sent: false, reason: "template_not_approved" });
    assert.equal(sent.length, 0);
    assert.deepEqual(marks, [
      { state: "processing", error: "provider_send_started" },
      { state: "skipped", error: "template_not_approved" },
    ]);
  });

  it("skips a claimed receipt when notifications are disabled before send", async () => {
    const sent: RestaurantReceiptMessage[] = [];
    const marks: Array<{ state: unknown; error: unknown }> = [];
    const rows = tables({ enabled: true });
    const result = await createRestaurantReceiptSender({
      db: fakeDb(
        {
          restaurant_payment_receipt_claim: () => {
            rows.restaurant_settings![0]!.customer_order_notifications_enabled = false;
            return { claimed: true, id: "note-1" };
          },
          restaurant_order_customer_notification_mark: (args) => {
            marks.push({ state: args.p_state, error: args.p_error });
            return null;
          },
        },
        rows,
      ).db,
      dispatch: async (message) => void sent.push(message),
    })({ companyId: COMPANY_A, orderId: ORDER });
    assert.deepEqual(result, { sent: false, reason: "notifications_disabled" });
    assert.equal(sent.length, 0);
    assert.deepEqual(marks, [{ state: "skipped", error: "notifications_disabled" }]);
  });

  it("records a provider failure without claiming the receipt was sent", async () => {
    const marks: string[] = [];
    await assert.rejects(
      createRestaurantReceiptSender({
        db: fakeDb(
          {
            restaurant_payment_receipt_claim: () => ({ claimed: true, id: "note-1" }),
            restaurant_order_customer_notification_mark: (args) => {
              marks.push(String(args.p_state));
              return null;
            },
          },
          tables(),
        ).db,
        dispatch: async () => {
          throw new Error("provider_down");
        },
      })({ companyId: COMPANY_A, orderId: ORDER }),
      /provider_down/,
    );
    assert.deepEqual(marks, ["processing", "blocked"]);
  });

  it("keeps the receipt sent when the provider succeeds and the ledger update fails", async () => {
    const marks: string[] = [];
    const result = await createRestaurantReceiptSender({
      db: fakeDb(
        {
          restaurant_payment_receipt_claim: () => ({ claimed: true, id: "note-1" }),
          restaurant_order_customer_notification_mark: (args) => {
            marks.push(`${args.p_state}:${args.p_error ?? ""}`);
            if (args.p_state === "sent" && !args.p_error) return { error: { message: "ledger_down" } };
            return null;
          },
        },
        tables(),
      ).db,
      dispatch: async () => undefined,
    })({ companyId: COMPANY_A, orderId: ORDER });
    assert.deepEqual(result, { sent: true });
    assert.deepEqual(marks, [
      "processing:provider_send_started",
      "processing:provider_accepted_pending_ledger",
      "sent:",
      "sent:provider_accepted_ledger_unconfirmed",
    ]);
  });

  it("rejects a cross-company receipt attempt", async () => {
    const sent: RestaurantReceiptMessage[] = [];
    const result = await createRestaurantReceiptSender({
      db: fakeDb(
        {
          restaurant_payment_receipt_claim: () => ({ claimed: true, id: "note-1" }),
          restaurant_order_customer_notification_mark: () => null,
        },
        tables(),
      ).db,
      dispatch: async (message) => void sent.push(message),
    })({ companyId: COMPANY_B, orderId: ORDER });
    assert.deepEqual(result, { sent: false, reason: "order_not_found" });
    assert.equal(sent.length, 0);
  });
});
