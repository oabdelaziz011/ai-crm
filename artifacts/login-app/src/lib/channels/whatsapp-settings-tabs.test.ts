import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  parseWhatsAppSettingsTab,
  resolveWhatsAppSettingsTab,
  whatsappSettingsTabHref,
} from "./whatsapp-settings-tabs.ts";

describe("whatsapp-settings-tabs", () => {
  it("defaults to overview", () => {
    assert.equal(parseWhatsAppSettingsTab(null), "overview");
    assert.equal(resolveWhatsAppSettingsTab({ search: "" }), "overview");
  });

  it("parses evolution from query and hash", () => {
    assert.equal(resolveWhatsAppSettingsTab({ search: "?tab=evolution" }), "evolution");
    assert.equal(resolveWhatsAppSettingsTab({ search: "", hash: "#evolution" }), "evolution");
  });

  it("builds nest-safe hrefs", () => {
    assert.equal(whatsappSettingsTabHref("evolution"), "~/dashboard/settings/whatsapp?tab=evolution");
    assert.equal(whatsappSettingsTabHref("meta"), "~/dashboard/settings/whatsapp?tab=meta");
  });
});
