import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const files = [
  "../lib/first-party-session.ts",
  "../middleware/supabase-auth.ts",
  "../routes/contabo-data.ts",
  "../routes/contabo-storage.ts",
  "../routes/contabo-realtime.ts",
  "../routes/contabo-functions.ts",
  "../routes/first-party-auth.ts",
].map((path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8"));

describe("first-party access-token session gate", () => {
  it("checks the stored session on every first-party access-token entry point", () => {
    assert.match(files[0] ?? "", /resolveActiveAccessToken/);
    assert.match(files[0] ?? "", /VALUEOR_EMAIL_VERIFICATION_POLICY/);
    for (const source of files.slice(1)) {
      assert.match(source, /resolveActiveFirstPartyClaims/);
      assert.doesNotMatch(source, /verifyAccessToken\(/);
    }
  });

  it("rejects unauthenticated first-party data queries", () => {
    assert.match(files[2] ?? "", /authentication_required/);
    assert.match(files[2] ?? "", /status\(401\)/);
  });

  it("releases the realtime LISTEN client when the connection fails", () => {
    assert.match(files[4] ?? "", /client\.release/);
    assert.match(files[4] ?? "", /listening = false/);
  });
});

describe("local company email outbound gate", () => {
  it("blocks SMTP connection tests in local mode before a provider send", async () => {
    const source = readFileSync(fileURLToPath(new URL("../routes/email.ts", import.meta.url)), "utf8");
    const testConnection = source.slice(source.indexOf('router.post("/email/test-connection"'));
    assert.match(testConnection, /assertLocalExternalOutboundAllowed\("email\/test-connection"\)/);
    assert.ok(testConnection.indexOf("assertLocalExternalOutboundAllowed") < testConnection.indexOf("provider.testConnection"));
  });
});
