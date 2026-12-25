import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { after, before, describe, it } from "node:test";
import { pool } from "@workspace/db";
import { stopRealtimeListener } from "../routes/contabo-realtime.js";

const databaseUrl = process.env.DATABASE_URL ?? "";

type FixtureUser = {
  id: string;
  email: string;
  companyId: string;
  password: string;
};

describe("local realtime SSE isolation", () => {
  let server: Server;
  let origin = "";
  const companyIds: string[] = [];
  const userIds: string[] = [];
  let userA: FixtureUser;
  let userB: FixtureUser;
  let userC: FixtureUser;
  let admin: FixtureUser;

  before(async () => {
    const host = new URL(databaseUrl).hostname;
    assert.equal(host === "127.0.0.1" || host === "localhost", true);
    await pool.query(`select set_config('vault.provisioning_bootstrap', 'true', false)`);
    await pool.query(`select set_config('valueor.allow_privileged_profile_update', 'on', false)`);
    await pool.query(`select set_config('valueor.is_super_admin', 'true', false)`);

    userA = await seedUser("a", false);
    userB = await seedUser("b", false, userA.companyId);
    userC = await seedUser("c", false);
    admin = await seedUser("admin", true, userA.companyId);

    const { default: app } = await import("../app.js");
    server = createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("sse_listen_failed");
    origin = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    server.closeAllConnections?.();
    await stopRealtimeListener();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    for (const userId of userIds) {
      await pool.query(`delete from app_runtime.auth_sessions where user_id = $1`, [userId]).catch(() => undefined);
    }
    for (const companyId of companyIds) {
      await pool.query(`delete from app_runtime.auth_sessions where company_id = $1`, [companyId]).catch(() => undefined);
      await pool.query(`delete from public.companies where id = $1`, [companyId]).catch(() => undefined);
    }
    for (const userId of userIds) {
      await pool.query(`delete from auth.users where id = $1`, [userId]).catch(() => undefined);
    }
    await pool.end().catch(() => undefined);
  });

  async function seedUser(label: string, superAdmin: boolean, companyId?: string): Promise<FixtureUser> {
    let nextCompanyId = companyId;
    if (!nextCompanyId) {
      const company = await pool.query(
        `insert into public.companies (
           name, status, subscription_plan, subscription_status, company_type,
           approval_status, approval_requested_at, tenant_provisioning_status
         ) values ($1, 'Active', 'Basic', 'active', 'tenant', 'approved', now(), 'pending')
         returning id`,
        [`SSE fixture ${label} ${randomUUID()}`],
      );
      nextCompanyId = String(company.rows[0].id);
      companyIds.push(nextCompanyId);
      await pool.query(
        `insert into public.company_feature_overrides (
           company_id, feature_code, override_state, source, is_active, reason, starts_at
         ) values ($1, 'ai_assistant', 'enabled', 'manual', true, 'sse fixture', now())
         on conflict (company_id, feature_code) where (is_active = true)
         do update set override_state = 'enabled'`,
        [nextCompanyId],
      );
    }
    const id = randomUUID();
    const email = `sse-${label}-${id}@example.test`;
    const password = `SsePass-${label}-1`;
    userIds.push(id);
    await pool.query(
      `insert into auth.users (
         id, instance_id, aud, role, email, encrypted_password,
         email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
       ) values (
         $1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
         $2, crypt($3, gen_salt('bf')), now(),
         '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now()
       )`,
      [id, email, password],
    );
    await pool.query(
      `insert into public.profiles (id, user_id, email, company_id, is_active, is_super_admin, role)
       values ($1::uuid, $1::uuid, $2, $3::uuid, true, $4, 'admin')
       on conflict (id) do update
         set company_id = excluded.company_id,
             is_active = true,
             is_super_admin = excluded.is_super_admin`,
      [id, email, nextCompanyId, superAdmin],
    );
    const role = await pool.query(
      `select id from public.roles where company_id = $1::uuid order by name limit 1`,
      [nextCompanyId],
    );
    if (role.rows[0]?.id && label !== "b") {
      await pool.query(
        `insert into public.user_roles (user_id, role_id) values ($1::uuid, $2::uuid) on conflict do nothing`,
        [id, role.rows[0].id],
      );
    }
    const codes = label === "b"
      ? ["notification.read", "customers.view"]
      : ["notification.read", "ai.conversations.view", "customers.view"];
    for (const code of codes) {
      await pool.query(
        `insert into public.user_permissions (user_id, permission_id)
         select $1::uuid, p.id from public.permissions p where p.code = $2
         on conflict do nothing`,
        [id, code],
      );
    }
    return { id, email, companyId: nextCompanyId, password };
  }

  async function login(user: FixtureUser): Promise<string> {
    const response = await fetch(`${origin}/api/first-party/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1" },
      body: JSON.stringify({ email: user.email, password: user.password }),
    });
    assert.equal(response.status, 200);
    const payload = await response.json() as { accessToken?: string };
    assert.equal(typeof payload.accessToken, "string");
    return payload.accessToken ?? "";
  }

  async function openStream(token: string | null, companyId: string) {
    const url = token
      ? `${origin}/api/realtime/stream?companyId=${encodeURIComponent(companyId)}`
      : `${origin}/api/realtime/stream?companyId=${encodeURIComponent(companyId)}`;
    const response = await fetch(url, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    return response;
  }

  async function readEvents(response: Response, waitMs: number) {
    const reader = response.body?.getReader();
    assert.ok(reader);
    const decoder = new TextDecoder();
    let buffer = "";
    const events: Array<Record<string, unknown>> = [];
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      const remaining = Math.max(1, deadline - Date.now());
      const chunk = await Promise.race([
        reader.read(),
        new Promise<{ done: false; value: undefined }>((resolve) => setTimeout(() => resolve({ done: false, value: undefined }), remaining)),
      ]);
      if (!chunk.value) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        const raw = part.split("\n").find((item) => item.startsWith("data: {"));
        if (!raw) continue;
        events.push(JSON.parse(raw.slice(6)) as Record<string, unknown>);
      }
    }
    return events;
  }

  it("rejects an unauthenticated subscriber", async () => {
    const response = await openStream(null, userA.companyId);
    assert.equal(response.status, 401);
  });

  it("isolates companies, private notifications, and conversation readers", async () => {
    const tokenA = await login(userA);
    const tokenB = await login(userB);
    const tokenC = await login(userC);
    const tokenAdmin = await login(admin);

    const streamA = await openStream(tokenA, userA.companyId);
    const streamB = await openStream(tokenB, userA.companyId);
    const streamC = await openStream(tokenC, userC.companyId);
    const streamAdmin = await openStream(tokenAdmin, userA.companyId);
    assert.equal(streamA.status, 200);
    assert.equal(streamB.status, 200);
    assert.equal(streamC.status, 200);
    assert.equal(streamAdmin.status, 200);

    const foreign = await openStream(tokenA, userC.companyId);
    assert.equal(foreign.status, 403);

    const assistant = await pool.query(
      `select id from public.ai_assistant_settings where company_id = $1 and deleted_at is null limit 1`,
      [userA.companyId],
    );
    if (!assistant.rows[0]?.id) {
      const created = await pool.query(
        `insert into public.ai_assistant_settings (company_id, assistant_name) values ($1, 'SSE fixture') returning id`,
        [userA.companyId],
      );
      assistant.rows[0] = created.rows[0];
    }
    const conversation = await pool.query(
      `insert into public.conversations (company_id, ai_assistant_id, channel_type, state, assigned_user_id)
       values ($1, $2, 'whatsapp', 'waiting_user', $3)
       returning id`,
      [userA.companyId, assistant.rows[0].id, userA.id],
    );

    const pendingA = readEvents(streamA, 2500);
    const pendingB = readEvents(streamB, 2500);
    const pendingC = readEvents(streamC, 2500);
    const pendingAdmin = readEvents(streamAdmin, 2500);
    let eventsA: Array<Record<string, unknown>> = [];
    let eventsB: Array<Record<string, unknown>> = [];
    let eventsC: Array<Record<string, unknown>> = [];
    let eventsAdmin: Array<Record<string, unknown>> = [];
    try {
      await pool.query(
        `insert into public.notifications (company_id, user_id, title, message, type, category)
         values ($1, $2, 'private-a', 'secret-a', 'info', 'system')`,
        [userA.companyId, userA.id],
      );
      await pool.query(
        `insert into public.notifications (company_id, user_id, title, message, type, category)
         values ($1, null, 'ops', 'company-ops', 'info', 'system')`,
        [userA.companyId],
      );
      await pool.query(
        `insert into public.conversation_messages (conversation_id, message_type, content_type, content, status, sequence_number)
         values ($1, 'incoming', 'text', 'hello-authorized', 'sent', 1)`,
        [conversation.rows[0].id],
      );
      [eventsA, eventsB, eventsC, eventsAdmin] = await Promise.all([pendingA, pendingB, pendingC, pendingAdmin]);
    } finally {
      await Promise.all([streamA, streamB, streamC, streamAdmin, foreign].map((response) => response.body?.cancel().catch(() => undefined)));
    }
    const tables = (events: Array<Record<string, unknown>>) => events.map((event) => String(event.table));
    const summary = eventsA.map((event) => `${String(event.table)}:${String((event.new as { title?: string } | undefined)?.title ?? "")}`).join(",");
    assert.equal(
      eventsA.some((event) => event.table === "notifications" && (event.new as { title?: string } | undefined)?.title === "private-a"),
      true,
      `user A events: ${summary || "none"}`,
    );
    assert.equal(eventsB.some((event) => event.table === "notifications" && (event.new as { title?: string } | undefined)?.title === "private-a"), false);
    assert.equal(eventsAdmin.some((event) => event.table === "notifications" && (event.new as { title?: string } | undefined)?.title === "private-a"), false);
    assert.equal(eventsA.some((event) => event.table === "notifications" && (event.new as { title?: string } | undefined)?.title === "ops"), true);
    assert.equal(eventsC.some((event) => String(event.companyId) === userA.companyId), false);
    assert.equal(eventsA.some((event) => event.table === "conversation_messages"), true);
    assert.equal(eventsB.some((event) => event.table === "conversation_messages"), false);
    assert.equal(tables(eventsC).includes("conversation_messages"), false);
  });

  it("rejects a revoked access token and accepts a refreshed token", async () => {
    const loginResponse = await fetch(`${origin}/api/first-party/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1" },
      body: JSON.stringify({ email: userA.email, password: userA.password }),
    });
    assert.equal(loginResponse.status, 200);
    const session = await loginResponse.json() as { accessToken: string; refreshToken: string };
    const refreshResponse = await fetch(`${origin}/api/first-party/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: session.refreshToken }),
    });
    assert.equal(refreshResponse.status, 200);
    const refreshed = await refreshResponse.json() as { accessToken: string; refreshToken: string };
    const replay = await fetch(`${origin}/api/first-party/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: session.refreshToken }),
    });
    assert.equal(replay.status, 200);

    await fetch(`${origin}/api/first-party/logout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: refreshed.refreshToken }),
    });
    const revoked = await openStream(refreshed.accessToken, userA.companyId);
    assert.equal(revoked.status, 401);

    const nextLogin = await fetch(`${origin}/api/first-party/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1" },
      body: JSON.stringify({ email: userA.email, password: userA.password }),
    });
    assert.equal(nextLogin.status, 200);
    const next = await nextLogin.json() as { accessToken: string };
    const reopened = await openStream(next.accessToken, userA.companyId);
    assert.equal(reopened.status, 200);
    await reopened.body?.cancel();
  });

  it("closes an open stream after the session is revoked", async () => {
    const loginResponse = await fetch(`${origin}/api/first-party/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1" },
      body: JSON.stringify({ email: userA.email, password: userA.password }),
    });
    assert.equal(loginResponse.status, 200);
    const session = await loginResponse.json() as { accessToken: string; refreshToken: string };
    const stream = await openStream(session.accessToken, userA.companyId);
    assert.equal(stream.status, 200);
    const reader = stream.body?.getReader();
    assert.ok(reader);
    await fetch(`${origin}/api/first-party/logout`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: session.refreshToken }),
    });
    const started = Date.now();
    let closed = false;
    while (Date.now() - started < 8000) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise<{ done: false; value: undefined }>((resolve) => setTimeout(() => resolve({ done: false, value: undefined }), 500)),
      ]);
      if (chunk.done) {
        closed = true;
        break;
      }
    }
    await reader.cancel().catch(() => undefined);
    assert.equal(closed, true);
  });
});
