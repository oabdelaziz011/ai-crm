import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildProductEntityMemoryPatch,
  detectOfferedSelection,
  isSyntheticProductRef,
  matchExplicitProductInUtterance,
  memoryProductFromSkuName,
  normalizeOfferedCatalogRows,
  projectCatalogFocus,
  readEntityMemory,
  resolveProductSearchQuery,
} from "./conversation-entity-memory.js";

const svw = {
  productId: "p-svw",
  sku: "SVW-001",
  name: "Sprint Verify Widget",
  unitPrice: 1500,
  currency: "USD",
};
const ash = {
  productId: "p-ash",
  sku: "ASH-002",
  name: "Atlas Sync Hub",
  unitPrice: 900,
  currency: "USD",
};

describe("resolveProductSearchQuery", () => {
  it("reuses primary instead of residual follow-up tokens", () => {
    for (const utterance of [
      "What's the damage tho?",
      "Is it expensive?",
      "How much would that cost me?",
      "Can you deliver that?",
      "Does it include tax?",
      "Let's get two.",
      "hw much is tht one??",
      "هتدفع كام تقريبا",
    ]) {
      const result = resolveProductSearchQuery({
        utterance,
        utteranceQuery: utterance.replace(/[^\p{L}\p{N}\s]/gu, " ").trim(),
        primary: svw,
        offered: [svw],
      });
      assert.equal(result.action, "search", utterance);
      if (result.action === "search") {
        assert.equal(result.query, "SVW-001", utterance);
      }
    }
  });

  it("resolves ordinal second over residual productQuery", () => {
    const result = resolveProductSearchQuery({
      utterance: "What about the second one?",
      utteranceQuery: "second one",
      primary: svw,
      offered: [svw, ash],
    });
    assert.equal(result.action, "search");
    if (result.action === "search") {
      assert.equal(result.query, "ASH-002");
    }
  });

  it("resolves cheaper comparative from offered prices", () => {
    const result = resolveProductSearchQuery({
      utterance: "I prefer the cheaper one.",
      utteranceQuery: "prefer cheaper one",
      offered: [svw, ash],
    });
    assert.equal(result.action, "search");
    if (result.action === "search") {
      assert.equal(result.query, "ASH-002");
    }
  });

  it("clarifies vague price with no entity context", () => {
    const result = resolveProductSearchQuery({
      utterance: "is that expensive?",
      utteranceQuery: "expensive",
      primary: null,
      offered: [],
    });
    assert.equal(result.action, "clarify");
  });

  it("allows fresh catalog search when no context and query looks like a name", () => {
    const result = resolveProductSearchQuery({
      utterance: "I want Sprint Verify Widget",
      utteranceQuery: "Sprint Verify Widget",
      primary: null,
      offered: [],
    });
    assert.equal(result.action, "search");
    if (result.action === "search") {
      assert.equal(result.query, "Sprint Verify Widget");
    }
  });

  it("matches explicit SKU in utterance even with residual noise", () => {
    const result = resolveProductSearchQuery({
      utterance: "tell me about SVW-001 plz",
      utteranceQuery: "SVW-001",
      primary: ash,
      offered: [svw, ash],
    });
    assert.equal(result.action, "search");
    if (result.action === "search") {
      assert.equal(result.query, "SVW-001");
    }
  });
});

describe("offered selection helpers", () => {
  it("detects first/second/other", () => {
    assert.deepEqual(detectOfferedSelection("the first one"), { kind: "ordinal", index: "first" });
    assert.deepEqual(detectOfferedSelection("What about the second one?"), {
      kind: "ordinal",
      index: "second",
    });
    assert.equal(detectOfferedSelection("the other option")?.kind, "other");
  });

  it("matches explicit product names", () => {
    const hit = matchExplicitProductInUtterance("I need the Atlas Sync Hub today", [svw, ash]);
    assert.equal(hit?.sku, "ASH-002");
  });
});

