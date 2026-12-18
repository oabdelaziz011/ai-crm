import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveAuthErrorKey } from "../auth-errors.ts";

const here = dirname(fileURLToPath(import.meta.url));

describe("login error mapping contract", () => {
  it("maps Contabo first-party invalid_credentials responses to invalidCredentials", () => {
    // Mirrors Contabo client: postAuth throws Error(payload.error)
    const apiError = { error: "invalid_credentials" };
    const thrown = new Error(apiError.error);
    const clientError = { message: thrown.message, code: thrown.message, status: 401 };
    assert.equal(resolveAuthErrorKey(clientError), "invalidCredentials");
  });

  it("keeps signInWithPassword returning code for first-party machine errors", () => {
    const source = readFileSync(resolve(here, "../contabo-client.ts"), "utf8");
    assert.match(source, /code:\s*message/);
    assert.match(source, /signInWithPassword/);
  });
});
