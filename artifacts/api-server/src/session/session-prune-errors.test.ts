import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifySessionPruneError,
  isSessionPrunePoolerCompatibilityError,
  resolveSessionStoreConnectionString,
} from "./session-prune-errors.js";

describe("session prune pooler compatibility", () => {
  it("classifies ENOIDENTIFIER as pooler compatibility noise", () => {
    const err = Object.assign(new Error("query failed"), { code: "ENOIDENTIFIER" });
    assert.equal(isSessionPrunePoolerCompatibilityError(err), true);
    assert.equal(classifySessionPruneError(err), "pooler_enoidentifier");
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
});
