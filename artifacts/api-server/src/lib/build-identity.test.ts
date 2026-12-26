import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { readBuildIdentity } from "./build-identity.ts";

const RELEASE_SHA = "42a173e48e30bfffb1de03f5520ab2c12fe7d9cf";
const OTHER_SHA = "93b3e8ef81561c643587ae2ca7af48d439e08ad2";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "valueor-build-identity-"));
}

describe("API build identity", () => {
  it("prefers RELEASE_SHA over git and env so the artifact identity wins", () => {
    const cwd = tempDir();
    writeFileSync(join(cwd, "RELEASE_SHA"), `${RELEASE_SHA}\n`);
    mkdirSync(join(cwd, ".git"));
    const identity = readBuildIdentity({
      cwd,
      env: { VALUEOR_BUILD_COMMIT: OTHER_SHA, WEBHOOK_BUILD_COMMIT: OTHER_SHA },
    });
    assert.equal(identity.commit, RELEASE_SHA);
    assert.equal(identity.source, "release_sha");
  });

  it("reads RELEASE_SOURCE.json when RELEASE_SHA is absent", () => {
    const cwd = tempDir();
    writeFileSync(join(cwd, "RELEASE_SOURCE.json"), JSON.stringify({ commit: RELEASE_SHA }));
    const identity = readBuildIdentity({ cwd, env: {} });
    assert.equal(identity.commit, RELEASE_SHA);
    assert.equal(identity.source, "release_source");
  });

  it("accepts a full env SHA and rejects secrets or short values", () => {
    const cwd = tempDir();
    assert.deepEqual(readBuildIdentity({ cwd, env: { VALUEOR_BUILD_COMMIT: RELEASE_SHA } }), {
      commit: RELEASE_SHA,
      source: "env",
    });
    assert.deepEqual(readBuildIdentity({ cwd, env: { WEBHOOK_BUILD_COMMIT: "not-a-sha" } }), {
      commit: null,
      source: null,
    });
    assert.deepEqual(readBuildIdentity({ cwd, env: { WEBHOOK_BUILD_COMMIT: "42a173e" } }), {
      commit: null,
      source: null,
    });
  });

  it("returns null instead of inventing a SHA when no artifact identity exists", () => {
    const cwd = tempDir();
    writeFileSync(join(cwd, "RELEASE_SHA"), "undefined\n");
    assert.deepEqual(readBuildIdentity({ cwd, env: { SESSION_SECRET: "do-not-report" } }), {
      commit: null,
      source: null,
    });
  });
});
