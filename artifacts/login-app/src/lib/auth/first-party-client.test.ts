import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

describe("first-party auth client gate", () => {
  it("uses the first-party client even when the historical cutover flag is unset", () => {
    const client = readFileSync(resolve(here, "first-party-client.ts"), "utf8");
    const context = readFileSync(resolve(here, "../../context/auth-context.tsx"), "utf8");
    assert.match(client, /return true/);
    assert.match(client, /\/api\/first-party\//);
    assert.match(context, /supabase\.auth\.signInWithPassword/);
    assert.doesNotMatch(context, /loginWithFirstParty/);
    const supabase = readFileSync(resolve(here, "../supabase.ts"), "utf8");
    assert.match(supabase, /createContaboBrowserClient/);
    assert.doesNotMatch(supabase, /createClient\(/);
    assert.doesNotMatch(supabase, /VITE_SUPABASE_URL/);
  });
});
