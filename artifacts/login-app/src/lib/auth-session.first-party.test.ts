import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const sessionSource = readFileSync(resolve(here, "auth-session.ts"), "utf8");
const callbackSource = readFileSync(resolve(here, "../pages/auth-callback.tsx"), "utf8");
const clientSource = readFileSync(resolve(here, "contabo-client.ts"), "utf8");

describe("first-party auth callback recovery", () => {
  it("returns the recovery session after a first-party reset or invitation link", () => {
    assert.match(sessionSource, /rememberFirstPartyAuthCallback/);
    assert.match(sessionSource, /supabase\.auth\.getSession\(\)/);
    assert.match(sessionSource, /PASSWORD_RECOVERY/);
    assert.match(clientSource, /valueor\.first-party\.recovery/);
    assert.match(clientSource, /sessionStorage\.getItem\(RECOVERY_KEY\)/);
  });

  it("routes password setup from a recovery session and sends verified users to login", () => {
    assert.match(callbackSource, /shouldRouteToPasswordSetup\(event, nextPath\)/);
    assert.match(callbackSource, /setLocation\(RESET_PASSWORD_PATH\)/);
    assert.match(callbackSource, /\/login\?verified=1/);
    assert.match(callbackSource, /invalid recovery link expired/);
    assert.doesNotMatch(callbackSource, /if \(!session\) \{\s*setError\(authErrorMessage\(\{ message: "invalid authentication link expired" \}\)\)/);
  });

  it("signs the browser out when the first-party session is revoked", () => {
    assert.match(clientSource, /\/api\/first-party\/session/);
    assert.match(clientSource, /response\.status === 401/);
    assert.match(clientSource, /persist\(null, "SIGNED_OUT"\)/);
    assert.match(clientSource, /shouldKeepSessionAfterRefreshFailure/);
  });

  it("returns invitation and reset failures to the password form instead of throwing", () => {
    assert.match(clientSource, /invitation\/confirm/);
    assert.match(clientSource, /password-reset\/confirm/);
    assert.match(clientSource, /error: \{ message: error instanceof Error \? error\.message : "auth_failed" \}/);
  });

  it("resends verification through the first-party auth API", () => {
    assert.match(clientSource, /resend-verification/);
    assert.doesNotMatch(clientSource, /async resend\(\) \{\s*return \{ data: \{\}, error: null \};/);
  });

  it("refreshes an expiring access token before data and feature RPCs", () => {
    assert.match(clientSource, /accessTokenNeedsRefresh\(session\.expires_at\)/);
    assert.match(clientSource, /async function authorizedFetch/);
    assert.match(clientSource, /response\.status === 401 && !forceRefresh && session\?\.refresh_token/);
    assert.match(clientSource, /new ContaboQuery\(table, authorizedFetch\)/);
    assert.match(clientSource, /authorizedFetch\(`\$\{apiOrigin\(\)\}\/api\/data\/rpc`/);
    assert.doesNotMatch(clientSource, /const token = session\?\.access_token;\s*const response = await fetch\(`\$\{apiOrigin\(\)\}\/api\/data\/rpc`/);
  });
});
