import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  detectConversationLanguageFromMessages,
  resolveSuggestedReplyTargetLanguage,
  languageDisplayLabel,
} from "./conversation-language-detector.ts";

describe("German conversation language routing", () => {
  it("detects German customer text with umlauts and common phrases", () => {
    const detected = detectConversationLanguageFromMessages([
      {
        message_type: "incoming",
        content:
          "Guten Tag, vielen Dank für Ihre Nachricht. Bitte senden Sie uns die Rechnung für die Bestellung.",
      },
    ]);
    assert.equal(detected, "de");
  });

  it("routes suggested replies to German when conversation is German", () => {
    const target = resolveSuggestedReplyTargetLanguage({
      conversationDetected: "de",
      agentComposerLanguage: "en",
      workspaceLanguage: "en",
      companyDefaultLanguage: "en",
    });
    assert.equal(target, "de");
  });

  it("labels German in EN/AR/DE UI locales", () => {
    assert.equal(languageDisplayLabel("de", "en"), "German");
    assert.equal(languageDisplayLabel("de", "ar"), "الألمانية");
    assert.equal(languageDisplayLabel("de", "de"), "Deutsch");
  });
});
