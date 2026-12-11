import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createSessionQueryClient } from "./create-session-client.js";
import { PostgresSessionStore } from "./postgres-session-store.js";
import {
  classifySessionPruneError,
  isSessionPrunePoolerCompatibilityError,
  resolveSessionStoreConnectionString,
} from "./session-prune-errors.js";

describe("session prune pooler compatibility", () => {
  it("classifies ENOIDENTIFIER / tenant identifier messages as pooler noise", () => {
    const err = Object.assign(new Error("query failed"), { code: "ENOIDENTIFIER" });
    assert.equal(isSessionPrunePoolerCompatibilityError(err), true);
    assert.equal(classifySessionPruneError(err), "pooler_enoidentifier");
    assert.equal(
      isSessionPrunePoolerCompatibilityError(
        new Error("ENOIDENTIFIER no tenant identifier (external_id or sni_hostname required)"),
      ),
      true,
    );
    assert.equal(
      isSessionPrunePoolerCompatibilityError(new Error("Tenant or user not found")),
      true,
    );
  });

  it("does not swallow unrelated prune failures", () => {
    assert.equal(isSessionPrunePoolerCompatibilityError(new Error("relation does not exist")), false);
    assert.equal(classifySessionPruneError(new Error("permission denied")), "other");
    assert.equal(isSessionPrunePoolerCompatibilityError(null), false);
  });

  it("prefers SESSION_DATABASE_URL when set", () => {
    assert.equal(
      resolveSessionStoreConnectionString({
        SESSION_DATABASE_URL: "postgresql://postgres@127.0.0.1:54322/postgres",
        DATABASE_URL: "postgresql://postgres.valueor-selfhost@127.0.0.1:5432/postgres",
      }),
      "postgresql://postgres@127.0.0.1:54322/postgres",
    );
    assert.equal(
      resolveSessionStoreConnectionString({
        DATABASE_URL: "postgresql://postgres.valueor-selfhost@127.0.0.1:5432/postgres",
      }),
      "postgresql://postgres.valueor-selfhost@127.0.0.1:5432/postgres",
    );
  });

  it("soft-handles ENOIDENTIFIER prune failures without throwing", async () => {
    const errors: Array<{ kind?: string }> = [];
    let queries = 0;
    const client = {
      query: async () => {
        queries += 1;
        throw Object.assign(new Error("no tenant identifier (external_id or sni_hostname required)"), {
          code: "ENOIDENTIFIER",
        });
      },
    };
    const store = new PostgresSessionStore(client, {
      pruneIntervalMs: 60_000,
      poolerErrorCooldownMs: 60_000,
      onError: (_error, meta) => {
        errors.push({ kind: meta?.kind });
      },
    });
    await store.pruneExpired();
    await store.pruneExpired();
    store.stop();
    assert.equal(queries, 1);
    assert.equal(errors.length, 1);
    assert.equal(errors[0]?.kind, "pooler_enoidentifier");
  });

  it("reuses the shared pool when SESSION_DATABASE_URL is unset", () => {
    const shared = { query: async () => ({ rows: [] }) };
    const resolved = createSessionQueryClient({
      sharedPool: shared,
      env: { DATABASE_URL: "postgresql://postgres@127.0.0.1:5432/postgres" },
      createPool: () => {
        throw new Error("must not create a dedicated pool");
      },
    });
    assert.equal(resolved.client, shared);
    assert.equal(resolved.ownsPool, false);
  });

  it("builds a dedicated client when SESSION_DATABASE_URL differs", () => {
    const shared = { query: async () => ({ rows: [] }) };
    const dedicated = { query: async () => ({ rows: [] }) };
    const resolved = createSessionQueryClient({
      sharedPool: shared,
      env: {
        DATABASE_URL: "postgresql://postgres@127.0.0.1:5432/postgres",
        SESSION_DATABASE_URL: "postgresql://postgres@127.0.0.1:54322/postgres",
      },
      createPool: (url) => {
        assert.equal(url, "postgresql://postgres@127.0.0.1:54322/postgres");
        return dedicated;
      },
    });
    assert.equal(resolved.client, dedicated);
    assert.equal(resolved.ownsPool, true);
  });
});
