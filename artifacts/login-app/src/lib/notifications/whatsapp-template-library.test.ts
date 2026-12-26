import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  filterWhatsAppTemplateLibrary,
  listWhatsAppTemplateLibrary,
  previewWhatsAppTemplateLibraryEntry,
  whatsappTemplateLibraryInternalName,
  whatsappTemplateLibrarySampleValues,
} from "./whatsapp-template-library.ts";
import { renderPurposeTemplateText } from "./providers/whatsapp/templates/whatsapp-purpose-templates.ts";

describe("whatsapp template library", () => {
  it("keeps restaurant templates categorized and language-specific", () => {
    const entries = listWhatsAppTemplateLibrary(["restaurant_driver_assigned"]);
    assert.deepEqual(entries.map((entry) => entry.internalName), [
      "restaurant_driver_assigned_en",
      "restaurant_driver_assigned_ar",
      "restaurant_driver_assigned_de",
    ]);
    assert.equal(entries.every((entry) => entry.category === "restaurant_driver"), true);
    assert.equal(entries.every((entry) => entry.ownership === "platform"), true);
    assert.equal(entries.every((entry) => entry.metaTemplateName === "valueor_restaurant_driver_assigned"), true);
    assert.equal(whatsappTemplateLibraryInternalName("restaurant_driver_assigned", "ar"), "restaurant_driver_assigned_ar");
    const refunds = listWhatsAppTemplateLibrary(["restaurant_customer_payment_refunded"]);
    assert.equal(refunds.length, 3);
    assert.equal(refunds.every((entry) => entry.category === "payment"), true);
  });

  it("filters the shared library by search, category, and language", () => {
    const entries = listWhatsAppTemplateLibrary();
    const filtered = filterWhatsAppTemplateLibrary(entries, {
      query: "driver assigned",
      category: "restaurant_driver",
      language: "ar",
    });
    assert.deepEqual(filtered.map((entry) => entry.internalName), ["restaurant_driver_assigned_ar"]);
    const preview = previewWhatsAppTemplateLibraryEntry(
      filtered[0]!,
      whatsappTemplateLibrarySampleValues("restaurant_driver_assigned"),
    );
    assert.match(preview, /R-1001/);
    assert.doesNotMatch(preview, /\{\{/);
  });

  it("renders Evolution freeform text without treating it as a Meta approval", () => {
    const text = renderPurposeTemplateText("restaurant_driver_delivery_completed", "de", { orderNumber: "R-9" });
    assert.match(text, /R-9/);
    assert.doesNotMatch(text, /APPROVED/);
  });
});