describe("entity memory projection", () => {
  it("writes entityMemory and catalogFocus together", () => {
    const patch = buildProductEntityMemoryPatch({
      productId: svw.productId,
      sku: svw.sku,
      name: svw.name,
      unitPrice: 1500,
      currency: "USD",
      offered: [svw, ash],
    });
    assert.equal(patch.entityMemory.product?.primary?.sku, "SVW-001");
    assert.equal(patch.catalogFocus.primary?.sku, "SVW-001");
    assert.equal(projectCatalogFocus(patch.entityMemory)?.primary?.sku, "SVW-001");
  });

  it("reads legacy catalogFocus as entity memory", () => {
    const memory = readEntityMemory({
      catalogFocus: {
        primary: svw,
        offered: [svw, ash],
        setAt: "2026-11-29T00:00:00.000Z",
        source: "legacy",
      },
    });
    assert.equal(memory?.product?.primary?.sku, "SVW-001");
    assert.equal(memory?.source, "legacy");
  });

  it("rejects malformed product rows and keeps valid offered", () => {
    const memory = readEntityMemory({
      entityMemory: {
        version: 1,
        updatedAt: "2026-11-29T00:00:00.000Z",
        product: {
          primary: { productId: "", sku: "", name: "" },
          offered: [svw, { productId: "x", sku: "", name: "" }, ash, { sku: "X", name: "Synth" }],
        },
      },
    });
    assert.equal(memory?.product?.primary, undefined);
    assert.deepEqual(
      memory?.product?.offered?.map((p) => p.sku),
      ["SVW-001", "ASH-002", "X"],
    );
    // Empty productId with sku/name is adapted to a synthetic ref, not a fabricated UUID.
    assert.equal(memory?.product?.offered?.[2]?.productId, "sku:X");
  });

  it("drops empty customer/lead ids (cross-customer isolation)", () => {
    const memory = readEntityMemory({
      entityMemory: {
        version: 1,
        updatedAt: "2026-11-29T00:00:00.000Z",
        product: { primary: svw },
        customer: { customerId: "   " },
        lead: { leadId: "" },
      },
    });
    assert.equal(memory?.customer, undefined);
    assert.equal(memory?.lead, undefined);
    assert.equal(memory?.product?.primary?.sku, "SVW-001");
  });

  it("accepts validated customer/lead ids only", () => {
    const memory = readEntityMemory({
      entityMemory: {
        version: 1,
        updatedAt: "2026-11-29T00:00:00.000Z",
        product: { primary: svw },
        customer: { customerId: "cust-1" },
        lead: { leadId: "lead-1" },
      },
    });
    assert.equal(memory?.customer?.customerId, "cust-1");
    assert.equal(memory?.lead?.leadId, "lead-1");
  });

  it("normalizes SKU/name rows to synthetic product refs", () => {
    const rows = normalizeOfferedCatalogRows([
      { name: "Sprint Verify Widget", sku: "SVW-001" },
      { name: "Atlas Sync Hub", sku: "ASH-002" },
    ]);
    assert.equal(rows[0]?.productId, "sku:SVW-001");
    assert.ok(isSyntheticProductRef(rows[0]!.productId));
    assert.equal(memoryProductFromSkuName({ name: "Only Name" })?.productId, "name:Only Name");
  });

  it("prefers entityMemory over stale legacy catalogFocus when both present", () => {
    const memory = readEntityMemory({
      entityMemory: {
        version: 1,
        updatedAt: "2026-11-29T12:00:00.000Z",
        product: { primary: svw },
        source: "fresh",
      },
      catalogFocus: {
        primary: ash,
        setAt: "2026-11-28T00:00:00.000Z",
        source: "stale",
      },
    });
    assert.equal(memory?.product?.primary?.sku, "SVW-001");
    assert.equal(memory?.source, "fresh");
  });
});
