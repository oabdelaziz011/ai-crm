import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  envFlagTrue,
  isWhatsAppCoexistenceUiEnabled,
  isWhatsAppEmbeddedSignupUiEnabled,
} from "./whatsapp-embedded-signup-flags.js";

describe("whatsapp embedded signup UI flags", () => {
  it("treats missing/empty/falsey bake values as disabled", () => {
    assert.equal(envFlagTrue(undefined), false);
    assert.equal(envFlagTrue(""), false);
    assert.equal(envFlagTrue("false"), false);
    assert.equal(envFlagTrue("0"), false);
    assert.equal(isWhatsAppEmbeddedSignupUiEnabled({}), false);
    assert.equal(
      isWhatsAppEmbeddedSignupUiEnabled({ VITE_WHATSAPP_EMBEDDED_SIGNUP_ENABLED: "false" }),
      false,
    );
  });

  it("enables UI only for explicit truthy bake values", () => {
    for (const v of ["true", "TRUE", "1", "yes", "on"]) {
      assert.equal(
        isWhatsAppEmbeddedSignupUiEnabled({ VITE_WHATSAPP_EMBEDDED_SIGNUP_ENABLED: v }),
        true,
        v,
      );
    }
  });

  it("keeps coexistence UI independent and off by default", () => {
    assert.equal(isWhatsAppCoexistenceUiEnabled({}), false);
    assert.equal(
      isWhatsAppCoexistenceUiEnabled({
        VITE_WHATSAPP_EMBEDDED_SIGNUP_ENABLED: "true",
        VITE_WHATSAPP_COEXISTENCE_ENABLED: "false",
      }),
      false,
    );
    assert.equal(
      isWhatsAppCoexistenceUiEnabled({ VITE_WHATSAPP_COEXISTENCE_ENABLED: "true" }),
      true,
    );
  });
});
