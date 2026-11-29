import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildCatalogFocusPatch,
  catalogFocusSearchKey,
  readCatalogFocus,
  resolveCatalogFollowUpQuery,
} from "./catalog-focus.js";

describe("conversation catalog focus", () => {
  it("reads structured primary product from metadata", () => {
    const focus = readCatalogFocus({
      catalogFocus: {
        primary: { productId: "p1", sku: "SVW-001", name: "Sprint Verify Widget" },
        setAt: "2026-11-29T00:00:00.000Z",
        source: "search_products_unambiguous_match",
      },
    });
    assert.equal(focus?.primary?.sku, "SVW-001");
    assert.equal(catalogFocusSearchKey(focus?.primary), "SVW-001");
  });

  it("prefers structured focus over residual utterance tokens on follow-up", () => {
    const query = resolveCatalogFollowUpQuery({
      catalogFocus: {
        primary: { productId: "p1", sku: "SVW-001", name: "Sprint Verify Widget" },
      },
      utteranceQuery: "plz",
      isFollowUp: true,
    });
    assert.equal(query, "SVW-001");
  });

  it("keeps utterance query when not a follow-up", () => {
    const query = resolveCatalogFollowUpQuery({
      catalogFocus: {
        primary: { productId: "p1", sku: "SVW-001", name: "Sprint Verify Widget" },
      },
      utteranceQuery: "Aurora Buds",
      isFollowUp: false,
    });
    assert.equal(query, "Aurora Buds");
  });

  it("builds a metadata patch without hardcoding product prices", () => {
    const patch = buildCatalogFocusPatch({
      productId: "6ec22958-25ff-4d40-827d-fb1a96756e32",
      sku: "SVW-001",
      name: "Sprint Verify Widget",
      source: "get_product_details_unambiguous",
    });
    assert.equal(patch.catalogFocus.primary?.sku, "SVW-001");
    assert.equal(patch.catalogFocus.primary?.productId, "6ec22958-25ff-4d40-827d-fb1a96756e32");
    assert.ok(patch.catalogFocus.setAt);
  });
});
