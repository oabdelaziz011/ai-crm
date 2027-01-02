import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  defaultCapabilitiesForProvider,
  wrapLegacyProviderAsEnterprise,
} from "./enterprise-provider-bridge.js";
import type { AIProvider } from "./provider-contract.js";
import type { GenerateInput, GenerateResult } from "../types.js";

describe("enterprise provider bridge tool-result injection", () => {
  it("forwards the current tool messages even when metadata still has the original chatMessages", async () => {
    let seen: GenerateInput | null = null;
    const provider = {
      key: "openai",
      validateConfiguration: () => ({ valid: true, errors: [] }),
      async generate(input: GenerateInput) {
        seen = input;
        const result: GenerateResult = {
          text: "Validation Burger is 50 SAR.",
          model: "gpt-4o",
          providerKey: "openai",
          finishReason: "stop",
          tokenUsage: { prompt_tokens: 10, completion_tokens: 6, total_tokens: 16 },
        };
        return result;
      },
    } as AIProvider;
    const bridge = wrapLegacyProviderAsEnterprise(provider, defaultCapabilitiesForProvider("openai"));

    await bridge.chatCompletion({
      model: "gpt-4o",
      messages: [
        { role: "system", content: "RESTAURANT BRIEFING" },
        { role: "user", content: "اعرض المنيو" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "call-menu", name: "restaurant_browse_menu", arguments: {} }],
        },
        {
          role: "tool",
          content: JSON.stringify({ success: true, items: [{ name: "Validation Burger", price: 50 }] }),
          toolCallId: "call-menu",
        },
      ],
      metadata: {
        chatMessages: [
          { role: "system", content: "RESTAURANT BRIEFING" },
          { role: "user", content: "اعرض المنيو" },
        ],
      },
    });

    const chatMessages = seen?.metadata?.chatMessages ?? [];
    assert.equal(chatMessages.length, 4);
    assert.equal(chatMessages[3]?.role, "tool");
    assert.equal(chatMessages[3]?.tool_call_id, "call-menu");
    assert.match(String(chatMessages[3]?.content ?? ""), /Validation Burger/);
  });
});
