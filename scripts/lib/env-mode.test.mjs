import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  assertProductionEnvironmentSafety,
  assertStagingEnvironmentSafety,
  isRecordedProductionSupabaseUrl,
  LOCAL_OPTIONAL_MERGE_KEYS,
  recordedProductionSupabaseOrigin,
  resolveValueorEnv,
} from "./env-mode.mjs";
import { loadProjectEnv } from "./load-project-env.mjs";

const stagingBase = {
  VALUEOR_ENV: "staging",
  SUPABASE_URL: "https://staging-example.supabase.co",
  VITE_API_SERVER_URL: "https://staging-api.example.test",
  DATABASE_URL: "postgresql://postgres.staging-example:placeholder@aws-0-eu-north-1.pooler.supabase.com:5432/postgres",
  SESSION_SECRET: "staging-session-secret",
  INTERNAL_API_KEY: "staging-internal-key",
  SUPABASE_SERVICE_ROLE_KEY: "staging-service-role",
};

describe("environment isolation", () => {
  it("keeps staging distinct from local and production", () => {
    assert.equal(resolveValueorEnv("staging"), "staging");
    assert.equal(resolveValueorEnv("stage"), "staging");
    assert.equal(resolveValueorEnv("local"), "local");
    assert.equal(resolveValueorEnv("production"), "production");
    assert.equal(resolveValueorEnv("preview"), "local");
  });

  it("rejects a staging profile that points at Production or loopback", () => {
    assert.doesNotThrow(() => assertStagingEnvironmentSafety(stagingBase));
    assert.throws(
      () => assertStagingEnvironmentSafety({ ...stagingBase, SUPABASE_URL: recordedProductionSupabaseOrigin() }),
      /recorded Production project/,
    );
    assert.throws(
      () => assertStagingEnvironmentSafety({ ...stagingBase, VITE_API_SERVER_URL: "https://api.valueor.org" }),
      /local listener or a non-Production HTTPS tunnel/,
    );
    assert.doesNotThrow(() => assertStagingEnvironmentSafety({
      ...stagingBase,
      VITE_API_SERVER_URL: "http://127.0.0.1:3011",
      EXPO_PUBLIC_API_URL: "",
    }));
    assert.throws(
      () => assertStagingEnvironmentSafety({ ...stagingBase, EXPO_PUBLIC_API_URL: "https://api.valueor.org" }),
      /temporary HTTPS tunnel/,
    );
    assert.throws(
      () => assertStagingEnvironmentSafety({ ...stagingBase, SUPABASE_URL: "http://127.0.0.1:54321" }),
      /hosted Supabase project/,
    );
    const origin = recordedProductionSupabaseOrigin();
    const ref = new URL(origin).hostname.split(".")[0];
    try {
      assertStagingEnvironmentSafety({ ...stagingBase, SUPABASE_URL: origin });
    } catch (error) {
      assert.equal(error instanceof Error && error.message.includes(ref), false);
      assert.equal(isRecordedProductionSupabaseUrl(origin), true);
    }
  });

  it("rejects staging credentials when the process is production", () => {
    assert.doesNotThrow(() => assertProductionEnvironmentSafety({
      VALUEOR_ENV: "production",
      SUPABASE_URL: recordedProductionSupabaseOrigin(),
    }));
    assert.throws(
      () => assertProductionEnvironmentSafety({
        VALUEOR_ENV: "production",
        SUPABASE_URL: "https://staging-example.supabase.co",
      }),
      /not the recorded Production project/,
    );
    assert.doesNotThrow(() => assertProductionEnvironmentSafety({ VALUEOR_ENV: "local", SUPABASE_URL: "http://127.0.0.1:54321" }));
  });

  it("does not merge WEBHOOK_EXECUTE_AI from root .env into LOCAL_OPTIONAL_MERGE_KEYS", () => {
    assert.equal(LOCAL_OPTIONAL_MERGE_KEYS.includes("WEBHOOK_EXECUTE_AI"), false);
  });

  it("keeps LOCAL WEBHOOK_EXECUTE_AI from .env.localstack even when root .env has false", () => {
    const root = mkdtempSync(join(tmpdir(), "valueor-env-ai-"));
    try {
      writeFileSync(
        join(root, ".env.localstack"),
        [
          "VALUEOR_ENV=local",
          "SUPABASE_URL=http://127.0.0.1:54321",
          "VITE_SUPABASE_URL=http://127.0.0.1:54321",
          "DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres",
          "WEBHOOK_EXECUTE_AI=true",
          "PUBLIC_WEB_CHAT_API_ENABLED=true",
          "",
        ].join("\n"),
        "utf8",
      );
      writeFileSync(
        join(root, ".env"),
        [
          "VALUEOR_ENV=production",
          "WEBHOOK_EXECUTE_AI=false",
          "PUBLIC_WEB_CHAT_API_ENABLED=true",
          "",
        ].join("\n"),
        "utf8",
      );
      mkdirSync(join(root, "artifacts", "platform-worker"), { recursive: true });
      const loaded = loadProjectEnv(root, { assertSafety: false, mergeProcessEnv: false });
      assert.equal(loaded.WEBHOOK_EXECUTE_AI, "true");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("does not import WEBHOOK_EXECUTE_AI=false from root .env when localstack omits the key", () => {
    const root = mkdtempSync(join(tmpdir(), "valueor-env-ai-omit-"));
    try {
      writeFileSync(
        join(root, ".env.localstack"),
        [
          "VALUEOR_ENV=local",
          "SUPABASE_URL=http://127.0.0.1:54321",
          "VITE_SUPABASE_URL=http://127.0.0.1:54321",
          "DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54322/postgres",
          "",
        ].join("\n"),
        "utf8",
      );
      writeFileSync(join(root, ".env"), "WEBHOOK_EXECUTE_AI=false\n", "utf8");
      mkdirSync(join(root, "artifacts", "platform-worker"), { recursive: true });
      const loaded = loadProjectEnv(root, { assertSafety: false, mergeProcessEnv: false });
      assert.equal(loaded.WEBHOOK_EXECUTE_AI, undefined);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
