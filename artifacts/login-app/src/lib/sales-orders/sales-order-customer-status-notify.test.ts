import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildCustomerOrderStatusMessageLocalized as buildCustomerOrderStatusMessage } from "./sales-order-whatsapp-copy.js";

describe("buildCustomerOrderStatusMessage", () => {
  it("covers required lifecycle statuses as line-oriented English copy", () => {
    const pending = buildCustomerOrderStatusMessage({
      orderNumber: "SO-1",
      status: "pending_approval",
      customerName: "Omar",
      language: "en",
    });
    assert.match(pending, /Order status update/);
    assert.match(pending, /Order: SO-1/);
    assert.match(pending, /Pending approval/);

    const confirmed = buildCustomerOrderStatusMessage({
      orderNumber: "SO-1",
      status: "confirmed",
      customerName: "Omar",
      language: "en",
    });
    assert.match(confirmed, /Confirmed/);

    const ofd = buildCustomerOrderStatusMessage({
      orderNumber: "SO-1",
      status: "out_for_delivery",
      customerName: "Omar",
      language: "en",
    });
    assert.match(ofd, /Handed to delivery/);

    const delivered = buildCustomerOrderStatusMessage({
      orderNumber: "SO-1",
      status: "delivered",
      customerName: "Omar",
      language: "en",
    });
    assert.match(delivered, /Delivered/);
  });

  it("localizes Arabic status lines", () => {
    const msg = buildCustomerOrderStatusMessage({
      orderNumber: "SO-2",
      status: "processing",
      customerName: "أحمد",
      language: "ar",
    });
    assert.match(msg, /تحديث حالة الطلب/);
    assert.match(msg, /تم الاستلام وجاري التجهيز/);
  });
});
