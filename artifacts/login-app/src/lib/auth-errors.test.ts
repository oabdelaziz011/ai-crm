import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveAuthErrorKey } from "./auth-errors.ts";

describe("auth error mapping", () => {
  it("maps the first-party unverified login code to the confirmation message", () => {
    assert.equal(resolveAuthErrorKey({ message: "email_not_confirmed" }), "emailNotConfirmed");
    assert.equal(resolveAuthErrorKey({ code: "email_not_confirmed", message: "denied" }), "emailNotConfirmed");
  });

  it("maps invitation, verification, and short-password failures to specific messages", () => {
    assert.equal(resolveAuthErrorKey({ message: "invalid_invitation_token" }), "invalidInvitation");
    assert.equal(resolveAuthErrorKey({ message: "invalid_verification_token" }), "invalidVerificationLink");
    assert.equal(resolveAuthErrorKey({ message: "password_too_short" }), "weakPassword");
  });

  it("maps first-party invalid_credentials machine codes from message or code", () => {
    assert.equal(resolveAuthErrorKey({ message: "invalid_credentials" }), "invalidCredentials");
    assert.equal(resolveAuthErrorKey({ code: "invalid_credentials", message: "invalid_credentials" }), "invalidCredentials");
    assert.equal(resolveAuthErrorKey("invalid_credentials"), "invalidCredentials");
  });

  it("maps an auth rate-limit response to the wait message", () => {
    assert.equal(resolveAuthErrorKey({ message: "auth_rate_limit_exceeded", status: 429 }), "rateLimitExceeded");
    assert.equal(resolveAuthErrorKey({ code: "auth_rate_limit_exceeded", message: "auth_rate_limit_exceeded" }), "rateLimitExceeded");
    assert.equal(resolveAuthErrorKey({ message: "denied", status: 429 }), "rateLimitExceeded");
  });

  it("maps a login on the wrong company link to the wrong-host message", () => {
    assert.equal(resolveAuthErrorKey({ message: "wrong_company_host" }), "wrongCompanyHost");
    assert.equal(resolveAuthErrorKey({ code: "wrong_company_host", message: "denied" }), "wrongCompanyHost");
  });
});
