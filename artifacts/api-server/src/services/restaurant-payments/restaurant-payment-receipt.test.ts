/**
 * MOCKED receipt delivery. Providers and the database are fakes.
 * These tests do not send WhatsApp, Messenger, or Instagram messages.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createRestaurantReceiptSender,
  frozenReceiptLanguage,
  receiptLineFromOrderSnapshot,
  restaurantReceiptText,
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
        then(resolve: (value: { data: Row[]; error: null }) => unknown) {
          const rows = (tables[table] ?? []).filter((row) =>
            filters.every(([column, value]) => (row[column] ?? null) === value),
          );
          return Promise.resolve({ data: rows, error: null }).then(resolve);
        },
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
    restaurant_carts: [{ id: CART, company_id: companyId, session_key: "session-own", content_language: "en" }],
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

  it("builds a paid receipt in Arabic, English, and German", () => {
    const details = { branchName: "Nasr City", lines: [{ quantity: 1, name: "Burger", variant: "Large", addOns: ["Cheese"], lineTotal: 120 }] };
    assert.match(restaurantReceiptText("ar", "R-1", 120, "EGP", details), /مدفوع/);
    assert.match(restaurantReceiptText("en", "R-1", 120, "EGP", details), /Payment status: paid/);
    assert.match(restaurantReceiptText("de", "R-1", 120, "EGP", details), /bezahlt/);
    assert.match(restaurantReceiptText("en", "R-1", 120, "EGP", details), /Cheese/);
    assert.match(restaurantReceiptText("en", "R-1", 120, "EGP", { ...details, restaurantName: "ValueOR Kitchen", subtotal: 120, deliveryFee: 0, taxAmount: 0 }), /ValueOR Kitchen/);
  });

  it("formats Arabic receipts RTL and English and German receipts LTR", () => {
    const details = {
      fulfillment: "pickup",
      paymentMethod: "cash",
      paymentStatus: "paid",
      branchName: "Nasr City",
      branchAddress: "Abbas El Akkad",
    };
    const arabic = restaurantReceiptText("ar", "R-1", 120, "EGP", details);
    const english = restaurantReceiptText("en", "R-1", 120, "EGP", details);
    const german = restaurantReceiptText("de", "R-1", 120, "EGP", details);
    assert.equal(arabic.startsWith("\u202B"), true);
    assert.match(arabic, /استلام من الفرع/);
    assert.doesNotMatch(arabic, /\bpickup\b/);
    assert.equal(english.startsWith("\u202A"), true);
    assert.match(english, /Fulfillment: Pickup/);
    assert.equal(german.startsWith("\u202A"), true);
    assert.match(german, /Erfüllung: Abholung/);
    assert.doesNotMatch(english, /cod_pending/);
  });

  it("includes offer prices, modifiers, delivery address, and translated payment labels", () => {
    const text = restaurantReceiptText("en", "R-9", 150, "EGP", {
      restaurantName: "ValueOR Kitchen",
      branchName: "Nasr City",
      branchAddress: "Abbas El Akkad, Cairo",
      customerName: "Mona",
      customerPhone: "01000000000",
      fulfillment: "delivery",
      deliveryAddress: "Nasr City, 12 Tahrir, building 4, floor 2, apartment 8, beside the pharmacy",
      paymentMethod: "online",
      paymentStatus: "paid",
      paymentReference: "txn-9",
      subtotal: 140,
      deliveryFee: 10,
      taxAmount: 0,
      discountAmount: 10,
      lines: [{
        quantity: 2,
        name: "Burger",
        variant: "Large",
        addOns: ["Cheese (10.00)"],
        originalPrice: 50,
        offerPrice: 40,
        discount: 10,
        lineTotal: 140,
      }],
    });
    assert.match(text, /Delivery address: Nasr City, 12 Tahrir/);
    assert.match(text, /Original price/);
    assert.match(text, /Offer price/);
    assert.match(text, /Cheese/);
    assert.match(text, /Payment method: Online payment/);
    assert.match(text, /Payment status: paid/);
    assert.doesNotMatch(text, /\bdelivered\b/i);
  });

  it("keeps the frozen order language after the conversation language changes", async () => {
    const sent: RestaurantReceiptMessage[] = [];
    const rows = tables();
    rows.restaurant_orders![0]!.receipt_language = "ar";
    rows.restaurant_orders![0]!.fulfillment_method = "pickup";
    rows.restaurant_orders![0]!.payment_method = "cash";
    rows.restaurant_social_order_contexts![0]!.content_language = "de";
    rows.restaurant_carts![0]!.content_language = "en";
    const result = await createRestaurantReceiptSender({
      db: fakeDb(
        {
          restaurant_payment_receipt_claim: () => ({ claimed: true, id: "note-1" }),
          restaurant_order_customer_notification_mark: () => null,
        },
        rows,
      ).db,
      dispatch: async (message) => void sent.push(message),
    })({ companyId: COMPANY_A, orderId: ORDER });
    assert.deepEqual(result, { sent: true });
    assert.match(String(sent[0]?.text), /مدفوع/);
    assert.doesNotMatch(String(sent[0]?.text), /Zahlungsstatus/);
    assert.equal(frozenReceiptLanguage(null, "fr"), "en");
  });

  it("does not send a paid receipt for unpaid or cash-pending orders", async () => {
    const sent: RestaurantReceiptMessage[] = [];
    for (const paymentStatus of ["pending", "cod_pending", "unpaid"]) {
      const rows = tables();
      rows.restaurant_orders![0]!.payment_status = paymentStatus;
      const result = await createRestaurantReceiptSender({
        db: fakeDb({ restaurant_payment_receipt_claim: () => ({ claimed: true, id: "note-1" }) }, rows).db,
        dispatch: async (message) => void sent.push(message),
      })({ companyId: COMPANY_A, orderId: ORDER });
      assert.deepEqual(result, { sent: false, reason: "order_not_paid" });
    }
    assert.equal(sent.length, 0);
  });

  it("builds offered, regular, variant, and modifier lines from the order snapshot only", () => {
    const offered = receiptLineFromOrderSnapshot({
      product_name: "Burger",
      quantity: 2,
      unit_price: 70,
      original_unit_price: 80,
      discount_amount: 20,
      line_subtotal: 140,
      variant_snapshot: { name: "Large", price_delta: 20 },
      modifiers_snapshot: [{ name: "Cheese", price: 10, quantity: 1, line_total: 10 }],
    }, "EGP", "en");
    const regular = receiptLineFromOrderSnapshot({
      product_name: "Soup",
      quantity: 1,
      unit_price: 30,
      original_unit_price: 30,
      discount_amount: 0,
      line_subtotal: 30,
      variant_snapshot: null,
      modifiers_snapshot: [],
    }, "EGP", "en");
    const historical = receiptLineFromOrderSnapshot({
      product_name: "Burger",
      quantity: 1,
      unit_price: 70,
      line_subtotal: 70,
      variant_snapshot: { name: "Large", price_delta: 20 },
      modifiers_snapshot: [{ name: "Cheese", price: 10 }],
    }, "EGP", "en");
    assert.equal(offered.originalPrice, 80);
    assert.equal(offered.offerPrice, 70);
    assert.equal(offered.discount, 20);
    assert.match(String(offered.variant), /Large/);
    assert.match(String(offered.addOns?.[0]), /Cheese/);
    assert.equal(regular.originalPrice, 30);
    assert.equal(regular.offerPrice, null);
    assert.equal(regular.discount, null);
    assert.equal(historical.originalPrice, null);
    assert.equal(historical.offerPrice, null);
    const frozen = restaurantReceiptText("en", "R-8", 140, "EGP", { lines: [offered] });
    const laterCatalogWouldHaveChanged = restaurantReceiptText("en", "R-8", 140, "EGP", { lines: [offered] });
    assert.equal(frozen, laterCatalogWouldHaveChanged);
    assert.match(frozen, /Original price/);
    assert.match(frozen, /Offer price/);
  });

  it("sends historical receipt prices from the confirmed order snapshot after the catalog changes", async () => {
    const sent: RestaurantReceiptMessage[] = [];
    const rows = tables();
    rows.restaurant_orders![0]!.total = "140.00";
    rows.restaurant_orders![0]!.subtotal = "140.00";
    rows.restaurant_orders![0]!.fulfillment_method = "pickup";
    rows.restaurant_orders![0]!.payment_method = "online";
    rows.restaurant_order_items = [{
      company_id: COMPANY_A,
      order_id: ORDER,
      product_name: "Burger",
      quantity: 2,
      unit_price: 70,
      original_unit_price: 80,
      discount_amount: 20,
      line_subtotal: 140,
      variant_snapshot: { name: "Large", price_delta: 20 },
      modifiers_snapshot: [{ name: "Cheese", price: 10, quantity: 1, line_total: 10 }],
    }];
    rows.catalog_products = [{
      company_id: COMPANY_A,
      name: "Burger",
      base_price: 999,
    }];
    const result = await createRestaurantReceiptSender({
      db: fakeDb(
        {
          restaurant_payment_receipt_claim: () => ({ claimed: true, id: "note-1" }),
          restaurant_order_customer_notification_mark: () => null,
        },
        rows,
      ).db,
      dispatch: async (message) => void sent.push(message),
    })({ companyId: COMPANY_A, orderId: ORDER });
    assert.deepEqual(result, { sent: true });
    assert.match(String(sent[0]?.text), /Original price/);
    assert.match(String(sent[0]?.text), /Offer price/);
    assert.match(String(sent[0]?.text), /Large/);
    assert.match(String(sent[0]?.text), /Cheese/);
    assert.doesNotMatch(String(sent[0]?.text), /999/);
  });

  it("does not resend a receipt after the claim reports it was already sent", async () => {
    const sent: RestaurantReceiptMessage[] = [];
    const result = await createRestaurantReceiptSender({
      db: fakeDb(
        {
          restaurant_payment_receipt_claim: () => ({ claimed: false, reason: "already_sent", id: "note-1" }),
        },
        tables(),
      ).db,
      dispatch: async (message) => void sent.push(message),
    })({ companyId: COMPANY_A, orderId: ORDER });
    assert.deepEqual(result, { sent: false, reason: "already_sent" });
    assert.equal(sent.length, 0);
  });
});
