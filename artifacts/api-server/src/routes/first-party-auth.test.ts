import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const source = readFileSync(fileURLToPath(new URL("./first-party-auth.ts", import.meta.url)), "utf8");
const sessionSource = readFileSync(fileURLToPath(new URL("../lib/first-party-session.ts", import.meta.url)), "utf8");
const index = readFileSync(fileURLToPath(new URL("./index.ts", import.meta.url)), "utf8");

describe("first-party auth route gate", () => {
  it("keeps first-party auth available without a Supabase fallback flag", () => {
    assert.doesNotMatch(source, /VALUEOR_FIRST_PARTY_AUTH \?\? "off"/);
    assert.match(source, /first_party_auth_unavailable/);
    assert.match(index, /firstPartyAuthRouter/);
    assert.match(index, /contaboDataRouter/);
    assert.match(index, /contaboStorageRouter/);
    assert.match(index, /contaboRealtimeRouter/);
    assert.match(index, /contaboFunctionsRouter/);
  });

  it("does not send mail unless the send flag and authorized mailbox are set", () => {
    assert.match(sessionSource, /VALUEOR_EMAIL_SEND_ENABLED === "true"/);
    assert.match(sessionSource, /VALUEOR_AUTH_TEST_MAILBOX/);
    assert.match(source, /first_party_email/);
    assert.doesNotMatch(source, /logger\.[a-z]+\([^)]*token/i);
  });

  it("requires verification for new accounts and keeps resend generic", () => {
    assert.match(source, /email_not_confirmed/);
    assert.match(source, /resend-verification/);
    assert.match(source, /accepted: true/);
    assert.match(source, /resend_cooldown/);
    assert.match(source, /allowDryRunLinks/);
    assert.match(sessionSource, /VALUEOR_EMAIL_VERIFICATION_POLICY/);
  });

  it("requires an active session before accepting an access token", () => {
    assert.match(source, /resolveActiveFirstPartyClaims/);
    assert.doesNotMatch(source, /verifyAccessToken\(/);
    assert.match(source, /req\.path === "\/first-party\/session"/);
    assert.match(source, /req\.path === "\/first-party\/refresh"/);
    assert.match(source, /authRefreshRateLimiter/);
  });
});
