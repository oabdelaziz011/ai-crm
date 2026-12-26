import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isProductionRuntime,
  loadPlatformEnv,
  productionWebhookSignatureDisabled,
  webhookRequireSecret,
} from "./env.js";

const productionSecrets = {
  SESSION_SECRET: "prod-session-secret-value",
  DATABASE_URL: "postgresql://postgres:secret@127.0.0.1:5432/postgres",
  FIRST_PARTY_AUTH_SECRET: "prod-first-party-auth-secret-value",
  VALUEOR_FILE_STORAGE_ROOT: "/var/lib/valueor/storage",
  INTERNAL_API_KEY: "prod-internal-key-value",
};

function withEnv(overrides: Record<string, string | undefined>, run: () => void): void {
  const keys = new Set([
    "NODE_ENV",
    "VALUEOR_ENV",
    "WEBHOOK_REQUIRE_SIGNATURE",
    ...Object.keys(productionSecrets),
  ]);
  const previous = new Map<string, string | undefined>();
  for (const key of keys) previous.set(key, process.env[key]);
  try {
    for (const [key, value] of Object.entries({ ...productionSecrets, ...overrides })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe("production webhook signature configuration", () => {
  it("treats NODE_ENV=production or VALUEOR_ENV=production as production", () => {
    assert.equal(isProductionRuntime("production", "local"), true);
    assert.equal(isProductionRuntime("development", "production"), true);
    assert.equal(isProductionRuntime(" production ", "local"), true);
    assert.equal(isProductionRuntime("development", "local"), false);
    assert.equal(isProductionRuntime("test", "local"), false);
  });

  it("always requires signatures in production even if the flag is false", () => {
    assert.equal(webhookRequireSecret({ nodeEnv: "production", valueorEnv: "production" }), true);
    assert.equal(webhookRequireSecret({ nodeEnv: "development", valueorEnv: "production" }), true);
    assert.equal(webhookRequireSecret({ nodeEnv: "development", valueorEnv: "local" }), false);
    assert.equal(productionWebhookSignatureDisabled("false"), true);
    assert.equal(productionWebhookSignatureDisabled(" FALSE "), true);
    assert.equal(productionWebhookSignatureDisabled("true"), false);
    assert.equal(productionWebhookSignatureDisabled(undefined), false);
  });

  it("rejects NODE_ENV=production with WEBHOOK_REQUIRE_SIGNATURE=false", () => {
    withEnv(
      {
        NODE_ENV: "production",
        VALUEOR_ENV: "production",
        WEBHOOK_REQUIRE_SIGNATURE: "false",
      },
      () => {
        assert.throws(
          () => loadPlatformEnv(),
          /WEBHOOK_REQUIRE_SIGNATURE cannot disable signature verification in production/,
        );
      },
    );
  });

  it("rejects VALUEOR_ENV=production when NODE_ENV is not production and the flag is false", () => {
    withEnv(
      {
        NODE_ENV: "development",
        VALUEOR_ENV: "production",
        WEBHOOK_REQUIRE_SIGNATURE: "false",
      },
      () => {
        assert.throws(
          () => loadPlatformEnv(),
          /WEBHOOK_REQUIRE_SIGNATURE cannot disable signature verification in production/,
        );
      },
    );
  });

  it("loads production with signatures required when the flag is unset", () => {
    withEnv(
      {
        NODE_ENV: "production",
        VALUEOR_ENV: "production",
        WEBHOOK_REQUIRE_SIGNATURE: undefined,
      },
      () => {
        const env = loadPlatformEnv();
        assert.equal(env.webhookRequireSignature, true);
        assert.equal(webhookRequireSecret(env), true);
      },
    );
  });

  it("keeps documented development behavior when the flag is false", () => {
    withEnv(
      {
        NODE_ENV: "development",
        VALUEOR_ENV: "local",
        WEBHOOK_REQUIRE_SIGNATURE: "false",
        SESSION_SECRET: undefined,
        DATABASE_URL: undefined,
        FIRST_PARTY_AUTH_SECRET: undefined,
        VALUEOR_FILE_STORAGE_ROOT: undefined,
        INTERNAL_API_KEY: undefined,
      },
      () => {
        const env = loadPlatformEnv();
        assert.equal(env.webhookRequireSignature, false);
        assert.equal(webhookRequireSecret(env), false);
      },
    );
  });
});
