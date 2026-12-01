import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildSalesOrderConfirmationFingerprint } from "./create-sales-order-from-conversation.js";

const base = {
  conversationId: "conv-1",
  customerPhone: "+201000000001",
  governorate: "Cairo",
  zoneName: "Nasr City",
  deliveryAddress: "12 Test Street",
  items: [{ productId: "prod-a", quantity: 2 }],
};

describe("buildSalesOrderConfirmationFingerprint", () => {
  it("fingerprint reflects conversation + phone + zone + address + items", () => {
    const fp = buildSalesOrderConfirmationFingerprint(base);
    assert.match(fp, /^[a-f0-9]{48}$/);
    const fp2 = buildSalesOrderConfirmationFingerprint({
      ...base,
      customerPhone: "+201099999999",
    });
    assert.notEqual(fp, fp2);
    const fp3 = buildSalesOrderConfirmationFingerprint({
      ...base,
      conversationId: "conv-2",
    });
    assert.notEqual(fp, fp3);
  });

  it("same cart different address yields different fingerprint", () => {
    const a = buildSalesOrderConfirmationFingerprint(base);
    const b = buildSalesOrderConfirmationFingerprint({
      ...base,
      deliveryAddress: "99 Other Street",
    });
    assert.notEqual(a, b);
  });

  it("same cart different conversation yields different fingerprint", () => {
    const a = buildSalesOrderConfirmationFingerprint(base);
    const b = buildSalesOrderConfirmationFingerprint({
      ...base,
      conversationId: "conv-other",
    });
    assert.notEqual(a, b);
  });

  it("same inputs yield identical fingerprint", () => {
    const a = buildSalesOrderConfirmationFingerprint(base);
    const b = buildSalesOrderConfirmationFingerprint({ ...base });
    assert.equal(a, b);
  });

  it("item order is independent (sorted in payload)", () => {
    const a = buildSalesOrderConfirmationFingerprint({
      ...base,
      items: [
        { productId: "prod-z", quantity: 1 },
        { productId: "prod-a", quantity: 2 },
      ],
    });
    const b = buildSalesOrderConfirmationFingerprint({
      ...base,
      items: [
        { productId: "prod-a", quantity: 2 },
        { productId: "prod-z", quantity: 1 },
      ],
    });
    assert.equal(a, b);
  });

  it("normalizes phone and location fields to lowercase", () => {
    const lower = buildSalesOrderConfirmationFingerprint({
      conversationId: "conv-1",
      customerPhone: "+201000000001",
      governorate: "cairo",
      zoneName: "nasr city",
      deliveryAddress: "12 test street",
      items: [{ productId: "prod-a", quantity: 1 }],
    });
    const mixed = buildSalesOrderConfirmationFingerprint({
      conversationId: "conv-1",
      customerPhone: "+201000000001",
      governorate: "Cairo",
      zoneName: "Nasr City",
      deliveryAddress: "12 Test Street",
      items: [{ productId: "prod-a", quantity: 1 }],
    });
    assert.equal(lower, mixed);
  });
});