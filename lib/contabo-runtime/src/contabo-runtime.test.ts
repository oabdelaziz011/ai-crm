import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import bcrypt from "bcryptjs";
import { FirstPartyAuthService } from "./auth-service.js";
import { MemoryAuthStore } from "./memory-auth-store.js";
import {
  deleteStorageObject,
  getStorageObject,
  listStorageObjects,
  putStorageObject,
  signStorageUrl,
  verifyStorageUrl,
} from "./filesystem-storage.js";
import { hashPassword, verifyPassword } from "./password.js";
import { CompanyRealtimeHub } from "./realtime-hub.js";
import { resendMailerReady, sendTransactionalEmail, TRANSACTIONAL_SENDER_ADDRESS } from "./resend-mailer.js";
import { createPostgresDataClient } from "./postgres-data-client.js";
import { assertCompanyAccess, tenantContextSql } from "./tenant-context.js";
import { issueAccessToken, verifyAccessToken } from "./tokens.js";

const secret = "first-party-auth-secret-value-32chars";

describe("contabo runtime foundation", () => {
  it("verifies existing GoTrue bcrypt hashes without rewriting them", async () => {
    const existing = await bcrypt.hash("ExistingPass1", 10);
    assert.equal(existing.startsWith("$2"), true);
    assert.equal(await verifyPassword("ExistingPass1", existing), true);
    assert.equal(await verifyPassword("wrong", existing), false);
    const next = await hashPassword("NewPass123");
    assert.equal(await verifyPassword("NewPass123", next), true);
  });

  it("issues, verifies, and rejects tampered access tokens", () => {
    const token = issueAccessToken(secret, {
      sub: "user-1",
      email: "owner@example.com",
      companyId: "company-1",
      sessionId: "session-1",
    });
    const claims = verifyAccessToken(secret, token);
    assert.equal(claims?.sub, "user-1");
    assert.equal(claims?.companyId, "company-1");
    assert.equal(verifyAccessToken(secret, `${token}x`), null);
    const expired = issueAccessToken(secret, {
      sub: "user-1",
      email: "owner@example.com",
      companyId: "company-1",
      sessionId: "session-1",
    }, -1);
    assert.equal(verifyAccessToken(secret, expired), null);
  });

  it("logs in an existing account, refreshes, and logs out", async () => {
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
    const auth = new FirstPartyAuthService(store, secret, {}, "https://valueor.org");
    const session = await auth.login("Owner@example.com", "ExistingPass1");
    assert.equal(session.user.companyId, "company-1");
    assert.equal(auth.verifyAccessToken(session.accessToken)?.sub, "user-1");
    const refreshed = await auth.refresh(session.refreshToken);
    assert.notEqual(refreshed.refreshToken, session.refreshToken);
    const replayed = await auth.refresh(session.refreshToken);
    assert.equal(replayed.refreshToken, refreshed.refreshToken);
    await auth.logout(refreshed.refreshToken);
    await assert.rejects(() => auth.refresh(session.refreshToken), /invalid_refresh_token/);
    await assert.rejects(() => auth.refresh(refreshed.refreshToken), /invalid_refresh_token/);
    assert.equal(await auth.resolveActiveAccessToken(refreshed.accessToken), null);
  });

  it("rejects access tokens after password change without affecting another user", async () => {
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
    const auth = new FirstPartyAuthService(store, secret, {}, "https://valueor.org");
    const owner = await auth.login("owner@example.com", "ExistingPass1");
    const peer = await auth.login("peer@example.com", "ExistingPass1");
    assert.equal((await auth.resolveActiveAccessToken(owner.accessToken))?.sub, "user-1");
    await auth.changePassword("user-1", "ChangedPass1");
    assert.equal(await auth.resolveActiveAccessToken(owner.accessToken), null);
    await assert.rejects(() => auth.refresh(owner.refreshToken), /invalid_refresh_token/);
    assert.equal((await auth.resolveActiveAccessToken(peer.accessToken))?.sub, "user-2");
    const next = await auth.login("owner@example.com", "ChangedPass1");
    assert.equal((await auth.resolveActiveAccessToken(next.accessToken))?.sub, "user-1");
  });

  it("registers, verifies email, and resets a password without sending mail", async () => {
    const store = new MemoryAuthStore();
    const issued = new Map<string, string>();
    const auth = new FirstPartyAuthService(store, secret, {}, "https://valueor.org", (purpose, token) => {
      issued.set(purpose, token);
    });
    const registered = await auth.register("new@example.com", "RegisterPass1");
    assert.equal(registered.accepted, true);
    assert.equal("status" in registered.verification ? registered.verification.status : "", "dry_run");
    assert.equal("sender" in registered.verification ? registered.verification.sender : "", TRANSACTIONAL_SENDER_ADDRESS);
    const verificationToken = issued.get("verification") ?? "";
    const verificationRecord = store.emailTokens.find((item) => item.purpose === "verification");
    if (verificationRecord) verificationRecord.expiresAt = new Date(Date.now() - 1000).toISOString();
    await assert.rejects(() => auth.confirmEmail(verificationToken), /invalid_verification_token/);
    await auth.register("fresh@example.com", "RegisterPass1");
    const freshToken = issued.get("verification") ?? "";
    await auth.confirmEmail(freshToken);
    await assert.rejects(() => auth.confirmEmail(freshToken), /invalid_verification_token/);
    assert.equal((await store.findUserByEmail("fresh@example.com"))?.emailConfirmedAt != null, true);
    assert.equal((await store.findUserByEmail("new@example.com"))?.emailConfirmedAt != null, false);
    const firstReset = await auth.requestPasswordReset("new@example.com");
    assert.equal(firstReset.status, "dry_run");
    const firstResetToken = issued.get("password_reset") ?? "";
    const reset = await auth.requestPasswordReset("new@example.com");
    assert.equal(reset.status, "dry_run");
    await assert.rejects(() => auth.confirmPasswordReset(firstResetToken, "ResetPass123"), /invalid_reset_token/);
    await auth.confirmPasswordReset(issued.get("password_reset") ?? "", "ResetPass123");
    const session = await auth.login("new@example.com", "ResetPass123");
    assert.equal(session.user.email, "new@example.com");
    const invite = await auth.invite("invitee@example.com");
    assert.equal(invite.status, "dry_run");
    assert.equal(invite.kind, "invitation");
  });

  it("keeps Resend sending blocked without credentials; allowlist only when configured", async () => {
    assert.deepEqual(resendMailerReady({}).missing, ["RESEND_API_KEY", "VALUEOR_EMAIL_SEND_ENABLED=true"]);
    const dry = await sendTransactionalEmail(
      { kind: "invitation", to: "ops@example.com", subject: "Invite", text: "hello" },
      {},
    );
    assert.equal(dry.status, "dry_run");
    const blocked = await sendTransactionalEmail(
      { kind: "password_reset", to: "customer@example.com", subject: "Reset", text: "hello" },
      { apiKey: "re_test_key_not_real", sendEnabled: true, authorizedMailbox: "ops@example.com" },
    );
    assert.equal(blocked.status, "blocked");
    if (blocked.status === "blocked") assert.equal(blocked.reason, "recipient_not_authorized_internal_mailbox");
    let openAttempts = 0;
    const openSend = await sendTransactionalEmail(
      { kind: "verification", to: "customer@example.com", subject: "Verify", text: "hello" },
      { apiKey: "re_test_key_not_real", sendEnabled: true, authorizedMailbox: "" },
      async () => {
        openAttempts += 1;
        return new Response(JSON.stringify({ id: "msg_open" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    );
    assert.equal(openAttempts, 1);
    assert.equal(openSend.status, "sent");
    let attempts = 0;
    const retried = await sendTransactionalEmail(
      { kind: "verification", to: "ops@example.com", subject: "Verify", text: "hello" },
      { apiKey: "re_test_key_not_real", sendEnabled: true, authorizedMailbox: "ops@example.com" },
      async () => {
        attempts += 1;
        if (attempts === 1) return new Response("unavailable", { status: 503 });
        return new Response(JSON.stringify({ id: "msg_1" }), { status: 200, headers: { "content-type": "application/json" } });
      },
    );
    assert.equal(attempts, 2);
    assert.equal(retried.status, "sent");
    let rateLimitAttempts = 0;
    const rateLimited = await sendTransactionalEmail(
      { kind: "verification", to: "ops@example.com", subject: "Verify", text: "hello" },
      { apiKey: "re_test_key_not_real", sendEnabled: true, authorizedMailbox: "ops@example.com" },
      async () => {
        rateLimitAttempts += 1;
        if (rateLimitAttempts === 1) return new Response("rate", { status: 429 });
        return new Response(JSON.stringify({ id: "msg_2" }), { status: 200, headers: { "content-type": "application/json" } });
      },
    );
    assert.equal(rateLimitAttempts, 2);
    assert.equal(rateLimited.status, "sent");
    let authAttempts = 0;
    const authFailed = await sendTransactionalEmail(
      { kind: "verification", to: "ops@example.com", subject: "Verify", text: "hello" },
      { apiKey: "re_test_key_not_real", sendEnabled: true, authorizedMailbox: "ops@example.com" },
      async () => {
        authAttempts += 1;
        return new Response("unauthorized", { status: 401 });
      },
    );
    assert.equal(authAttempts, 1);
    assert.equal(authFailed.status, "blocked");
  });

  it("stores files on disk and rejects path traversal", async () => {
    const root = await mkdtemp(join(tmpdir(), "valueor-storage-"));
    try {
      await putStorageObject(root, "avatars", "user-1/photo.png", Buffer.from("png"));
      assert.equal((await getStorageObject(root, "avatars", "user-1/photo.png")).toString(), "png");
      await assert.rejects(() => putStorageObject(root, "avatars", "../secret", Buffer.from("x")), /invalid_storage_path/);
      const expiresAt = Math.floor(Date.now() / 1000) + 60;
      const signature = signStorageUrl(secret, { bucket: "avatars", path: "user-1/photo.png", expiresAt });
      assert.equal(verifyStorageUrl(secret, { bucket: "avatars", path: "user-1/photo.png", expiresAt, signature }), true);
      await putStorageObject(root, "conversation-attachments", "company-1/conversation-1/file-a.txt", Buffer.from("abc"));
      await putStorageObject(root, "conversation-attachments", "company-1/conversation-1/nested/file-b.txt", Buffer.from("nested"));
      const listed = await listStorageObjects(root, "conversation-attachments", "company-1/conversation-1");
      assert.deepEqual(listed.map((entry) => entry.name), ["file-a.txt"]);
      assert.equal(listed[0]?.id, "company-1/conversation-1/file-a.txt");
      assert.equal(listed[0]?.metadata.size, 3);
      await assert.rejects(() => listStorageObjects(root, "conversation-attachments", "../secret"), /invalid_storage_path/);
      assert.deepEqual(await listStorageObjects(root, "conversation-attachments", "company-1/missing"), []);
      await deleteStorageObject(root, "avatars", "user-1/photo.png");
      const previousRoot = process.env.VALUEOR_FILE_STORAGE_ROOT;
      process.env.VALUEOR_FILE_STORAGE_ROOT = root;
      try {
        const client = createPostgresDataClient(
          { connect: async () => { throw new Error("unused"); } },
          { userId: "user-1", role: "authenticated", companyId: "company-1", isSuperAdmin: false },
        );
        const owned = await client.storage.from("conversation-attachments").list("company-1/conversation-1");
        assert.equal(owned.error, null);
        assert.deepEqual((owned.data as Array<{ name: string }>).map((entry) => entry.name), ["file-a.txt"]);
        const denied = await client.storage.from("conversation-attachments").list("company-2/conversation-1");
        assert.equal(denied.error?.message, "storage_forbidden");
      } finally {
        if (previousRoot === undefined) delete process.env.VALUEOR_FILE_STORAGE_ROOT;
        else process.env.VALUEOR_FILE_STORAGE_ROOT = previousRoot;
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("publishes realtime events only to the same company", () => {
    const hub = new CompanyRealtimeHub();
    const seen: string[] = [];
    hub.subscribe("company-1", (event) => seen.push(event.recordId));
    hub.subscribe("company-2", () => seen.push("other"));
    assert.equal(hub.publish({ companyId: "company-1", table: "leads", type: "UPDATE", recordId: "lead-1" }), 1);
    assert.deepEqual(seen, ["lead-1"]);
  });

  it("denies cross-company access and sets JWT GUCs for existing RLS", () => {
    assert.throws(
      () => assertCompanyAccess({ actorCompanyId: "company-1", requestedCompanyId: "company-2", isSuperAdmin: false }),
      /cross_company_access_denied/,
    );
    assert.throws(
      () => assertCompanyAccess({ actorCompanyId: "company-1", requestedCompanyId: "company-2", isSuperAdmin: true }),
      /cross_company_access_denied/,
    );
    const context = tenantContextSql({
      userId: "user-1",
      role: "authenticated",
      companyId: "company-1",
      isSuperAdmin: false,
    });
    assert.match(context.sql, /request\.jwt\.claim\.sub/);
    assert.equal(context.values[0], "user-1");
    assert.equal(context.values[3], "company-1");
    assert.equal(context.values[5], "0");
    const workspace = tenantContextSql({
      userId: "user-1",
      role: "authenticated",
      companyId: "company-2",
      isSuperAdmin: true,
      companyWorkspace: true,
    });
    assert.match(workspace.sql, /valueor\.company_workspace/);
    assert.equal(workspace.values[5], "1");
  });
});
