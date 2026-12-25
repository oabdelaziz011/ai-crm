import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { FirstPartyAuthService, PostgresAuthStore } from "@workspace/contabo-runtime";
import { pool } from "@workspace/db";
import bcrypt from "bcryptjs";

const databaseUrl = process.env.DATABASE_URL ?? "";

describe("local refresh replay persistence", () => {
  const userId = randomUUID();
  const email = `replay-${userId}@example.test`;
  const secret = process.env.FIRST_PARTY_AUTH_SECRET ?? "";

  before(async () => {
    const host = new URL(databaseUrl).hostname;
    assert.equal(host === "127.0.0.1" || host === "localhost", true);
    assert.equal(secret.length >= 32, true);
    const passwordHash = await bcrypt.hash("ReplayPass1", 10);
    await pool.query(
      `insert into auth.users (
         id, instance_id, aud, role, email, encrypted_password,
         email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
       ) values (
         $1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         $2, $3, now(), '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
       )`,
      [userId, email, passwordHash],
    );
  });

  after(async () => {
    await pool.query(`delete from app_runtime.auth_sessions where user_id = $1`, [userId]).catch(() => undefined);
    await pool.query(`delete from auth.users where id = $1`, [userId]).catch(() => undefined);
  });

  it("stores only ciphertext and replays a lost refresh response", async () => {
    const auth = new FirstPartyAuthService(
      new PostgresAuthStore({ query: (sql, values) => pool.query(sql, values) }),
      secret,
      {},
      "http://127.0.0.1",
    );
    const session = await auth.login(email, "ReplayPass1");
    const refreshed = await auth.refresh(session.refreshToken);
    const stored = await pool.query(
      `select replay_ciphertext, successor_session_id
         from app_runtime.auth_sessions
        where user_id = $1
          and replay_ciphertext is not null`,
      [userId],
    );
    assert.equal(stored.rows.length, 1);
    const ciphertext = String(stored.rows[0]?.replay_ciphertext ?? "");
    assert.equal(ciphertext.startsWith("v1."), true);
    assert.equal(ciphertext.includes(refreshed.refreshToken), false);
    assert.equal(ciphertext.includes(session.refreshToken), false);
    const replayed = await auth.refresh(session.refreshToken);
    assert.equal(replayed.refreshToken, refreshed.refreshToken);
    await auth.logout(refreshed.refreshToken);
    await assert.rejects(() => auth.refresh(session.refreshToken), /invalid_refresh_token/);
  });
});
