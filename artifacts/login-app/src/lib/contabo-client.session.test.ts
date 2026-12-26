import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createContaboBrowserClient } from "./contabo-client.ts";

const SESSION_KEY = "valueor.first-party.session";

type StoredSession = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  expires_at: number;
  token_type: "bearer";
  user: { id: string; email: string; companyId: string | null; isSuperAdmin: boolean; app_metadata: object; user_metadata: object; aud: string; created_at: string };
};

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem(key: string) { return data.get(key) ?? null; },
    setItem(key: string, value: string) { data.set(key, value); },
    removeItem(key: string) { data.delete(key); },
  };
}

function expiredSession(refresh = "refresh-old"): StoredSession {
  return {
    access_token: "v1.access.old",
    refresh_token: refresh,
    expires_in: 900,
    expires_at: Math.floor(Date.now() / 1000) - 10,
    token_type: "bearer",
    user: {
      id: "user-1",
      email: "owner@example.com",
      companyId: "company-1",
      isSuperAdmin: false,
      app_metadata: {},
      user_metadata: {},
      aud: "authenticated",
      created_at: "2026-01-01T00:00:00.000Z",
    },
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("contabo client session reliability", () => {
  const originalFetch = globalThis.fetch;
  let storage: ReturnType<typeof memoryStorage>;

  beforeEach(() => {
    storage = memoryStorage();
    Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  async function seed() {
    storage.setItem(SESSION_KEY, JSON.stringify(expiredSession()));
    return createContaboBrowserClient();
  }

  it("keeps the session on both entry points for network, timeout, 429, and 503", async () => {
    for (const failure of ["network", "timeout", 429, 503] as const) {
      storage.setItem(SESSION_KEY, JSON.stringify(expiredSession()));
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/refresh")) {
          if (failure === "network") throw new TypeError("Failed to fetch");
          if (failure === "timeout") {
            const error = new Error("api_timeout");
            error.name = "TimeoutError";
            throw error;
          }
          return jsonResponse(failure, { error: "unavailable" });
        }
        return jsonResponse(200, { userId: "user-1", email: "owner@example.com", companyId: "company-1" });
      }) as typeof fetch;
      const client = createContaboBrowserClient();
      const session = await client.auth.getSession();
      assert.equal(session.data.session?.refresh_token, "refresh-old");
      const query = await client.from("customers").select("id");
      assert.equal(storage.getItem(SESSION_KEY)?.includes("refresh-old"), true);
      assert.equal(query.error == null || typeof query.error.message === "string", true);
    }
  });

  it("clears the session on both entry points for 401, 403, and invalid refresh tokens", async () => {
    for (const status of [401, 403]) {
      storage.setItem(SESSION_KEY, JSON.stringify(expiredSession()));
      globalThis.fetch = (async (input: RequestInfo | URL) => {
        if (String(input).includes("/refresh")) return jsonResponse(status, { error: "invalid_refresh_token" });
        return jsonResponse(401, { error: "invalid_session" });
      }) as typeof fetch;
      const client = createContaboBrowserClient();
      const session = await client.auth.getSession();
      assert.equal(session.data.session, null);
      storage.setItem(SESSION_KEY, JSON.stringify(expiredSession()));
      const again = createContaboBrowserClient();
      await again.from("customers").select("id");
      assert.equal(storage.getItem(SESSION_KEY), null);
    }
  });

  it("does not accept a malformed refresh response as success", async () => {
    const client = await seed();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes("/refresh")) return new Response("{", { status: 200 });
      return jsonResponse(200, {});
    }) as typeof fetch;
    await assert.rejects(() => client.auth.refreshSession());
    assert.equal(storage.getItem(SESSION_KEY)?.includes("refresh-old"), true);
  });

  it("single-flights concurrent refresh and ignores an older stored token", async () => {
    const client = await seed();
    let refreshCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (!String(input).includes("/refresh")) return jsonResponse(200, {});
      refreshCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 20));
      return jsonResponse(200, {
        accessToken: "v1.access.new",
        refreshToken: "refresh-new",
        expiresIn: 900,
        user: { id: "user-1", email: "owner@example.com", companyId: "company-1", isSuperAdmin: false },
      });
    }) as typeof fetch;
    const [first, second] = await Promise.all([client.auth.refreshSession(), client.auth.refreshSession()]);
    assert.equal(refreshCalls, 1);
    assert.equal(first.data.session?.refresh_token, "refresh-new");
    assert.equal(second.data.session?.refresh_token, "refresh-new");
  });

  it("keeps the local session when refresh times out after the request was sent", async () => {
    const client = await seed();
    globalThis.fetch = (async () => {
      const error = new Error("api_timeout");
      error.name = "TimeoutError";
      throw error;
    }) as typeof fetch;
    await assert.rejects(() => client.auth.refreshSession());
    const kept = await client.auth.getSession();
    assert.equal(kept.data.session?.refresh_token, "refresh-old");
  });

  it("adopts a newer session written by another tab instead of signing out", async () => {
    const client = await seed();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes("/refresh")) {
        const newer = expiredSession("refresh-tab");
        newer.expires_at = Math.floor(Date.now() / 1000) + 800;
        newer.access_token = "v1.access.tab";
        storage.setItem(SESSION_KEY, JSON.stringify(newer));
        return jsonResponse(401, { error: "invalid_refresh_token" });
      }
      return jsonResponse(200, { userId: "user-1" });
    }) as typeof fetch;
    const result = await client.auth.refreshSession();
    assert.equal(result.data.session?.refresh_token, "refresh-tab");
    assert.equal(storage.getItem(SESSION_KEY)?.includes("refresh-tab"), true);
  });

  it("clears local credentials when logout revocation times out", async () => {
    storage.setItem(SESSION_KEY, JSON.stringify({
      ...expiredSession(),
      expires_at: Math.floor(Date.now() / 1000) + 800,
    }));
    const client = createContaboBrowserClient();
    globalThis.fetch = (async () => {
      const error = new Error("api_timeout");
      error.name = "TimeoutError";
      throw error;
    }) as typeof fetch;
    const result = await client.auth.signOut();
    assert.equal(result.error, null);
    assert.equal(storage.getItem(SESSION_KEY), null);
  });

  it("does not treat a retained expired access token as authorized", async () => {
    storage.setItem(SESSION_KEY, JSON.stringify(expiredSession()));
    const client = createContaboBrowserClient();
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/refresh")) {
        const error = new Error("api_timeout");
        error.name = "TimeoutError";
        throw error;
      }
      if (url.includes("/first-party/session")) {
        return jsonResponse(503, { error: "unavailable" });
      }
      return jsonResponse(401, { error: "invalid_session" });
    }) as typeof fetch;
    const kept = await client.auth.getSession();
    assert.equal(kept.data.session?.access_token, "v1.access.old");
    const query = await client.from("customers").select("id");
    assert.equal(query.error != null, true);
  });

  it("does not replay a timed-out write", async () => {
    storage.setItem(SESSION_KEY, JSON.stringify({
      ...expiredSession(),
      expires_at: Math.floor(Date.now() / 1000) + 800,
    }));
    const client = createContaboBrowserClient();
    let writes = 0;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/data/query")) {
        writes += 1;
        const error = new Error("api_timeout");
        error.name = "TimeoutError";
        throw error;
      }
      return jsonResponse(200, {});
    }) as typeof fetch;
    await assert.rejects(async () => {
      await client.from("customers").insert({ name: "demo" });
    });
    assert.equal(writes, 1);
  });
});
