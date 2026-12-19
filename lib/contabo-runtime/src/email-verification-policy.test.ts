import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FirstPartyAuthService } from "./auth-service.js";
import { evaluateEmailVerificationAccess } from "./email-verification-policy.js";
import { MemoryAuthStore } from "./memory-auth-store.js";

const secret = "first-party-auth-secret-value-32chars";
const policy = {
  enabled: true,
  activatedAt: "2026-12-13T00:00:00.000Z",
  graceDays: 30,
  enforcementState: "grace" as const,
};

describe("email verification policy", () => {
  it("blocks new unverified users and allows legacy users during the grace period", () => {
    const unactivated = evaluateEmailVerificationAccess({
      policy: { ...policy, activatedAt: null },
      emailConfirmedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      verificationExempt: false,
    });
    assert.equal(unactivated.allowed, false);
    const blocked = evaluateEmailVerificationAccess({
      policy,
      emailConfirmedAt: null,
      createdAt: "2026-12-14T00:00:00.000Z",
      verificationExempt: false,
      now: Date.parse("2026-12-15T00:00:00.000Z"),
    });
    assert.equal(blocked.allowed, false);
    const legacy = evaluateEmailVerificationAccess({
      policy,
      emailConfirmedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      verificationExempt: false,
      now: Date.parse("2026-12-20T00:00:00.000Z"),
    });
    assert.equal(legacy.allowed, true);
    assert.equal(legacy.verificationRequired, true);
    const expired = evaluateEmailVerificationAccess({
      policy,
      emailConfirmedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      verificationExempt: false,
      now: Date.parse("2027-01-13T00:00:00.000Z"),
    });
    assert.equal(expired.allowed, false);
  });

  it("does not issue a session for a newly registered unverified user", async () => {
    const store = new MemoryAuthStore();
    const auth = new FirstPartyAuthService(store, secret, {}, "http://localhost:5180", undefined, policy);
    await auth.register("new-user@example.com", "RegisterPass1");
    await assert.rejects(() => auth.login("new-user@example.com", "RegisterPass1"), /email_not_confirmed/);
    const duplicate = await auth.register("new-user@example.com", "OtherPass12");
    assert.equal(duplicate.accepted, true);
    assert.equal(store.users.size, 1);
  });

  it("lets a verified user sign in and rejects a superseded verification token", async () => {
    const store = new MemoryAuthStore();
    const issued: string[] = [];
    let now = Date.now();
    const auth = new FirstPartyAuthService(store, secret, {}, "http://localhost:5180", (_purpose, token) => {
      issued.push(token);
    }, policy, () => now);
    await auth.register("verified@example.com", "RegisterPass1");
    const cooled = await auth.resendVerification("verified@example.com");
    assert.equal(cooled.status, "cooldown");
    now += 61_000;
    await auth.resendVerification("verified@example.com");
    await assert.rejects(() => auth.confirmEmail(issued[0] ?? ""), /invalid_verification_token/);
    await auth.confirmEmail(issued[1] ?? "");
    const session = await auth.login("verified@example.com", "RegisterPass1");
    assert.equal(session.user.email, "verified@example.com");
    assert.equal(session.verificationRequired, false);
  });

  it("rejects an invitation accepted for a different company", async () => {
    const store = new MemoryAuthStore();
    const issued = new Map<string, string>();
    const auth = new FirstPartyAuthService(store, secret, {}, "http://localhost:5180", (purpose, token) => {
      issued.set(purpose, token);
    }, policy);
    await auth.invite("invitee@example.com", "company-1");
    const user = [...store.users.values()][0];
    if (user) user.companyId = "company-2";
    await assert.rejects(() => auth.confirmInvitation(issued.get("invitation") ?? "", "InvitePass1"), /invalid_invitation_token/);
    if (user) user.companyId = "company-1";
    const accepted = await auth.confirmInvitation(issued.get("invitation") ?? "", "InvitePass1");
    assert.equal(accepted.user.email, "invitee@example.com");
  });

  it("simulates pre-grace, within-grace, and post-grace authorization without changing the stored activation time", async () => {
    const store = new MemoryAuthStore();
    let now = Date.parse("2026-12-01T00:00:00.000Z");
    const auth = new FirstPartyAuthService(
      store,
      secret,
      {},
      "http://localhost:5180",
      undefined,
      policy,
      () => now,
    );
    const legacy = await store.createUser({
      email: "legacy-grace@example.com",
      passwordHash: await (await import("./password.js")).hashPassword("LegacyPass1"),
    });
    legacy.createdAt = "2026-01-01T00:00:00.000Z";
    const verified = await store.createUser({
      email: "verified-legacy@example.com",
      passwordHash: await (await import("./password.js")).hashPassword("VerifiedPass1"),
    });
    verified.createdAt = "2026-01-01T00:00:00.000Z";
    verified.emailConfirmedAt = "2026-01-02T00:00:00.000Z";
    const other = await store.createUser({
      email: "other-tenant@example.com",
      passwordHash: await (await import("./password.js")).hashPassword("OtherPass12"),
    });
    other.createdAt = "2026-01-01T00:00:00.000Z";
    other.emailConfirmedAt = "2026-01-02T00:00:00.000Z";
    other.companyId = "company-b";

    const preGrace = await auth.login("legacy-grace@example.com", "LegacyPass1");
    assert.equal(preGrace.verificationRequired, true);
    now = Date.parse("2026-12-20T00:00:00.000Z");
    const withinGrace = await auth.login("legacy-grace@example.com", "LegacyPass1");
    assert.equal(withinGrace.verificationRequired, true);
    assert.equal((await auth.sessionAccess(legacy.id))?.allowed, true);
    now = Date.parse("2027-01-13T00:00:00.000Z");
    await assert.rejects(() => auth.login("legacy-grace@example.com", "LegacyPass1"), /email_not_confirmed/);
    assert.equal((await auth.sessionAccess(legacy.id))?.allowed, false);
    const verifiedSession = await auth.login("verified-legacy@example.com", "VerifiedPass1");
    assert.equal(verifiedSession.verificationRequired, false);
    const otherSession = await auth.login("other-tenant@example.com", "OtherPass12");
    assert.equal(otherSession.user.email, "other-tenant@example.com");
    assert.equal(policy.activatedAt, "2026-12-13T00:00:00.000Z");
  });
});
