import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  buildRestaurantMenuFoodImagePrompt,
  generateRestaurantMenuItemImage,
  normalizeMenuImageText,
} from "./restaurant-menu-item-image.js";

const client = {} as SupabaseClient;

describe("restaurant menu food image generation", () => {
  it("builds a photorealistic prompt from the dish name and category", () => {
    const prompt = buildRestaurantMenuFoodImagePrompt("تبولة", "السلطات");
    assert.match(prompt, /Photorealistic restaurant food photograph/);
    assert.match(prompt, /تبولة/);
    assert.match(prompt, /السلطات/);
    assert.match(prompt, /No text/);
  });

  it("strips control characters and rejects an empty dish name", async () => {
    assert.equal(normalizeMenuImageText("  حمص\n ", 80), "حمص");
    await assert.rejects(
      () => generateRestaurantMenuItemImage({ client, companyId: "company", name: "   ", category: "سلطات" }),
      /invalid_name/,
    );
  });

  it("returns the first successful OpenAI image and does not call Gemini", async () => {
    const calls: string[] = [];
    const image = await generateRestaurantMenuItemImage(
      { client, companyId: "company", name: "حمص", category: "السلطات" },
      {
        resolveRuntime: async (_companyId, providerKey) => ({
          providerKey,
          model: "test",
          apiKey: "test-key",
          baseUrl: providerKey === "openai" ? "https://api.openai.com/v1" : "https://generativelanguage.googleapis.com/v1beta",
        }),
        fetchImpl: async (url) => {
          calls.push(String(url));
          if (String(url).endsWith("/models")) {
            return new Response(JSON.stringify({ data: [{ id: "gpt-image-2" }] }), { status: 200 });
          }
          return new Response(JSON.stringify({ data: [{ b64_json: "abc123" }] }), { status: 200 });
        },
      },
    );
    assert.equal(image.imageBase64, "abc123");
    assert.equal(image.model, "gpt-image-2");
    assert.equal(calls.length, 2);
    assert.match(calls[1] ?? "", /images\/generations/);
  });
});
