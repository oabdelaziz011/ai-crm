import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isEvolutionWhatsAppEnabled } from "../services/evolution-whatsapp/evolution-whatsapp-flags.js";

describe("Evolution WhatsApp feature gate", () => {
  it("is off unless EVOLUTION_WHATSAPP_ENABLED is truthy", () => {
    assert.equal(isEvolutionWhatsAppEnabled({ EVOLUTION_WHATSAPP_ENABLED: "false" }), false);
    assert.equal(isEvolutionWhatsAppEnabled({ EVOLUTION_WHATSAPP_ENABLED: "true" }), true);
    assert.equal(isEvolutionWhatsAppEnabled({ EVOLUTION_WHATSAPP_ENABLED: "1" }), true);
    assert.equal(isEvolutionWhatsAppEnabled({}), false);
  });
});
