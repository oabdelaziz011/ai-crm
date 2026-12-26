import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isMetaTemplateActivatable,
  metaLanguageCodeForNotificationLanguage,
  normalizeNotificationLanguage,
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

  it("normalizes supported language values and rejects unsupported ones", () => {
    assert.equal(normalizeNotificationLanguage("en"), "en");
    assert.equal(normalizeNotificationLanguage("EN_US"), "en");
    assert.equal(normalizeNotificationLanguage("ar-EG"), "ar");
    assert.equal(normalizeNotificationLanguage("de"), "de");
    assert.equal(normalizeNotificationLanguage("fr"), null);
    assert.equal(normalizeNotificationLanguage(""), null);
    assert.equal(normalizeNotificationLanguage(null), null);
  });

  it("falls back from an unsupported recipient language to the restaurant default, then English", () => {
    assert.deepEqual(
      resolveNotificationLanguagePreference({ preferredLanguage: "fr", restaurantDefaultLanguage: "de" }),
      ["de", "en"],
    );
    assert.deepEqual(
      resolveNotificationLanguagePreference({ preferredLanguage: "fr", restaurantDefaultLanguage: "es" }),
      ["en"],
    );
    assert.deepEqual(
      resolveNotificationLanguagePreference({ preferredLanguage: "", restaurantDefaultLanguage: null }),
      ["en"],
    );
    assert.equal(
      metaLanguageCodeForNotificationLanguage(
        resolveNotificationLanguagePreference({ preferredLanguage: "ar", restaurantDefaultLanguage: "de" })[0] ?? "en",
      ),
      "ar",
    );
    assert.equal(
      metaLanguageCodeForNotificationLanguage(
        resolveNotificationLanguagePreference({ preferredLanguage: "fr", restaurantDefaultLanguage: "en_US" })[0] ?? "en",
      ),
      "en_US",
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
