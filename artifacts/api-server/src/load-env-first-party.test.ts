import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "load-env.ts"), "utf8");

describe("first-party database startup", () => {
  it("does not rebuild DATABASE_URL from a hosted Supabase pooler password", () => {
    assert.doesNotMatch(source, /pooler\.supabase\.com/);
    assert.match(source, /First-party startup requires an explicit DATABASE_URL/);
  });
});
