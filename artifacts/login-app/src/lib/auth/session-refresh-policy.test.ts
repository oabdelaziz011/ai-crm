import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  refreshResponseIsComplete,
  shouldKeepSessionAfterRefreshFailure,
} from "./session-refresh-policy.ts";

function statusError(status: number, message = "auth_failed"): Error & { status: number } {
  const error = new Error(message) as Error & { status: number };
  error.status = status;
  return error;
}

describe("session refresh failure policy", () => {
  it("keeps the stored session for transient refresh failures", () => {
    assert.equal(shouldKeepSessionAfterRefreshFailure(new TypeError("Failed to fetch")), true);
    const timeout = new Error("api_timeout");
    timeout.name = "TimeoutError";
    assert.equal(shouldKeepSessionAfterRefreshFailure(timeout), true);
    assert.equal(shouldKeepSessionAfterRefreshFailure(statusError(429)), true);
    assert.equal(shouldKeepSessionAfterRefreshFailure(statusError(500)), true);
    assert.equal(shouldKeepSessionAfterRefreshFailure(statusError(503)), true);
    assert.equal(shouldKeepSessionAfterRefreshFailure(new Error("malformed_auth_response")), true);
  });

  it("clears the stored session for definitive authentication rejection", () => {
    assert.equal(shouldKeepSessionAfterRefreshFailure(statusError(401, "invalid_refresh_token")), false);
    assert.equal(shouldKeepSessionAfterRefreshFailure(statusError(403, "email_not_confirmed")), false);
    assert.equal(shouldKeepSessionAfterRefreshFailure(statusError(400)), false);
  });

  it("rejects incomplete refresh payloads", () => {
    assert.equal(refreshResponseIsComplete({ accessToken: "a", refreshToken: "b" }), false);
    assert.equal(refreshResponseIsComplete({
      accessToken: "a",
      refreshToken: "b",
      expiresIn: 900,
      user: { id: "user-1", email: "owner@example.com" },
    }), true);
  });
});
