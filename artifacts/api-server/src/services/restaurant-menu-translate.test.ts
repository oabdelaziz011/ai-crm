import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  normalizeRestaurantMenuTranslation,
  translateRestaurantMenuItem,
} from "./restaurant-menu-translate.js";

const client = {} as SupabaseClient;

describe("restaurant menu translation", () => {
  it("keeps the source language text and fills the other menu languages", () => {
    const translations = normalizeRestaurantMenuTranslation(
      {
        ar: { name: "برجر", description: "لحم مشوي" },
        en: { name: "Burger", description: "Grilled beef" },
        de: { name: "Burger", description: "Gegrilltes Rindfleisch" },
      },
      "ar",
      "برجر",
      "لحم مشوي",
    );
    assert.equal(translations.ar.name, "برجر");
    assert.equal(translations.en.name, "Burger");
    assert.equal(translations.de.description, "Gegrilltes Rindfleisch");
  });

  it("rejects an empty item name", async () => {
    await assert.rejects(
      () => translateRestaurantMenuItem({
        client,
        companyId: "company",
        userId: null,
        sourceLanguage: "en",
        name: "   ",
        description: "",
      }),
      /invalid_name/,
    );
  });

  it("returns the model translation for Arabic, English, and German", async () => {
    const result = await translateRestaurantMenuItem(
      {
        client,
        companyId: "company",
        userId: null,
        sourceLanguage: "en",
        name: "Validation Burger",
        description: "Browser validation item",
      },
      {
        resolveRuntime: async () => ({
          providerKey: "openai",
          model: "test",
          apiKey: "test-key",
          baseUrl: "https://api.openai.com/v1",
        }),
        complete: async () => ({
          text: JSON.stringify({
            ar: { name: "برجر التحقق", description: "صنف تحقق للمتصفح" },
            en: { name: "Changed", description: "Changed" },
            de: { name: "Validierungsburger", description: "Browser-Validierungsartikel" },
          }),
          usage: { inputTokens: 10, outputTokens: 20, totalTokens: 30 },
        }),
      },
    );
    assert.equal(result.translations.en.name, "Validation Burger");
    assert.equal(result.translations.ar.name, "برجر التحقق");
    assert.equal(result.translations.de.name, "Validierungsburger");
    assert.equal(result.usage.totalTokens, 30);
  });
});
