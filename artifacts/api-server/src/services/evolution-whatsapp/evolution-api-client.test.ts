import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EvolutionApiClient } from "./evolution-api-client.js";

describe("EvolutionApiClient", () => {
  it("createInstance posts WHATSAPP-BAILEYS with qrcode and returns base64", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchFn: typeof fetch = async (input, init) => {
      calls.push({ url: String(input), init });
      return new Response(
        JSON.stringify({
          instance: { instanceName: "valueor_demo", status: "connecting" },
          hash: "inst-token",
          qrcode: { base64: "data:image/png;base64,AAA" },
        }),
        { status: 201 },
      );
    };

    const client = new EvolutionApiClient({
      baseUrl: "http://127.0.0.1:8080",
      apiKey: "test-key",
      fetchFn,
    });
    const result = await client.createInstance({
      instanceName: "valueor_demo",
      webhookUrl: "http://127.0.0.1:3001/api/webhooks/evolution-whatsapp/co",
    });

    assert.equal(result.instanceName, "valueor_demo");
    assert.equal(result.qrcodeBase64, "data:image/png;base64,AAA");
    assert.equal(result.instanceToken, "inst-token");
    assert.equal(calls.length, 1);
    assert.match(calls[0]!.url, /\/instance\/create$/);
    const body = JSON.parse(String(calls[0]!.init?.body ?? "{}")) as Record<string, unknown>;
    assert.equal(body.integration, "WHATSAPP-BAILEYS");
    assert.equal(body.qrcode, true);
    assert.equal((calls[0]!.init?.headers as Record<string, string>).apikey, "test-key");
  });

  it("setWebhook posts the nested Evolution 2.2 webhook object and auth header", async () => {
    let body: Record<string, unknown> | null = null;
    const fetchFn: typeof fetch = async (_input, init) => {
      body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };
    const client = new EvolutionApiClient({
      baseUrl: "http://127.0.0.1:8080",
      apiKey: "k",
      fetchFn,
    });
    await client.setWebhook({
      instanceName: "demo",
      webhookUrl: "https://api.example.test/api/webhooks/evolution-whatsapp/co",
      headers: { apikey: "instance-token" },
    });
    const sent = body as Record<string, unknown> | null;
    assert.ok(sent);
    assert.equal(sent.enabled, undefined);
    const webhook = sent.webhook as Record<string, unknown>;
    assert.equal(webhook.url, "https://api.example.test/api/webhooks/evolution-whatsapp/co");
    assert.deepEqual(webhook.headers, { apikey: "instance-token" });
  });

  it("sendText posts digits-only number", async () => {
    let body: Record<string, unknown> | null = null;
    const fetchFn: typeof fetch = async (_input, init) => {
      body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({ key: { id: "msg-1" } }), { status: 201 });
    };
    const client = new EvolutionApiClient({
      baseUrl: "http://127.0.0.1:8080",
      apiKey: "k",
      fetchFn,
    });
    const result = await client.sendText({
      instanceName: "demo",
      to: "+20 101 140 4109",
      text: "hello",
    });
    assert.equal(result.messageId, "msg-1");
    const sentBody = body as Record<string, unknown> | null;
    assert.ok(sentBody);
    assert.equal(sentBody.number, "201011404109");
    assert.equal(sentBody.text, "hello");
  });
});
