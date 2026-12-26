import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createInstagramCloudAdapter } from "../adapters/instagram/instagram-cloud-adapter.js";
import { createMessengerCloudAdapter } from "../adapters/messenger/messenger-cloud-adapter.js";
import { parseMetaMessagingWebhookEvents } from "../adapters/meta/meta-messaging-webhook.js";
import { createContext, createTestEnvironment } from "../test-utils.js";

function instagramEnv() {
  return createTestEnvironment({
    companyChannel: {
      id: "cc-ig-1",
      companyId: "company-1",
      channelKey: "instagram",
      displayName: "Instagram",
      isEnabled: true,
      provider: "meta",
      configuration: {},
    },
    adapters: [createInstagramCloudAdapter()],
  });
}

function messengerEnv() {
  return createTestEnvironment({
    companyChannel: {
      id: "cc-ms-1",
      companyId: "company-1",
      channelKey: "messenger",
      displayName: "Messenger",
      isEnabled: true,
      provider: "meta",
      configuration: {},
    },
    adapters: [createMessengerCloudAdapter()],
  });
}

describe("Meta unroutable webhook acknowledgement", () => {
  it("parses watermark-only Instagram reads as zero routable events", () => {
    const events = parseMetaMessagingWebhookEvents(
      {
        object: "instagram",
        entry: [
          {
            id: "17841435877386136",
            messaging: [
              {
                sender: { id: "28312734118386048" },
                recipient: { id: "17841435877386136" },
                timestamp: 1710000000000,
                read: { watermark: 1710000000000 },
              },
            ],
          },
        ],
      },
      "instagram",
    );
    assert.equal(events.length, 0);
  });

  it("acknowledges Instagram watermark-only reads without throwing", async () => {
    const env = instagramEnv();
    const response = await env.router.routeWebhook(createContext(), {
      companyId: "company-1",
      companyChannelId: env.companyChannel.id,
      channelKey: "instagram",
      rawPayload: {
        object: "instagram",
        entry: [
          {
            id: "17841435877386136",
            messaging: [
              {
                sender: { id: "28312734118386048" },
                recipient: { id: "17841435877386136" },
                timestamp: 1710000000000,
                read: { watermark: 1710000000000 },
              },
            ],
          },
        ],
      },
      executeAi: false,
    });

    assert.equal(response.kind, "ignored");
    if (response.kind === "ignored") {
      assert.equal(response.reason, "no_routable_events");
    }
    assert.equal(env.incomingMessages.length, 0);
    assert.equal(env.inboundEvents.length, 0);
  });

  it("acknowledges Instagram echo payloads without creating inbound messages", async () => {
    const env = instagramEnv();
    const response = await env.router.routeWebhook(createContext(), {
      companyId: "company-1",
      companyChannelId: env.companyChannel.id,
      channelKey: "instagram",
      rawPayload: {
        object: "instagram",
        entry: [
          {
            id: "17841435877386136",
            messaging: [
              {
                sender: { id: "17841435877386136" },
                recipient: { id: "28312734118386048" },
                timestamp: 1710000000000,
                message: { mid: "mid.echo-1", text: "echo", is_echo: true },
              },
            ],
          },
        ],
      },
      executeAi: false,
    });

    assert.equal(response.kind, "ignored");
    if (response.kind === "ignored") {
      assert.equal(response.reason, "no_routable_events");
    }
    assert.equal(env.incomingMessages.length, 0);
  });

  it("acknowledges Messenger watermark-only reads without throwing", async () => {
    const env = messengerEnv();
    const response = await env.router.routeWebhook(createContext(), {
      companyId: "company-1",
      companyChannelId: env.companyChannel.id,
      channelKey: "messenger",
      rawPayload: {
        object: "page",
        entry: [
          {
            id: "111222333",
            messaging: [
              {
                sender: { id: "user-1" },
                recipient: { id: "111222333" },
                timestamp: 1710000000000,
                read: { watermark: 1710000000000 },
              },
            ],
          },
        ],
      },
      executeAi: false,
    });

    assert.equal(response.kind, "ignored");
    if (response.kind === "ignored") {
      assert.equal(response.reason, "no_routable_events");
    }
    assert.equal(env.incomingMessages.length, 0);
  });

  it("still routes a genuine Instagram text DM after the ACK change", async () => {
    const env = instagramEnv();
    const response = await env.router.routeWebhook(createContext(), {
      companyId: "company-1",
      companyChannelId: env.companyChannel.id,
      channelKey: "instagram",
      rawPayload: {
        object: "instagram",
        entry: [
          {
            id: "17841435877386136",
            messaging: [
              {
                sender: { id: "28312734118386048" },
                recipient: { id: "17841435877386136" },
                timestamp: 1710000000000,
                message: { mid: "mid.hello-ack", text: "hello instagram" },
              },
            ],
          },
        ],
      },
      executeAi: false,
    });

    assert.equal(response.kind, "inbound");
    assert.equal(env.incomingMessages[0]?.content, "hello instagram");
  });
});
