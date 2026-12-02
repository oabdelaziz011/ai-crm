import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyCompoundClause,
  hasCompoundMixedSalesIntents,
  planCompoundSalesTurn,
  splitCustomerClauses,
  tryCompoundSalesTurn,
} from "./compound-sales-turn-planner.js";

describe("compound-sales-turn-planner", () => {
  it("splits identity+product and price+demo compounds", () => {
    assert.deepEqual(splitCustomerClauses("انت مين وفيه كرسي؟"), ["انت مين", "فيه كرسي"]);
    const priceDemo = splitCustomerClauses("كام سعر الكرسي وعاملين ديمو امتى؟");
    assert.equal(priceDemo.length, 2);
    assert.match(priceDemo[0]!, /سعر|كرسي/);
    assert.match(priceDemo[1]!, /ديمو/);
  });

  it("classifies mixed intents for Phase-1 sales compounds", () => {
    const identityProduct = planCompoundSalesTurn("انت مين وفيه كرسي؟");
    assert.equal(identityProduct.isMixed, true);
    assert.ok(identityProduct.clauses.some((c) => c.intent === "identity"));
    assert.ok(identityProduct.clauses.some((c) => c.intent === "product"));

    const priceDemo = planCompoundSalesTurn("كام سعر الكرسي وعاملين ديمو امتى؟");
    assert.equal(priceDemo.isMixed, true);
    assert.ok(priceDemo.clauses.some((c) => c.intent === "product"));
    assert.ok(priceDemo.clauses.some((c) => c.intent === "demo"));

    assert.equal(hasCompoundMixedSalesIntents("عايز ديمو"), false);
    assert.equal(hasCompoundMixedSalesIntents("انت مين"), false);
  });

  it("tryCompoundSalesTurn answers identity then product without sticky demo pitch", async () => {
    const routed: string[] = [];
    const reply = await tryCompoundSalesTurn({
      text: "انت مين وفيه كرسي؟",
      allowedToolKeys: ["search_products", "create_demo_booking"],
      capabilityLines: ["معرفة المنتجات بالاسم أو الرمز"],
      focusProduct: { productId: "chair-1", name: "كرسي مكتب", sku: "LOCAL-E2E-CHAIR" },
      route: async (toolKey, toolInput) => {
        routed.push(toolKey);
        assert.equal(toolKey, "search_products");
        assert.match(String(toolInput.query ?? ""), /كرسي/);
        return {
          status: "succeeded",
          output: {
            success: true,
            found: true,
            products: [
              {
                productId: "chair-1",
                name: "كرسي مكتب",
                sku: "LOCAL-E2E-CHAIR",
                price: { status: "listed", amount: 500, currency: "EGP" },
              },
            ],
          },
        };
      },
    });
    assert.ok(reply);
    assert.match(reply!, /المساعد الذكي/);
    assert.match(reply!, /LOCAL-E2E-CHAIR|كرسي مكتب/);
    assert.deepEqual(routed, ["search_products"]);
    assert.doesNotMatch(reply!, /اليوم والساعة/);
  });

  it("tryCompoundSalesTurn answers product price then asks demo day/time", async () => {
    const routed: string[] = [];
    const reply = await tryCompoundSalesTurn({
      text: "كام سعر الكرسي وعاملين ديمو امتى؟",
      allowedToolKeys: ["search_products", "create_demo_booking", "list_demo_types"],
      capabilityLines: [],
      focusProduct: { productId: "chair-1", name: "كرسي مكتب", sku: "LOCAL-E2E-CHAIR" },
      route: async (toolKey, toolInput) => {
        routed.push(toolKey);
        if (toolKey === "search_products") {
          assert.match(String(toolInput.query ?? ""), /كرسي|سعر/);
          return {
            status: "succeeded",
            output: {
              success: true,
              found: true,
              products: [
                {
                  name: "كرسي مكتب",
                  sku: "LOCAL-E2E-CHAIR",
                  price: { status: "listed", amount: 500, currency: "EGP" },
                },
              ],
            },
          };
        }
        throw new Error(`unexpected ${toolKey}`);
      },
    });
    assert.ok(reply);
    assert.match(reply!, /500|LOCAL-E2E-CHAIR|كرسي/);
    assert.match(reply!, /اليوم والساعة|day and the start time|Tag und die Uhrzeit/i);
    assert.deepEqual(routed, ["search_products"]);
  });

  it("classifyCompoundClause keeps pure demo as demo", () => {
    assert.equal(classifyCompoundClause("عايز ديمو"), "demo");
    assert.equal(classifyCompoundClause("عاملين ديمو امتى"), "demo");
    assert.equal(classifyCompoundClause("انت مين"), "identity");
    assert.equal(classifyCompoundClause("كام سعر الكرسي"), "product");
  });
});
