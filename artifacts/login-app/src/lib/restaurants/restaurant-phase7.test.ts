import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildRestaurantReceiptHtml, restaurantPrintDirection } from "./restaurant-print.ts";
import {
  parseRestaurantRefundBalance,
  restaurantDisplayNumber,
  paginateRestaurantKitchenTickets,
  readRestaurantKitchenQueue,
  restaurantKitchenNextStatuses,
  restaurantKitchenShouldRing,
  restaurantOpsErrorKey,
  sortRestaurantKitchenTicketsNewestFirst,
  restaurantRefundAmountProblem,
} from "./restaurant-phase7.ts";
import type { RestaurantReceiptPayload } from "./restaurant-phase7.ts";

const receipt: RestaurantReceiptPayload = {
  restaurant: { name: "Cafe" },
  branch: { name: "Downtown", timezone: "Africa/Cairo" },
  order: {
    id: "order",
    order_number: "R-1",
    display_number: 12,
    order_type: "dine_in",
    source_channel: "pos",
    table_name: "T1",
    created_at: "2026-12-22T10:00:00.000Z",
    status: "confirmed",
  },
  customer: null,
  delivery_address: null,
  items: [{
    name: "Tea",
    quantity: 1,
    unit_price: 10,
    line_subtotal: 10,
    variant: null,
    modifiers: null,
    special_instructions: null,
    item_notes: null,
  }],
  totals: {
    currency: "EGP",
    subtotal: 10,
    delivery_fee: 0,
    tax_mode: null,
    tax_percent: 0,
    tax_amount: 0,
    total: 10,
  },
  payment: { method: "cash", status: "cod_pending", transaction_ref: null },
};

describe("restaurant phase 7 helpers", () => {
  it("shows the branch display number and keeps served for dine-in only", () => {
    assert.equal(restaurantDisplayNumber(12, "R-1"), "#12");
    assert.equal(restaurantDisplayNumber(12, "R-1", "2026-12-23"), "#12 · 23/12/2026");
    const shifted = new Date("2026-12-22T22:00:00.000Z");
    const shiftedLabel = `${String(shifted.getDate()).padStart(2, "0")}/${String(shifted.getMonth() + 1).padStart(2, "0")}/${shifted.getFullYear()}`;
    assert.equal(restaurantDisplayNumber(1, "R-1", "2026-12-22T22:00:00.000Z"), `#1 · ${shiftedLabel}`);
    assert.deepEqual(restaurantKitchenNextStatuses("ready", "dine_in"), ["served", "completed"]);
    assert.deepEqual(restaurantKitchenNextStatuses("ready", "takeaway"), ["completed"]);
    assert.equal(restaurantOpsErrorKey("table_occupied"), "restaurantOps.errors.tableOccupied");
    assert.equal(restaurantOpsErrorKey("module_disabled"), "restaurantOps.errors.moduleDisabled");
    assert.equal(restaurantOpsErrorKey("feature_not_entitled:restaurants"), "restaurantOps.errors.featureNotEntitled");
    assert.equal(restaurantOpsErrorKey("paymob_hmac_secret_missing"), "restaurantOps.errors.paymobHmacMissing");
  });

  it("puts the newest kitchen tickets on the first numbered page and rings only after the first snapshot", () => {
    const tickets = readRestaurantKitchenQueue([
      { ticket_id: "old", sequence: 1, status: "new", created_at: "2026-12-26T10:00:00.000Z" },
      { ticket_id: "new", sequence: 2, status: "preparing", created_at: "2026-12-26T12:00:00.000Z" },
      { ticket_id: "mid", sequence: 3, status: "ready", created_at: "2026-12-26T11:00:00.000Z" },
    ]);
    assert.deepEqual(tickets.map((ticket) => ticket.ticket_id), ["new", "mid", "old"]);
    assert.deepEqual(
      sortRestaurantKitchenTicketsNewestFirst(tickets).map((ticket) => ticket.ticket_id),
      ["new", "mid", "old"],
    );
    const page = paginateRestaurantKitchenTickets(tickets, 1, 2);
    assert.equal(page.pageCount, 2);
    assert.equal(page.from, 1);
    assert.equal(page.to, 2);
    assert.deepEqual(page.tickets.map((ticket) => ticket.ticket_id), ["new", "mid"]);
    assert.equal(restaurantKitchenShouldRing(null, tickets), false);
    assert.equal(restaurantKitchenShouldRing(new Set(["old", "mid"]), tickets), false);
    assert.equal(
      restaurantKitchenShouldRing(new Set(["old", "mid"]), [
        ...tickets,
        { ticket_id: "arrived", sequence: 4, status: "new", created_at: "2026-12-26T13:00:00.000Z" } as (typeof tickets)[number],
      ]),
      true,
    );
  });

  it("prints Arabic receipts right to left and does not mark cash pending as paid", () => {
    assert.equal(restaurantPrintDirection("ar"), "rtl");
    assert.equal(restaurantPrintDirection("de"), "ltr");
    const html = buildRestaurantReceiptHtml(receipt, {
      t: (key) => key,
      locale: "ar",
      paper: "80mm",
    });
    assert.match(html, /dir="rtl"/);
    assert.match(html, /cash_pending/);
    assert.doesNotMatch(html, /cod_pending/);
    assert.doesNotMatch(html, /class="paid"/);
    const paid = buildRestaurantReceiptHtml({
      ...receipt,
      payment: { method: "online", status: "paid", transaction_ref: "txn-1" },
    }, { t: (key) => key, locale: "en", paper: "a4" });
    assert.match(paid, /class="paid"/);
    assert.match(paid, /txn-1/);
  });

  it("defaults refunds to the remaining balance and rejects an over-refund", () => {
    const paid = parseRestaurantRefundBalance({
      order_id: "order",
      currency: "EGP",
      payment_status: "paid",
      captured: 73,
      refunded: 0,
      reserved: 0,
      remaining: 73,
    });
    assert.equal(paid?.remaining, "73.00");
    assert.equal(restaurantRefundAmountProblem(paid!.remaining, paid!.remaining), null);

    const partial = parseRestaurantRefundBalance([{
      order_id: "order",
      currency: "EGP",
      payment_status: "partially_refunded",
      captured: "73.00",
      refunded: "10.00",
      reserved: "10.00",
      remaining: "63.00",
    }]);
    assert.equal(partial?.refunded, "10.00");
    assert.equal(partial?.remaining, "63.00");
    assert.equal(restaurantRefundAmountProblem("10.00", partial!.remaining), null);
    assert.equal(restaurantRefundAmountProblem("53.00", "53.00"), null);
    assert.equal(restaurantRefundAmountProblem("73.00", partial!.remaining), "refund_exceeds_captured");
    assert.equal(restaurantRefundAmountProblem("0", partial!.remaining), "invalid_refund_amount");
  });
});
