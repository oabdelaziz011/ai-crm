import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isMetaTemplateActivatable,
  resolveApprovedNotificationLanguage,
  resolveNotificationLanguagePreference,
} from "./whatsapp-notification-language.ts";

describe("whatsapp notification language", () => {
  it("prefers the recipient language, then the restaurant default, then English", () => {
    assert.deepEqual(
      resolveNotificationLanguagePreference({ preferredLanguage: "ar", restaurantDefaultLanguage: "de" }),
      ["ar", "de", "en"],
    );
  });

  it("selects an approved fallback and never an unapproved language", () => {
    assert.equal(
      resolveApprovedNotificationLanguage({
        preferredLanguage: "ar",
        restaurantDefaultLanguage: "de",
        approvedLanguages: ["en_US", "de"],
      }),
      "de",
    );
    assert.equal(
      resolveApprovedNotificationLanguage({
        preferredLanguage: "ar",
        restaurantDefaultLanguage: "de",
        approvedLanguages: ["en_US"],
      }),
      "en",
    );
    assert.equal(
      resolveApprovedNotificationLanguage({
        preferredLanguage: "ar",
        restaurantDefaultLanguage: "de",
        approvedLanguages: [],
      }),
      null,
    );
  });

  it("activates Meta notifications only for APPROVED templates", () => {
    assert.equal(isMetaTemplateActivatable("APPROVED"), true);
    assert.equal(isMetaTemplateActivatable("PENDING"), false);
    assert.equal(isMetaTemplateActivatable("REJECTED"), false);
    assert.equal(isMetaTemplateActivatable("PAUSED"), false);
    assert.equal(isMetaTemplateActivatable("DISABLED"), false);
    assert.equal(isMetaTemplateActivatable("NOT_CREATED"), false);
  });
});
