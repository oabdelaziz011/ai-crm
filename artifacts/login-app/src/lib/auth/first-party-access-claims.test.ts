import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFirstPartyAccessClaims } from "./first-party-access-claims.ts";

describe("readFirstPartyAccessClaims", () => {
  it("reads companyId from a v1 first-party access token payload", () => {
    const payload = Buffer.from(
      JSON.stringify({
        sub: "user-1",
        email: "owner@example.com",
        companyId: "2d27f7fb-c15e-4d60-84e9-1793f36f2172",
        role: "authenticated",
      }),
    ).toString("base64url");
    const claims = readFirstPartyAccessClaims(`v1.${payload}.sig`);
    assert.equal(claims.companyId, "2d27f7fb-c15e-4d60-84e9-1793f36f2172");
    assert.equal(claims.sub, "user-1");
    assert.equal(claims.email, "owner@example.com");
  });

  it("returns empty claims for non-v1 tokens", () => {
    const claims = readFirstPartyAccessClaims("not-a-token");
    assert.equal(claims.companyId, null);
    assert.equal(claims.sub, null);
  });
});
