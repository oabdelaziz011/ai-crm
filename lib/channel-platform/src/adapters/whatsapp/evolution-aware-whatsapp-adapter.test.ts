import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ValidationError } from "../../errors.js";
import type { ChannelAdapterContext, ChannelAdapterPort } from "../../ports/channel-adapter-port.js";
import { createEvolutionAwareWhatsAppAdapter } from "./evolution-aware-whatsapp-adapter.js";

const ctx = {
  companyChannel: { companyId: "company-a", id: "ch-1" },
} as ChannelAdapterContext;

function stubMeta(sendCalls: unknown[]): ChannelAdapterPort {
  return {
    channelKey: "whatsapp",
    parseWebhookEvents: () => [],
    parseWebhook: () => ({}) as never,
    normalizeInbound: () => ({}) as never,
    formatOutbound: () => ({}),
    sendOutbound: async (_ctx, payload) => {
      sendCalls.push(payload);
      return { externalMessageId: "meta-1", providerResponse: {} };
    },
  };
}

describe("EvolutionAwareWhatsAppAdapter — no silent Meta fallback", () => {
  it("uses Meta only when active provider is meta_cloud", async () => {
    const metaCalls: unknown[] = [];
    const evoFetches: string[] = [];
    const adapter = createEvolutionAwareWhatsAppAdapter({
      meta: stubMeta(metaCalls) as never,
      resolveActiveProvider: async () => "meta_cloud",
      resolveEvolutionCredentials: async () => null,
      fetchFn: async (url) => {
        evoFetches.push(String(url));
        return new Response("{}", { status: 500 });
      },
    });
    await adapter.sendOutbound(ctx, { payload: { to: "201000000000", type: "text", text: { body: "hi" } } });
    assert.equal(metaCalls.length, 1);
    assert.equal(evoFetches.length, 0);
  });

  it("sends via Evolution when active and credentials exist", async () => {
    const metaCalls: unknown[] = [];
    const adapter = createEvolutionAwareWhatsAppAdapter({
      meta: stubMeta(metaCalls) as never,
      resolveActiveProvider: async () => "evolution_api",
      resolveEvolutionCredentials: async () => ({
        baseUrl: "http://evo.test",
        apiKey: "k",
        instanceName: "inst",
      }),
      fetchFn: async () =>
        new Response(JSON.stringify({ key: { id: "evo-msg-1" } }), { status: 200 }),
    });
    const result = await adapter.sendOutbound(ctx, {
      payload: { to: "201000000000", type: "text", text: { body: "hi" } },
    });
    assert.equal(metaCalls.length, 0);
    assert.equal(result.externalMessageId, "evo-msg-1");
  });

  it("throws when Evolution is active but credentials missing — does not call Meta", async () => {
    const metaCalls: unknown[] = [];
    const adapter = createEvolutionAwareWhatsAppAdapter({
      meta: stubMeta(metaCalls) as never,
      resolveActiveProvider: async () => "evolution_api",
      resolveEvolutionCredentials: async () => null,
    });
    await assert.rejects(
      () =>
        adapter.sendOutbound(ctx, {
          payload: { to: "201000000000", type: "text", text: { body: "hi" } },
        }),
      ValidationError,
    );
    assert.equal(metaCalls.length, 0);
  });

  it("throws on Evolution HTTP failure — does not call Meta", async () => {
    const metaCalls: unknown[] = [];
    const adapter = createEvolutionAwareWhatsAppAdapter({
      meta: stubMeta(metaCalls) as never,
      resolveActiveProvider: async () => "evolution_api",
      resolveEvolutionCredentials: async () => ({
        baseUrl: "http://evo.test",
        apiKey: "k",
        instanceName: "inst",
      }),
      fetchFn: async () =>
        new Response(JSON.stringify({ message: "instance offline" }), { status: 503 }),
    });
    await assert.rejects(
      () =>
        adapter.sendOutbound(ctx, {
          payload: { to: "201000000000", type: "text", text: { body: "hi" } },
        }),
      /instance offline|Evolution send failed/i,
    );
    assert.equal(metaCalls.length, 0);
  });

  it("sends a published menu image through Evolution media without calling Meta", async () => {
    const metaCalls: unknown[] = [];
    const bodies: unknown[] = [];
    const adapter = createEvolutionAwareWhatsAppAdapter({
      meta: stubMeta(metaCalls) as never,
      resolveActiveProvider: async () => "evolution_api",
      resolveEvolutionCredentials: async () => ({
        baseUrl: "http://evo.test",
        apiKey: "k",
        instanceName: "inst",
      }),
      fetchFn: async (url, init) => {
        bodies.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
        return new Response(JSON.stringify({ key: { id: "evo-media-1" } }), { status: 200 });
      },
    });
    const result = await adapter.sendOutbound(ctx, {
      payload: {
        to: "201000000000",
        type: "image",
        image: { link: "https://cdn.example/menu.jpg", caption: "Menu page 1" },
      },
    });
    assert.equal(metaCalls.length, 0);
    assert.equal(result.externalMessageId, "evo-media-1");
    assert.match(String((bodies[0] as { url: string }).url), /sendMedia/);
  });

  it("never dual-sends template/media via Meta while Evolution is active", async () => {
    const metaCalls: unknown[] = [];
    const adapter = createEvolutionAwareWhatsAppAdapter({
      meta: stubMeta(metaCalls) as never,
      resolveActiveProvider: async () => "evolution_api",
      resolveEvolutionCredentials: async () => ({
        baseUrl: "http://evo.test",
        apiKey: "k",
        instanceName: "inst",
      }),
    });
    await assert.rejects(
      () =>
        adapter.sendOutbound(ctx, {
          payload: { to: "201000000000", type: "template", template: { name: "hello_world" } },
        }),
      /not sent via Meta/i,
    );
    assert.equal(metaCalls.length, 0);
  });

  it("does not fall back to Meta when active provider is none", async () => {
    const metaCalls: unknown[] = [];
    const adapter = createEvolutionAwareWhatsAppAdapter({
      meta: stubMeta(metaCalls) as never,
      resolveActiveProvider: async () => "none",
      resolveEvolutionCredentials: async () => null,
    });
    await assert.rejects(
      () =>
        adapter.sendOutbound(ctx, {
          payload: { to: "201000000000", type: "text", text: { body: "hi" } },
        }),
      /No active WhatsApp provider/i,
    );
    assert.equal(metaCalls.length, 0);
  });
});
