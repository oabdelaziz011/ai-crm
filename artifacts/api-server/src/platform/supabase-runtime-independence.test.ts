import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { firstPartyRuntimeEnabled, firstPartyTokenAccepted } from "./first-party-mode.js";
import { loadPlatformEnv } from "../config/env.js";

const srcRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (path.endsWith(".ts") && !path.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

describe("supabase runtime independence", () => {
  it("keeps first-party runtime enabled when the historical flag is off", () => {
    const previous = process.env.VALUEOR_FIRST_PARTY_AUTH;
    process.env.VALUEOR_FIRST_PARTY_AUTH = "off";
    assert.equal(firstPartyRuntimeEnabled(), true);
    assert.equal(firstPartyTokenAccepted(), true);
    if (previous === undefined) delete process.env.VALUEOR_FIRST_PARTY_AUTH;
    else process.env.VALUEOR_FIRST_PARTY_AUTH = previous;
  });

  it("does not call the Supabase SDK client from application runtime files", () => {
    const offenders = walk(srcRoot).filter((file) => {
      const text = readFileSync(file, "utf8");
      return /\bcreateClient\s*\(/.test(text) || /auth\.getUser\s*\(/.test(text);
    });
    assert.deepEqual(offenders, []);
  });

  it("starts production env checks without Supabase credentials", () => {
    const previous = {
      NODE_ENV: process.env.NODE_ENV,
      SESSION_SECRET: process.env.SESSION_SECRET,
      DATABASE_URL: process.env.DATABASE_URL,
      FIRST_PARTY_AUTH_SECRET: process.env.FIRST_PARTY_AUTH_SECRET,
      VALUEOR_FILE_STORAGE_ROOT: process.env.VALUEOR_FILE_STORAGE_ROOT,
      INTERNAL_API_KEY: process.env.INTERNAL_API_KEY,
      SUPABASE_URL: process.env.SUPABASE_URL,
      SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
      VALUEOR_FIRST_PARTY_AUTH: process.env.VALUEOR_FIRST_PARTY_AUTH,
    };
    process.env.NODE_ENV = "production";
    process.env.SESSION_SECRET = "prod-session-secret-value";
    process.env.DATABASE_URL = "postgresql://postgres:secret@127.0.0.1:5432/postgres";
    process.env.FIRST_PARTY_AUTH_SECRET = "prod-first-party-auth-secret-value";
    process.env.VALUEOR_FILE_STORAGE_ROOT = "/var/lib/valueor/storage";
    process.env.INTERNAL_API_KEY = "prod-internal-key-value";
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.VALUEOR_FIRST_PARTY_AUTH;
    const env = loadPlatformEnv();
    assert.equal(env.nodeEnv, "production");
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
});
