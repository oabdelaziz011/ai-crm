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

  it("keeps actionable Invalid parameter diagnostics while redacting secrets", () => {
    const cleaned = sanitizeWhatsAppTemplateErrorMessage(
      "Invalid parameter | Variables cannot be at the start or end of the template. | subcode=2388299 | Bearer EAAabc123secrettokenXYZ",
    );
    assert.ok(cleaned);
    assert.match(cleaned!, /Invalid parameter/);
    assert.match(cleaned!, /Variables cannot be at the start or end/);
    assert.match(cleaned!, /subcode=2388299/);
    assert.doesNotMatch(cleaned!, /EAAabc123secrettokenXYZ/);
  });
});
