import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { hydrateFirstPartySessionUser } from "./first-party-session-user.ts";

function tokenFor(claims: Record<string, unknown>): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `v1.${payload}.sig`;
}

describe("first-party session handoff user", () => {
  it("restores the user id when the company host receives tokens only", () => {
    const token = tokenFor({
      sub: "user-1",
      email: "owner@example.com",
      companyId: null,
    });
    const user = hydrateFirstPartySessionUser(token, {
      id: "",
      email: "",
    });
    assert.equal(user.id, "user-1");
    assert.equal(user.email, "owner@example.com");
    assert.equal(user.companyId, null);
  });

  it("keeps an existing membership and fills a missing company id from the token", () => {
    const token = tokenFor({
      sub: "user-1",
      email: "owner@example.com",
      companyId: "company-3",
    });
    const user = hydrateFirstPartySessionUser(token, {
      id: "user-1",
      email: "owner@example.com",
      companyId: null,
    });
    assert.equal(user.companyId, "company-3");
  });
});
