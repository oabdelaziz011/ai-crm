import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { WhatsAppProvider } from "./whatsapp-provider.ts";
import { WhatsAppQueueConsumer } from "./whatsapp-queue-consumer.ts";
import { WhatsAppRenderer } from "../renderer/whatsapp-renderer.ts";
import { WhatsAppDeliveryLogRepository } from "./whatsapp-delivery-log-repository.ts";
import type { CompanyWhatsAppSettings, WhatsAppTransport } from "../types/whatsapp-types.ts";

const settings: CompanyWhatsAppSettings = {
  companyId: "company-test",
  enabled: true,
  provider: "meta_cloud",
  accessToken: "fake-token",
  phoneNumberId: "fake-phone",
  businessAccountId: "fake-business",
  webhookVerifyToken: "fake-verify",
  apiVersion: "v21.0",
  appSecret: "",
  webhookCallbackUrl: "",
  defaultLanguage: "en",
  maxRetryCount: 3,
  templateBindings: {},
  hasAccessToken: true,
  hasWebhookVerifyToken: true,
  hasAppSecret: false,
  tokenStatus: "valid",
};

function templateClient() {
  return {
    from(table: string) {
      const builder = {
        select() {
          return builder;
        },
        eq() {
          return builder;
        },
        then(resolve: (value: { data: unknown; error: null }) => unknown) {
          if (table !== "company_whatsapp_templates") {
            return Promise.resolve({ data: [], error: null }).then(resolve);
          }
          return Promise.resolve({
            data: [
              {
                id: "tpl-test",
                company_id: "company-test",
                purpose_key: "connection_test",
                language_code: "en_US",
                meta_template_name: "hello_world",
                meta_template_id: null,
                meta_status: "APPROVED",
                category: "UTILITY",
                recipient: null,
                last_synced_at: null,
                last_error: null,
                last_error_code: null,
                created_at: "2026-01-01T00:00:00.000Z",
                updated_at: "2026-01-01T00:00:00.000Z",
              },
            ],
            error: null,
          }).then(resolve);
        },
      };
      return builder;
    },
  };
}

class FakeTransport implements WhatsAppTransport {
  readonly provider = "meta_cloud" as const;
  sendCalls = 0;
  constructor(private readonly mode: "accept" | "reject") {}
  async send() {
    this.sendCalls += 1;
    if (this.mode === "reject") throw new Error("provider rejected");
    return { messageId: "wamid.accepted", provider: this.provider };
  }
  async healthCheck() {
    return { ok: true, provider: this.provider, latencyMs: 1 };
  }
}

function providerFor(mode: "accept" | "reject", append: (row: unknown) => Promise<void>) {
  const transport = new FakeTransport(mode);
  const client = templateClient();
  const service = new WhatsAppProvider(
    client as never,
    transport,
    new WhatsAppRenderer((key) => key),
    new WhatsAppQueueConsumer(client as never),
    { async getSecure() { return settings; } } as never,
    { append } as unknown as WhatsAppDeliveryLogRepository,
    {
      async checkAccess() {
        return { allowed: true, reason: "entitled" as const };
      },
      async recordUsage() {
        return { recorded: true, reason: "recorded" as const };
      },
    },
  );
  return { service, transport };
}

describe("WhatsApp test message delivery log", () => {
  it("returns completed when Meta accepts even if delivery-log persistence fails", async () => {
    const { service, transport } = providerFor("accept", async () => {
      throw new Error('invalid input syntax for type uuid: "test"');
    });
    const result = await service.sendTestMessage("company-test", "+201011404109");
    assert.equal(result.status, "completed");
    assert.equal(result.messageId, "wamid.accepted");
    assert.equal(result.queueId, "test");
    assert.equal(transport.sendCalls, 1);
  });

  it("keeps the provider error when a failed send cannot be logged", async () => {
    const { service, transport } = providerFor("reject", async () => {
      throw new Error("log unavailable");
    });
    await assert.rejects(
      () => service.sendTestMessage("company-test", "+201011404109"),
      /provider rejected/,
    );
    assert.equal(transport.sendCalls, 1);
  });

  it("does not send a second test message when the first accepted send is returned", async () => {
    const logs: unknown[] = [];
    const { service, transport } = providerFor("accept", async (row) => {
      logs.push(row);
    });
    const first = await service.sendTestMessage("company-test", "+201011404109");
    assert.equal(first.status, "completed");
    assert.equal(transport.sendCalls, 1);
    assert.equal(logs.length, 1);
  });
});
