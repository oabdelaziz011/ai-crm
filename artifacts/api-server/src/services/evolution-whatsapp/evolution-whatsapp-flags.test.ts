import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildEvolutionInstanceName,
  isEvolutionWhatsAppEnabled,
  resolveEvolutionApiBaseUrl,
  resolveEvolutionApiKey,
} from "./evolution-whatsapp-flags.js";

describe("evolution whatsapp flags (fail-closed)", () => {
  it("stays disabled when EVOLUTION_WHATSAPP_ENABLED is missing or falsey", () => {
    assert.equal(isEvolutionWhatsAppEnabled({}), false);
    assert.equal(isEvolutionWhatsAppEnabled({ EVOLUTION_WHATSAPP_ENABLED: "" }), false);
    assert.equal(isEvolutionWhatsAppEnabled({ EVOLUTION_WHATSAPP_ENABLED: "false" }), false);
    assert.equal(isEvolutionWhatsAppEnabled({ EVOLUTION_WHATSAPP_ENABLED: "0" }), false);
  });

  it("enables only for explicit truthy values", () => {
    for (const v of ["true", "TRUE", "1", "yes", "on"]) {
      assert.equal(isEvolutionWhatsAppEnabled({ EVOLUTION_WHATSAPP_ENABLED: v }), true, v);
    }
  });

  it("defaults base URL to local Evolution and requires an API key when enabling", () => {
    assert.equal(resolveEvolutionApiBaseUrl({}), "http://127.0.0.1:8080");
    assert.equal(
      resolveEvolutionApiBaseUrl({ EVOLUTION_API_BASE_URL: "https://evo.example/" }),
      "https://evo.example",
    );
    assert.equal(resolveEvolutionApiKey({}), "");
    assert.equal(resolveEvolutionApiKey({ EVOLUTION_API_KEY: " secret " }), "secret");
  });

  it("builds a stable tenant-scoped instance name", () => {
    const name = buildEvolutionInstanceName("2d27f7fb-c15e-4d60-84e9-1793f36f2172");
    assert.match(name, /^valueor_[a-f0-9]{24}$/);
    assert.equal(name, buildEvolutionInstanceName("2d27f7fb-c15e-4d60-84e9-1793f36f2172"));
  });
});
