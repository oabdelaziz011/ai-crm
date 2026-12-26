import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseRestaurantCartPrice,
  parseRestaurantOrderDetail,
  restaurantAddressText,
  restaurantDisplayedPriceChanged,
  restaurantFulfillmentCanTransition,
  restaurantFulfillmentStatusLabelKey,
  restaurantFulfillmentStatusTransitions,
  restaurantOrderCanTransition,
  restaurantOrderStatusLabelKey,
  restaurantOrderStatusTransitions,
  restaurantOrderingAccessDenied,
  restaurantOrderingErrorKey,
  restaurantPaymentDisplayKey,
  restaurantPaymentStatusLabelKey,
  parseRestaurantZonePriority,
  restaurantTaxModeLabelKey,
} from "./restaurant-ordering.ts";

describe("restaurant ordering helpers", () => {
  it("follows the order status graph and stops at terminal statuses", () => {
    assert.deepEqual(restaurantOrderStatusTransitions("pending"), ["confirmed", "cancelled"]);
    assert.deepEqual(restaurantOrderStatusTransitions("confirmed"), ["preparing", "cancelled"]);
    assert.deepEqual(restaurantOrderStatusTransitions("preparing"), ["ready", "cancelled"]);
    assert.deepEqual(restaurantOrderStatusTransitions("ready"), ["out_for_delivery", "completed", "cancelled"]);
    assert.deepEqual(restaurantOrderStatusTransitions("out_for_delivery"), ["completed", "cancelled"]);
    assert.deepEqual(restaurantOrderStatusTransitions("completed"), []);
    assert.deepEqual(restaurantOrderStatusTransitions("cancelled"), []);
    assert.deepEqual(restaurantOrderStatusTransitions("delivered"), []);
    assert.equal(restaurantOrderCanTransition("pending", "confirmed"), true);
    assert.equal(restaurantOrderCanTransition("pending", "preparing"), false);
    assert.equal(restaurantOrderCanTransition("completed", "cancelled"), false);
  });

  it("blocks pickup and delivery from each other's fulfillment steps", () => {
    assert.deepEqual(restaurantFulfillmentStatusTransitions("preparing", "pickup"), [
      "ready_for_pickup",
      "cancelled",
    ]);
    assert.deepEqual(restaurantFulfillmentStatusTransitions("preparing", "delivery"), [
      "out_for_delivery",
      "cancelled",
    ]);
    assert.equal(restaurantFulfillmentCanTransition("preparing", "out_for_delivery", "pickup"), false);
    assert.equal(restaurantFulfillmentCanTransition("preparing", "ready_for_pickup", "delivery"), false);
    assert.equal(restaurantFulfillmentCanTransition("ready_for_pickup", "delivered", "pickup"), true);
    assert.deepEqual(restaurantFulfillmentStatusTransitions("delivered", "delivery"), []);
    assert.deepEqual(restaurantFulfillmentStatusTransitions("pending", null), ["preparing", "cancelled"]);
  });

  it("maps statuses and known RPC errors onto translation keys", () => {
    assert.equal(restaurantOrderStatusLabelKey("out_for_delivery"), "restaurantOrders.statuses.out_for_delivery");
    assert.equal(restaurantFulfillmentStatusLabelKey("ready_for_pickup"), "restaurantOrders.statuses.ready_for_pickup");
    assert.equal(restaurantPaymentStatusLabelKey("cod_pending"), "restaurantOrders.payments.cod_pending");
    assert.equal(restaurantPaymentDisplayKey({ payment_status: "cod_pending", payment_method: "cash", order_type: "takeaway" }), "restaurantOrders.payments.cash_pending");
    assert.equal(restaurantPaymentDisplayKey({ payment_status: "cod_pending", payment_method: "cash", order_type: "delivery" }), "restaurantOrders.payments.cod_pending");
    assert.equal(restaurantPaymentDisplayKey({ payment_status: "paid", payment_method: "cash", order_type: "takeaway" }), "restaurantOrders.payments.paid");
    assert.equal(restaurantOrderStatusLabelKey("shipped"), null);
    assert.equal(restaurantTaxModeLabelKey(null), "restaurantOrders.taxModes.none");
    assert.equal(restaurantTaxModeLabelKey("exclusive"), "restaurantOrders.taxModes.exclusive");
    assert.equal(restaurantOrderingErrorKey("module_disabled"), "restaurantOrders.errors.moduleDisabled");
    assert.equal(restaurantOrderingErrorKey("restaurant_orders_forbidden"), "restaurantOrders.errors.forbidden");
    assert.equal(restaurantOrderingErrorKey("zone_forbidden"), "restaurantOrders.errors.forbidden");
    assert.equal(
      restaurantOrderingErrorKey("item_unavailable_at_branch"),
      "restaurantOrders.errors.itemUnavailable",
    );
    assert.equal(restaurantOrderingErrorKey("payment_unavailable"), "restaurantOrders.errors.paymentUnavailable");
    assert.equal(restaurantOrderingErrorKey("payment_not_cod_pending"), "restaurantOrders.errors.notCod");
    assert.equal(restaurantOrderingErrorKey("invalid_status_transition"), "restaurantOrders.errors.invalidStatus");
    assert.equal(restaurantOrderingErrorKey("connection reset"), null);
    assert.equal(restaurantOrderingAccessDenied("restaurant_orders_forbidden"), true);
    assert.equal(restaurantOrderingAccessDenied("zone_forbidden"), false);
  });

  it("reads order detail and compares displayed totals in cents", () => {
    const detail = parseRestaurantOrderDetail({
      order: { id: "order-1", order_number: "R-1" },
      items: [{ id: "line-1", product_name: "Shawarma" }],
    });
    assert.equal(detail?.order.order_number, "R-1");
    assert.equal(detail?.items[0]?.product_name, "Shawarma");
    assert.equal(parseRestaurantOrderDetail({ items: [] }), null);
    assert.equal(parseRestaurantOrderDetail(null), null);

    const price = parseRestaurantCartPrice({
      currency: "EGP",
      subtotal: "20.00",
      delivery_fee: "5.00",
      tax_mode: "exclusive",
      tax_percent: "10",
      tax_amount: "2.50",
      total: "27.50",
      items: [{ product_name: "Shawarma", quantity: 1 }],
    });
    assert.equal(price?.total, "27.50");
    assert.equal(price?.items.length, 1);
    assert.equal(parseRestaurantCartPrice({ currency: "EGP" }), null);

    assert.equal(restaurantDisplayedPriceChanged("10.00", "10.00"), false);
    assert.equal(restaurantDisplayedPriceChanged("10.00", "10.50"), true);
    assert.equal(restaurantDisplayedPriceChanged(null, "10.00"), false);
    assert.equal(restaurantAddressText({ line1: "12 Nile", notes: "  " }), "12 Nile");
    assert.equal(restaurantAddressText(null), null);
  });

  it("parses coverage priority as a non-negative integer", () => {
    assert.equal(parseRestaurantZonePriority(""), 0);
    assert.equal(parseRestaurantZonePriority("0"), 0);
    assert.equal(parseRestaurantZonePriority("3"), 3);
    assert.equal(parseRestaurantZonePriority("-1"), null);
    assert.equal(parseRestaurantZonePriority("1.5"), null);
    assert.equal(parseRestaurantZonePriority("high"), null);
  });
});
