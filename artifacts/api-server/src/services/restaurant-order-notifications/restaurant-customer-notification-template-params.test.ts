import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildRestaurantCustomerNotificationTemplateParams,
  restaurantDriverNotificationTemplateParams,
} from "./restaurant-customer-notification-template-params.js";

describe("restaurant notification template params", () => {
  it("uses the real order total and currency for confirmation templates", () => {
    assert.deepEqual(
      buildRestaurantCustomerNotificationTemplateParams({
        purpose: "restaurant_order_confirmation",
        eventKey: "order_confirmed",
        language: "en",
        order: { orderNumber: "R-1001", total: 125, currency: "EGP", branchName: "Nasr City" },
      }),
      { orderNumber: "R-1001", totalAmount: "125.00 EGP" },
    );
  });

  it("builds a professional receipt from the real invoice and order totals", () => {
    const params = buildRestaurantCustomerNotificationTemplateParams({
      purpose: "restaurant_order_receipt",
      eventKey: "order_confirmed",
      language: "ar",
      order: {
        orderNumber: "3",
        total: 19.56,
        currency: "EGP",
        branchName: "القاهرة",
        customerName: "عمر",
        restaurantName: "ValueOR",
        invoiceNumber: "INV-000047",
        orderedAt: "28 Dec 2026 20:15",
        orderItems: "1x صنف 19.56 EGP",
        subtotal: 19.56,
        discount: 0,
        tax: 0,
        deliveryFee: 0,
        paymentMethod: "cash",
        paymentStatus: "cod_pending",
      },
    });
    assert.equal(params?.invoiceNumber, "INV-000047");
    assert.equal(params?.paymentMethod, "نقداً");
    assert.match(params?.total ?? "", /19\.56 EGP/);
  });

  it("blocks confirmation when currency or total is missing", () => {
    assert.equal(
      buildRestaurantCustomerNotificationTemplateParams({
        purpose: "restaurant_order_confirmation",
        eventKey: "order_confirmed",
        language: "en",
        order: { orderNumber: "R-1001", total: 125, currency: "", branchName: "Nasr City" },
      }),
      null,
    );
  });

  it("uses localized status text and the branch name instead of placeholders", () => {
    assert.deepEqual(
      buildRestaurantCustomerNotificationTemplateParams({
        purpose: "restaurant_customer_order_status",
        eventKey: "kitchen_preparing",
        language: "ar",
        order: { orderNumber: "R-1001", total: 10, currency: "EGP", branchName: "Nasr City" },
      }),
      { orderNumber: "R-1001", orderStatus: "قيد التجهيز" },
    );
    assert.deepEqual(
      buildRestaurantCustomerNotificationTemplateParams({
        purpose: "restaurant_customer_pickup_ready",
        eventKey: "order_ready",
        language: "en",
        order: { orderNumber: "R-1001", total: 10, currency: "EGP", branchName: "Nasr City" },
      }),
      { orderNumber: "R-1001", branchName: "Nasr City" },
    );
    assert.equal(
      buildRestaurantCustomerNotificationTemplateParams({
        purpose: "restaurant_customer_pickup_ready",
        eventKey: "order_ready",
        language: "en",
        order: { orderNumber: "R-1001", total: 10, currency: "EGP", branchName: "" },
      }),
      null,
    );
  });

  it("keeps driver assignment params complete without payment totals", () => {
    const params = restaurantDriverNotificationTemplateParams({
      purpose: "restaurant_driver_assigned",
      language: "en",
      orderNumber: "R-1001",
      branchName: "Nasr City",
      pickupAddress: "12 Abbas",
      deliveryAddress: "8 Makram",
      customerContact: "+201001234567",
      orderSummary: "2x Grill",
      deliveryInstructions: "",
    });
    assert.equal(params?.deliveryInstructions, "None");
    assert.equal("totalAmount" in (params ?? {}), false);
  });

  it("includes delivery details when the order is ready for the driver", () => {
    const params = restaurantDriverNotificationTemplateParams({
      purpose: "restaurant_driver_ready_for_pickup",
      language: "ar",
      orderNumber: "R-1001",
      branchName: "Nasr City",
      pickupAddress: "12 Abbas",
      deliveryAddress: "8 Makram",
      customerContact: "+201001234567",
      orderSummary: "1x Validation Burger",
      deliveryInstructions: "",
    });
    assert.equal(params?.deliveryAddress, "8 Makram");
    assert.equal(params?.customerContact, "+201001234567");
    assert.equal(params?.orderSummary, "1x Validation Burger");
  });

  it("still builds a driver assignment when pickup address and customer phone are missing", () => {
    const params = restaurantDriverNotificationTemplateParams({
      purpose: "restaurant_driver_assigned",
      language: "ar",
      orderNumber: "R-1001",
      branchName: "فرع القاهرة",
      pickupAddress: "",
      deliveryAddress: "",
      customerContact: "",
      orderSummary: "",
      deliveryInstructions: "",
    });
    assert.equal(params?.pickupAddress, "فرع القاهرة");
    assert.equal(params?.customerContact, "غير متاح");
  });
});
