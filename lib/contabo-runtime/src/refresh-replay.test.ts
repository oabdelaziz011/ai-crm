import assert from "node:assert/strict";
import { describe, it } from "node:test";
import bcrypt from "bcryptjs";
import { FirstPartyAuthService, REFRESH_REPLAY_WINDOW_MS } from "./auth-service.js";
import { MemoryAuthStore } from "./memory-auth-store.js";
import { decryptRefreshReplay, encryptRefreshReplay } from "./refresh-replay-crypto.js";
import { hashOpaqueToken } from "./tokens.js";

const secret = "first-party-auth-secret-value-32chars";

async function seeded(now = () => Date.now()) {
  const store = new MemoryAuthStore();
  const passwordHash = await bcrypt.hash("ExistingPass1", 10);
  store.users.set("user-1", {
    id: "user-1",
    email: "owner@example.com",
    passwordHash,
    emailConfirmedAt: new Date().toISOString(),
    bannedUntil: null,
    deletedAt: null,
    companyId: "company-1",
    isSuperAdmin: false,
  });
  store.users.set("user-2", {
    id: "user-2",
    email: "peer@example.com",
    passwordHash,
    emailConfirmedAt: new Date().toISOString(),
    bannedUntil: null,
    deletedAt: null,
    companyId: "company-1",
    isSuperAdmin: false,
  });
  const auth = new FirstPartyAuthService(store, secret, {}, "https://valueor.org", undefined, undefined, now);
  return { store, auth };
}

describe("refresh replay recovery", () => {
  it("rotates normally and replays the same successor inside the recovery window", async () => {
    const { auth, store } = await seeded();
    const session = await auth.login("owner@example.com", "ExistingPass1");
    const refreshed = await auth.refresh(session.refreshToken);
    assert.notEqual(refreshed.refreshToken, session.refreshToken);
    const replayed = await auth.refresh(session.refreshToken);
    assert.equal(replayed.refreshToken, refreshed.refreshToken);
    assert.equal(replayed.accessToken, refreshed.accessToken);
    const stored = [...store.sessions.values()].find((row) => row.refreshTokenHash === hashOpaqueToken(session.refreshToken));
    assert.ok(stored?.replayCiphertext);
    assert.equal(stored?.replayCiphertext?.includes(refreshed.refreshToken), false);
    assert.equal(JSON.stringify([...store.sessions.values()]).includes(refreshed.refreshToken), false);
  });

  it("recovers a lost refresh response by retrying the same operation", async () => {
    const { auth } = await seeded();
    const session = await auth.login("owner@example.com", "ExistingPass1");
    const first = await auth.refresh(session.refreshToken);
    const recovered = await auth.refresh(session.refreshToken);
    assert.equal(recovered.refreshToken, first.refreshToken);
    const next = await auth.refresh(recovered.refreshToken);
    assert.notEqual(next.refreshToken, recovered.refreshToken);
  });

  it("returns one successor for concurrent refresh requests", async () => {
    const { auth } = await seeded();
    const session = await auth.login("owner@example.com", "ExistingPass1");
    const [first, second] = await Promise.all([
      auth.refresh(session.refreshToken),
      auth.refresh(session.refreshToken),
    ]);
    assert.equal(first.refreshToken, second.refreshToken);
  });

  it("invalidates recovery when logout happens during the replay window", async () => {
    const { auth } = await seeded();
    const session = await auth.login("owner@example.com", "ExistingPass1");
    await auth.refresh(session.refreshToken);
    await auth.logout(session.refreshToken);
    await assert.rejects(() => auth.refresh(session.refreshToken), /invalid_refresh_token/);
  });

  it("rejects replay after the recovery window and after logout", async () => {
    let now = Date.now();
    const { auth } = await seeded(() => now);
    const session = await auth.login("owner@example.com", "ExistingPass1");
    const refreshed = await auth.refresh(session.refreshToken);
    now += REFRESH_REPLAY_WINDOW_MS + 1;
    await assert.rejects(() => auth.refresh(session.refreshToken), /invalid_refresh_token/);
    await auth.logout(refreshed.refreshToken);
    await assert.rejects(() => auth.refresh(refreshed.refreshToken), /invalid_refresh_token/);
  });

  it("rejects revoked, expired, malformed, and cross-session replay", async () => {
    const { auth, store } = await seeded();
    const owner = await auth.login("owner@example.com", "ExistingPass1");
    const peer = await auth.login("peer@example.com", "ExistingPass1");
    await auth.refresh(owner.refreshToken);
    const ownerRow = [...store.sessions.values()].find((row) => row.refreshTokenHash === hashOpaqueToken(owner.refreshToken));
    assert.ok(ownerRow);
    ownerRow!.replayCiphertext = "v1.bad.bad.bad";
    await assert.rejects(() => auth.refresh(owner.refreshToken), /invalid_refresh_token/);

    const again = await auth.login("owner@example.com", "ExistingPass1");
    const rotated = await auth.refresh(again.refreshToken);
    const row = [...store.sessions.values()].find((item) => item.refreshTokenHash === hashOpaqueToken(again.refreshToken));
    row!.replayExpiresAt = new Date(Date.now() - 1).toISOString();
    await assert.rejects(() => auth.refresh(again.refreshToken), /invalid_refresh_token/);

    const peerRow = [...store.sessions.values()].find((item) => item.userId === "user-2" && !item.revokedAt);
    assert.ok(peerRow);
    assert.throws(() => decryptRefreshReplay(secret, peerRow!.id, row!.replayCiphertext ?? "x"));

    await auth.logout(rotated.refreshToken);
    await assert.rejects(() => auth.refresh(rotated.refreshToken), /invalid_refresh_token/);

    const expired = await auth.login("owner@example.com", "ExistingPass1");
    const expiredRow = [...store.sessions.values()].find((item) => item.refreshTokenHash === hashOpaqueToken(expired.refreshToken));
    expiredRow!.expiresAt = new Date(Date.now() - 1000).toISOString();
    await assert.rejects(() => auth.refresh(expired.refreshToken), /invalid_refresh_token/);
  });

  it("fails closed when replay encryption cannot be authenticated", () => {
    const cipher = encryptRefreshReplay(secret, "session-a", {
      accessToken: "access",
      refreshToken: "refresh",
      expiresIn: 900,
      user: { id: "user-1", email: "owner@example.com", companyId: "company-1", isSuperAdmin: false },
      verificationRequired: false,
      graceEndsAt: null,
      successorSessionId: "session-b",
    });
    assert.equal(cipher.includes("refresh"), false);
    assert.throws(() => decryptRefreshReplay(secret, "session-b", cipher), /refresh_replay_decrypt_failed/);
    assert.throws(() => decryptRefreshReplay("short", "session-a", cipher), /refresh_replay_key_unavailable|refresh_replay_decrypt_failed/);
  });
});
