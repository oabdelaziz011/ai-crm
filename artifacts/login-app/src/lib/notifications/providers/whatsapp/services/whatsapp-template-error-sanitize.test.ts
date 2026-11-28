import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  sanitizeWhatsAppTemplateErrorCode,
  sanitizeWhatsAppTemplateErrorMessage,
} from "./whatsapp-template-error-sanitize";

describe("whatsapp-template-error-sanitize", () => {
  it("redacts bearer tokens and EAAx-style tokens from error messages", () => {
    const cleaned = sanitizeWhatsAppTemplateErrorMessage(
      "Meta failed Authorization: Bearer EAAabc123secrettokenXYZ more detail",
    );
    assert.ok(cleaned);
    assert.doesNotMatch(cleaned!, /EAAabc123secrettokenXYZ/);
    assert.match(cleaned!, /\[REDACTED/);
  });

  it("never returns empty when message had only whitespace after trim of empty", () => {
    assert.equal(sanitizeWhatsAppTemplateErrorMessage("   "), null);
    assert.equal(sanitizeWhatsAppTemplateErrorCode(""), null);
    assert.equal(sanitizeWhatsAppTemplateErrorCode("meta_invalid_parameter"), "meta_invalid_parameter");
  });
});
