import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  collectSalesOrderFields,
  looksLikeExplicitOrderConfirmation,
  trySalesOrderTurn,
} from "./sales-order-turn.js";

const FOCUS = {
  productId: "prod-1",
  name: "Chair",
  sku: "LOCAL-E2E-CHAIR",
};

describe("sales order deterministic turn", () => {
  it("requires confirmation before create", async () => {
    const routed: string[] = [];
    const reply = await trySalesOrderTurn({
      text: "التوصيل محافظة Cairo المنطقة Nasr City العنوان شارع 1 الاسم Omar الموبايل 01055509931 كمية 1 LOCAL-E2E-CHAIR",
      conversationTexts: [
        "عايز أطلب LOCAL-E2E-CHAIR",
        "الاسم Omar الموبايل 01055509931",
        "التوصيل محافظة Cairo المنطقة Nasr City العنوان شارع 1",
      ],
      allowedToolKeys: ["validate_delivery_zone", "preview_sales_order", "create_sales_order"],
      focusProduct: FOCUS,
      route: async (toolKey) => {
        routed.push(toolKey);
        if (toolKey === "validate_delivery_zone") {
          return { status: "succeeded", output: { success: true, supported: true } };
        }
        if (toolKey === "preview_sales_order") {
          return {
            status: "succeeded",
            output: { ok: true, totalAmount: 1535, currency: "EGP" },
          };
        }
        throw new Error("create must not run without confirmation");
      },
    });
    assert.deepEqual(routed, ["validate_delivery_zone", "preview_sales_order"]);
    assert.match(reply ?? "", /مراجعة الطلب|preview|تأكيد/i);
    assert.equal(looksLikeExplicitOrderConfirmation(reply ?? ""), false);
  });

  it("creates after explicit confirmation", async () => {
    const routed: string[] = [];
    const reply = await trySalesOrderTurn({
      text: "أأكد صراحة الآن إنشاء الطلب customerConfirmed true",
      conversationTexts: [
        "عايز أطلب LOCAL-E2E-CHAIR كمية 1",
        "الاسم Omar الموبايل 01055509931",
        "محافظة Cairo المنطقة Nasr City العنوان شارع الاختبار",
        "أأكد صراحة الآن إنشاء الطلب customerConfirmed true",
      ],
      allowedToolKeys: ["validate_delivery_zone", "preview_sales_order", "create_sales_order"],
      focusProduct: FOCUS,
      route: async (toolKey) => {
        routed.push(toolKey);
        if (toolKey === "validate_delivery_zone") {
          return { status: "succeeded", output: { success: true, supported: true } };
        }
        if (toolKey === "preview_sales_order") {
          return { status: "succeeded", output: { ok: true, totalAmount: 1535, currency: "EGP" } };
        }
        if (toolKey === "create_sales_order") {
          return {
            status: "succeeded",
            output: { ok: true, orderNumber: "SO-1", alreadyExisted: false },
          };
        }
        return { status: "failed", output: null };
      },
    });
    assert.deepEqual(routed, [
      "validate_delivery_zone",
      "preview_sales_order",
      "create_sales_order",
    ]);
    assert.match(reply ?? "", /SO-1|اتعمل الطلب/);
  });

  it("rejects unsupported zone without create", async () => {
    const routed: string[] = [];
    const reply = await trySalesOrderTurn({
      text: "التوصيل محافظة Aswan المنطقة Unknown العنوان شارع 1 الاسم Omar الموبايل 01055509931 LOCAL-E2E-CHAIR",
      conversationTexts: [
        "عايز أطلب LOCAL-E2E-CHAIR",
        "الاسم Omar الموبايل 01055509931",
        "محافظة Aswan المنطقة Unknown العنوان شارع 1",
      ],
      allowedToolKeys: ["validate_delivery_zone", "preview_sales_order", "create_sales_order"],
      focusProduct: FOCUS,
      route: async (toolKey) => {
        routed.push(toolKey);
        assert.equal(toolKey, "validate_delivery_zone");
        return {
          status: "succeeded",
          output: { success: false, supported: false, message: "zone unsupported" },
        };
      },
    });
    assert.deepEqual(routed, ["validate_delivery_zone"]);
    assert.match(reply ?? "", /unsupported|مش مدعوم/i);
  });

  it("asks for missing address fields", async () => {
    const reply = await trySalesOrderTurn({
      text: "عايز أطلب LOCAL-E2E-CHAIR",
      conversationTexts: ["عايز أطلب LOCAL-E2E-CHAIR"],
      allowedToolKeys: ["validate_delivery_zone", "preview_sales_order", "create_sales_order"],
      focusProduct: FOCUS,
      route: async () => {
        throw new Error("should not route");
      },
    });
    assert.match(reply ?? "", /ناقص|need/i);
  });

  it("reports duplicate without creating again", async () => {
    const reply = await trySalesOrderTurn({
      text: "أأكد صراحة customerConfirmed true",
      conversationTexts: [
        "LOCAL-E2E-CHAIR كمية 1 الاسم Omar الموبايل 01055509931 محافظة Cairo المنطقة Nasr City العنوان شارع 1",
        "أأكد صراحة customerConfirmed true",
      ],
      allowedToolKeys: ["validate_delivery_zone", "preview_sales_order", "create_sales_order"],
      focusProduct: FOCUS,
      route: async (toolKey) => {
        if (toolKey === "validate_delivery_zone") {
          return { status: "succeeded", output: { success: true, supported: true } };
        }
        if (toolKey === "preview_sales_order") {
          return { status: "succeeded", output: { ok: true, totalAmount: 1, currency: "EGP" } };
        }
        return {
          status: "succeeded",
          output: { ok: true, orderNumber: "SO-DUP", alreadyExisted: true },
        };
      },
    });
    assert.match(reply ?? "", /already|مكررة|مسجّل/);
  });

  it("collects fields across multi-turn history", () => {
    const fields = collectSalesOrderFields({
      texts: [
        "عايز أطلب LOCAL-E2E-CHAIR",
        "الاسم Phase1 الموبايل 01055509931",
        "محافظة Cairo المنطقة مدينة نصر العنوان شارع الاختبار ملاحظات RUN1",
        "أأكد صراحة الآن",
      ],
      focusProduct: FOCUS,
    });
    assert.equal(fields.confirmed, true);
    assert.equal(fields.governorate, "Cairo");
    assert.equal(fields.zoneName, "Nasr City");
    assert.ok(fields.deliveryAddress);
  });

  it("continues order collection on name/phone follow-up turns", async () => {
    const routed: string[] = [];
    const reply = await trySalesOrderTurn({
      text: "الاسم Omar الموبايل 01055509931",
      conversationTexts: ["عايز أطلب LOCAL-E2E-CHAIR", "الاسم Omar الموبايل 01055509931"],
      allowedToolKeys: ["validate_delivery_zone", "preview_sales_order", "create_sales_order"],
      focusProduct: FOCUS,
      route: async () => {
        routed.push("x");
        throw new Error("should ask for missing delivery fields only");
      },
    });
    assert.deepEqual(routed, []);
    assert.match(reply ?? "", /governorate|zoneName|deliveryAddress|ناقص/i);
  });
});
