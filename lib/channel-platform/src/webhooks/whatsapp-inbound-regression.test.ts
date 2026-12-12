import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createWhatsAppCloudAdapter } from "../adapters/whatsapp/whatsapp-cloud-adapter.js";
import { ValidationError } from "../errors.js";
import { createContext, createTestEnvironment } from "../test-utils.js";

function inboundPayload(message: Record<string, unknown>, contactName = "Jane Customer") {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: "123456789" },
              contacts: [{ profile: { name: contactName }, wa_id: "201011404109" }],
              messages: [message],
            },
          },
        ],
      },
    ],
  };
}

function whatsappEnv() {
  return createTestEnvironment({
    companyChannel: {
      id: "cc-wa-1",
      companyId: "company-1",
      channelKey: "whatsapp",
      displayName: "WhatsApp",
      provider: "meta",
      configuration: { phoneNumberId: "123456789" },
    },
    adapters: [createWhatsAppCloudAdapter()],
    runtimeResponse: "ack",
  });
}

describe("WhatsApp inbound webhook regression", () => {
  it("persists a valid inbound text message on the company conversation", async () => {
    const env = whatsappEnv();
    const response = await env.router.routeWebhook(createContext(), {
      companyId: "company-1",
      companyChannelId: "cc-wa-1",
      channelKey: "whatsapp",
      rawPayload: inboundPayload({
        from: "201011404109",
        id: "wamid.valid-1",
        timestamp: "1710000000",
        type: "text",
        text: { body: "Hello CRM" },
      }),
      executeAi: false,
    });

    assert.equal(response.kind, "inbound");
    assert.equal(env.incomingMessages.length, 1);
    assert.equal(env.incomingMessages[0]?.content, "Hello CRM");
    assert.equal(env.inboundEvents[0]?.idempotency_key, "wamid.valid-1");
  });

  it("creates one conversation for an unknown contact and reuses it for the same sender", async () => {
    const env = whatsappEnv();
    const first = await env.router.routeWebhook(createContext(), {
      companyId: "company-1",
      companyChannelId: "cc-wa-1",
      channelKey: "whatsapp",
      rawPayload: inboundPayload({
        from: "201011404109",
        id: "wamid.contact-1",
        timestamp: "1710000000",
        type: "text",
        text: { body: "first" },
      }),
      executeAi: false,
    });
    const second = await env.router.routeWebhook(createContext(), {
      companyId: "company-1",
      companyChannelId: "cc-wa-1",
      channelKey: "whatsapp",
      rawPayload: inboundPayload({
        from: "201011404109",
        id: "wamid.contact-2",
        timestamp: "1710000001",
        type: "text",
        text: { body: "second" },
      }),
      executeAi: false,
    });

    assert.equal(first.kind, "inbound");
    assert.equal(second.kind, "inbound");
    if (first.kind === "inbound" && second.kind === "inbound") {
      assert.equal(first.result.conversationId, second.result.conversationId);
    }
    assert.equal(env.conversations.length, 1);
  });

  it("ignores a duplicate webhook retry with the same message id", async () => {
    const env = whatsappEnv();
    const payload = inboundPayload({
      from: "201011404109",
      id: "wamid.dup-1",
      timestamp: "1710000000",
      type: "text",
      text: { body: "once" },
    });
    await env.router.routeWebhook(createContext(), {
      companyId: "company-1",
      companyChannelId: "cc-wa-1",
      channelKey: "whatsapp",
      rawPayload: payload,
      executeAi: false,
    });
    const again = await env.router.routeWebhook(createContext(), {
      companyId: "company-1",
      companyChannelId: "cc-wa-1",
      channelKey: "whatsapp",
      rawPayload: payload,
      executeAi: false,
    });
    assert.equal(env.incomingMessages.length, 1);
    assert.equal(again.kind, "inbound");
    if (again.kind === "inbound") assert.equal(again.result.duplicate, true);
  });

  it("acknowledges malformed inbound events without inventing a message id", async () => {
    const env = whatsappEnv();
    const response = await env.router.routeWebhook(createContext(), {
      companyId: "company-1",
      companyChannelId: "cc-wa-1",
      channelKey: "whatsapp",
      rawPayload: inboundPayload({
        from: "201011404109",
        timestamp: "1710000000",
        type: "text",
        text: { body: "missing id" },
      }),
      executeAi: false,
    });
    assert.equal(response.kind, "ignored");
    if (response.kind === "ignored") assert.equal(response.reason, "no_routable_events");
    assert.equal(env.incomingMessages.length, 0);
    assert.equal(env.inboundEvents.length, 0);
  });

  it("rejects a WhatsApp inbound request that has no idempotency key", async () => {
    const env = whatsappEnv();
    await assert.rejects(
      () =>
        env.router.routeInbound(createContext(), {
          companyId: "company-1",
          companyChannelId: "cc-wa-1",
          channelKey: "whatsapp",
          source: "webhook",
          externalThreadId: "201011404109",
          payload: { text: "no id", senderExternalId: "201011404109" },
        }),
      ValidationError,
    );
    assert.equal(env.incomingMessages.length, 0);
  });

  it("does not process a webhook against a different company channel", async () => {
    const env = whatsappEnv();
    await assert.rejects(
      () =>
        env.router.routeWebhook(createContext(), {
          companyId: "company-2",
          companyChannelId: "cc-wa-1",
          channelKey: "whatsapp",
          rawPayload: inboundPayload({
            from: "201011404109",
            id: "wamid.cross-1",
            timestamp: "1710000000",
            type: "text",
            text: { body: "cross company" },
          }),
          executeAi: false,
        }),
    );
    assert.equal(env.incomingMessages.length, 0);
  });
});
