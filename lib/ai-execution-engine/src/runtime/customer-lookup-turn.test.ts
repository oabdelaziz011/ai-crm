import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  extractCustomerLookupQuery,
  looksLikeCustomerLookup,
  tryCustomerLookupTurn,
} from "./customer-lookup-turn.js";

describe("customer lookup intent", () => {
  it("detects Arabic and English customer lookup utterances", () => {
    for (const text of [
      "دور على العميل E2E Customer",
      "دور على العميل أو رقم 01055563311",
      "ابحث عن الزبون أحمد",
      "فين العميل رقم +201055563311",
      "search customer Omar",
      "find the customer named Sara",
      "look up customer +201011404109",
      "Kunde suchen Max Mustermann",
    ]) {
      assert.equal(looksLikeCustomerLookup(text), true, text);
    }
  });

  it("does not treat product/price asks as customer lookup", () => {
    for (const text of [
      "بكام الكرسي؟",
      "عايز LOCAL-E2E-CHAIR",
      "search products chair",
      "دور على منتج الكرسي",
    ]) {
      assert.equal(looksLikeCustomerLookup(text), false, text);
    }
  });

  it("extracts name or phone query", () => {
    assert.match(extractCustomerLookupQuery("دور على العميل E2E Customer") ?? "", /E2E Customer/);
    assert.match(extractCustomerLookupQuery("search customer +201055563311") ?? "", /201055563311/);
  });

  it("routes search_customer and never invents unknown customers", async () => {
    const routed: string[] = [];
    const reply = await tryCustomerLookupTurn({
      text: "دور على العميل ZZZ-UNKNOWN-CUSTOMER",
      allowedToolKeys: ["search_customer", "search_products"],
      route: async (toolKey, input) => {
        routed.push(toolKey);
        assert.equal(toolKey, "search_customer");
        assert.match(String(input.query ?? ""), /ZZZ-UNKNOWN-CUSTOMER/);
        return { status: "succeeded", output: { success: true, customers: [] } };
      },
    });
    assert.deepEqual(routed, ["search_customer"]);
    assert.match(reply ?? "", /ملقتش عميل|will not invent/i);
  });

  it("returns known customer without creating records", async () => {
    const reply = await tryCustomerLookupTurn({
      text: "find the customer named E2E Customer",
      allowedToolKeys: ["search_customer"],
      route: async () => ({
        status: "succeeded",
        output: {
          success: true,
          customers: [{ name: "E2E Customer", phoneE164: "+201055563311" }],
        },
      }),
    });
    assert.match(reply ?? "", /E2E Customer/);
    assert.match(reply ?? "", /201055563311/);
  });
});
