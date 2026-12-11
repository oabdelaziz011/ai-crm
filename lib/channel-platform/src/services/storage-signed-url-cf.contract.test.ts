import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isConversationAttachmentsSignedUrl,
  parseConversationAttachmentStoragePath,
} from "./conversation-attachment-url.js";

/**
 * Cloudflare Browser Integrity Check exception on Contabo is narrowly scoped to
 * signed Storage object URLs. Application code must keep using /object/sign/…
 * paths (never depend on a broad CF security bypass).
 */
describe("storage signed URL / Cloudflare BIC contracts", () => {
  it("detects conversation-attachments signed URL paths on selfhost and hosted", () => {
    const selfhost =
      "https://supabase.valueor.org/storage/v1/object/sign/conversation-attachments/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/ffffffff-1111-4222-8333-444444444444/file.jpg?token=abc";
    const hosted =
      "https://lfbtnskmvibikalsxwsm.supabase.co/storage/v1/object/sign/conversation-attachments/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/ffffffff-1111-4222-8333-444444444444/file.jpg?token=abc";
    assert.equal(isConversationAttachmentsSignedUrl(selfhost), true);
    assert.equal(isConversationAttachmentsSignedUrl(hosted), true);
  });

  it("rejects public object URLs and non-attachment buckets (BIC must stay narrow)", () => {
    assert.equal(
      isConversationAttachmentsSignedUrl(
        "https://supabase.valueor.org/storage/v1/object/public/company-branding/logo.png",
      ),
      false,
    );
    assert.equal(
      isConversationAttachmentsSignedUrl(
        "https://supabase.valueor.org/storage/v1/object/sign/company-branding/logo.png?token=x",
      ),
      false,
    );
    assert.equal(isConversationAttachmentsSignedUrl("https://api.valueor.org/api/healthz"), false);
  });

  it("requires company/conversation UUID path segments before signing", () => {
    assert.equal(
      parseConversationAttachmentStoragePath(
        "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/ffffffff-1111-4222-8333-444444444444/file.jpg",
      )?.companyId,
      "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    );
    assert.equal(parseConversationAttachmentStoragePath("../secret"), null);
    assert.equal(parseConversationAttachmentStoragePath("not-a-uuid/also-bad/file"), null);
  });
});
