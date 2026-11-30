import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EvolutionWhatsAppTransport } from "./evolution-whatsapp-transport";

describe("EvolutionWhatsAppTransport", () => {
  it("sends text via Evolution sendText endpoint", async () => {
    let url = "";
    let body: Record<string, unknown> | null = null;
    const fetchFn: typeof fetch = async (input, init) => {
      url = String(input);
      body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({ key: { id: "evo-1" } }), { status: 201 });
    };
    const transport = new EvolutionWhatsAppTransport({
      baseUrl: "http://127.0.0.1:8080",
      apiKey: "k",
      instanceName: "valueor_demo",
      fetchFn,
    });
    const result = await transport.send(
      {
        to: "+201011404109",
        templateKey: null,
        templateId: null,
        languageCode: "en",
        bodyParameters: [],
        fallbackText: "hello",
      },
      {
        accessToken: "",
        phoneNumberId: "",
        businessAccountId: "",
        webhookVerifyToken: "",
        defaultLanguage: "en",
      },
    );
    assert.equal(transport.provider, "evolution_api");
    assert.equal(result.messageId, "evo-1");
    assert.match(url, /\/message\/sendText\/valueor_demo$/);
    assert.equal(body?.number, "201011404109");
    assert.equal(body?.text, "hello");
  });
});
