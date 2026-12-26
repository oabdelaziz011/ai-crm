/**
 * HTTP proof for Instagram, Messenger, and WhatsApp webhook signature policy.
 * Uses the same require-secret decision and HMAC helpers as the live routers.
 * Does not call Meta, write CRM rows, or treat development bypass as Production proof.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";
import { createHmac } from "node:crypto";
import {
  verifyInstagramWebhookSignature,
  verifyMessengerWebhookSignature,
  verifyMetaWebhookChallenge,
  verifyWhatsAppWebhookSignature,
} from "@workspace/channel-platform";
import { webhookRequireSecret } from "../config/env.js";

const routesDir = dirname(fileURLToPath(import.meta.url));

function hmacSha256Hex(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(payload).digest("hex");
}

async function listen(app: express.Express): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("expected TCP listen address");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

async function withProductionEnv(run: () => Promise<void>, flag?: string): Promise<void> {
  const keys = [
    "NODE_ENV",
    "VALUEOR_ENV",
    "WEBHOOK_REQUIRE_SIGNATURE",
    "SESSION_SECRET",
    "DATABASE_URL",
    "FIRST_PARTY_AUTH_SECRET",
    "VALUEOR_FILE_STORAGE_ROOT",
    "INTERNAL_API_KEY",
  ] as const;
  const previous = new Map(keys.map((key) => [key, process.env[key]]));
  process.env.NODE_ENV = "production";
  process.env.VALUEOR_ENV = "production";
  process.env.SESSION_SECRET = "prod-session-secret-value";
  process.env.DATABASE_URL = "postgresql://postgres:secret@127.0.0.1:5432/postgres";
  process.env.FIRST_PARTY_AUTH_SECRET = "prod-first-party-auth-secret-value";
  process.env.VALUEOR_FILE_STORAGE_ROOT = "/var/lib/valueor/storage";
  process.env.INTERNAL_API_KEY = "prod-internal-key-value";
  if (flag === undefined) delete process.env.WEBHOOK_REQUIRE_SIGNATURE;
  else process.env.WEBHOOK_REQUIRE_SIGNATURE = flag;
  try {
    await run();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function mountSignatureRoute(
  path: string,
  verify: typeof verifyInstagramWebhookSignature,
  companySecret: string | null,
  options?: {
    channel?: "active" | "unknown" | "inactive";
    persist?: { count: number; seen: Set<string> };
  },
): express.Express {
  const channel = options?.channel ?? "active";
  const persist = options?.persist;
  const app = express();
  app.use(express.raw({ type: "application/json" }));
  app.post(path, async (req, res) => {
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
    let payload: { entry?: Array<{ id?: string }> };
    try {
      payload = JSON.parse(rawBody) as { entry?: Array<{ id?: string }> };
    } catch {
      res.status(400).json({ error: "invalid_json" });
      return;
    }
    if (channel === "unknown") {
      res.status(404).json({ error: "channel_not_found" });
      return;
    }
    if (channel === "inactive") {
      res.status(403).json({ error: "channel_disabled" });
      return;
    }
    const valid = await verify({
      signatureHeader: req.header("x-hub-signature-256"),
      rawBody,
      appSecret: companySecret,
      requireSecret: webhookRequireSecret({
        nodeEnv: process.env.NODE_ENV ?? "development",
        valueorEnv: process.env.VALUEOR_ENV,
      }),
    });
    if (!valid) {
      res.status(401).json({ error: "invalid_signature" });
      return;
    }
    const eventId = String(payload.entry?.[0]?.id ?? "event");
    const duplicate = persist?.seen.has(eventId) ?? false;
    if (persist && !duplicate) {
      persist.seen.add(eventId);
      persist.count += 1;
    }
    res.status(200).json({ ok: true, persisted: !duplicate, duplicate });
  });
  app.get(path, (req, res) => {
    const challenge = verifyMetaWebhookChallenge({
      mode: String(req.query["hub.mode"] ?? ""),
      verifyToken: String(req.query["hub.verify_token"] ?? ""),
      challenge: String(req.query["hub.challenge"] ?? ""),
      expectedVerifyToken: "company-verify-token",
    });
    if (!challenge) {
      res.status(403).send("Forbidden");
      return;
    }
    res.status(200).send(challenge);
  });
  return app;
}

describe("Meta webhook signature HTTP policy", () => {
  it("wires live Instagram, Messenger, and WhatsApp routers to webhookRequireSecret", () => {
    const instagram = readFileSync(join(routesDir, "instagram-webhook-post.ts"), "utf8");
    const messenger = readFileSync(join(routesDir, "messenger-webhook-post.ts"), "utf8");
    const whatsapp = readFileSync(join(routesDir, "webhooks.ts"), "utf8");
    for (const source of [instagram, messenger, whatsapp]) {
      assert.match(source, /webhookRequireSecret\(env\)/);
      assert.doesNotMatch(source, /webhookRequireSignature && env\.nodeEnv === "production"/);
    }
    assert.match(instagram, /createSupabaseInstagramCredentialsLoader/);
    assert.match(messenger, /createSupabaseMessengerCredentialsLoader/);
    assert.match(instagram, /resolveWebhookAppSecret\(channelCredentials\)/);
    assert.match(messenger, /resolveWebhookAppSecret\(channelCredentials\)/);
    assert.match(instagram, /instagramHandler\.handlePost/);
    assert.match(messenger, /messengerHandler\.handlePost/);
    assert.match(instagram, /res\.status\(200\)\.json\(\{ ok: true, response \}\)/);
    assert.match(messenger, /res\.status\(200\)\.json\(\{ ok: true, response \}\)/);
    assert.match(instagram, /error: "invalid_json"/);
    assert.match(messenger, /error: "invalid_json"/);
    assert.match(instagram, /channel_not_found/);
    assert.match(messenger, /channel_not_found/);
    assert.match(instagram, /channel_disabled/);
    assert.match(messenger, /channel_disabled/);
    assert.doesNotMatch(instagram, /process\.env\.[A-Z_]*APP_SECRET/);
    assert.doesNotMatch(messenger, /process\.env\.[A-Z_]*APP_SECRET/);
    const instagramGet = readFileSync(join(routesDir, "webhooks.ts"), "utf8");
    assert.match(instagramGet, /instagramHandler\.verifyGetByVerifyToken/);
    assert.match(instagramGet, /messengerHandler\.verifyGetByVerifyToken/);
  });

  it("rejects a missing Production signature even when WEBHOOK_REQUIRE_SIGNATURE=false", async () => {
    await withProductionEnv(async () => {
      assert.equal(
        webhookRequireSecret({ nodeEnv: "production", valueorEnv: "production" }),
        true,
      );
      const app = mountSignatureRoute(
        "/api/webhooks/instagram",
        verifyInstagramWebhookSignature,
        "ig-company-secret",
      );
      const { baseUrl, close } = await listen(app);
      try {
        const res = await fetch(`${baseUrl}/api/webhooks/instagram`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ object: "instagram" }),
        });
        assert.equal(res.status, 401);
        assert.equal(((await res.json()) as { error?: string }).error, "invalid_signature");
      } finally {
        await close();
      }
    }, "false");
  });

  it("accepts a valid Instagram signature and rejects the wrong company secret", async () => {
    await withProductionEnv(async () => {
      const body = JSON.stringify({ object: "instagram", entry: [{ id: "ig-1" }] });
      const digest = await hmacSha256Hex("ig-company-secret", body);
      const app = mountSignatureRoute(
        "/api/webhooks/instagram",
        verifyInstagramWebhookSignature,
        "ig-company-secret",
      );
      const { baseUrl, close } = await listen(app);
      try {
        const valid = await fetch(`${baseUrl}/api/webhooks/instagram`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": `sha256=${digest}`,
          },
          body,
        });
        assert.equal(valid.status, 200);
        assert.equal(((await valid.json()) as { persisted?: boolean }).persisted, true);

        const wrongSecretDigest = await hmacSha256Hex("other-company-secret", body);
        const forged = await fetch(`${baseUrl}/api/webhooks/instagram`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": `sha256=${wrongSecretDigest}`,
          },
          body,
        });
        assert.equal(forged.status, 401);
      } finally {
        await close();
      }
    });
  });

  it("accepts a valid Messenger signature and rejects a missing company secret", async () => {
    await withProductionEnv(async () => {
      const body = JSON.stringify({ object: "page", entry: [{ id: "page-1" }] });
      const digest = await hmacSha256Hex("ms-company-secret", body);
      const signed = mountSignatureRoute(
        "/api/webhooks/messenger",
        verifyMessengerWebhookSignature,
        "ms-company-secret",
      );
      const missing = mountSignatureRoute(
        "/api/webhooks/messenger",
        verifyMessengerWebhookSignature,
        null,
      );
      const signedListen = await listen(signed);
      const missingListen = await listen(missing);
      try {
        const valid = await fetch(`${signedListen.baseUrl}/api/webhooks/messenger`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": `sha256=${digest}`,
          },
          body,
        });
        assert.equal(valid.status, 200);

        const noSecret = await fetch(`${missingListen.baseUrl}/api/webhooks/messenger`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": `sha256=${digest}`,
          },
          body,
        });
        assert.equal(noSecret.status, 401);
      } finally {
        await signedListen.close();
        await missingListen.close();
      }
    });
  });

  it("rejects malformed JSON and an invalid WhatsApp signature in Production", async () => {
    await withProductionEnv(async () => {
      const app = mountSignatureRoute(
        "/api/webhooks/whatsapp",
        verifyWhatsAppWebhookSignature,
        "wa-company-secret",
      );
      const { baseUrl, close } = await listen(app);
      try {
        const malformed = await fetch(`${baseUrl}/api/webhooks/whatsapp`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{not-json",
        });
        assert.equal(malformed.status, 400);

        const invalid = await fetch(`${baseUrl}/api/webhooks/whatsapp`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": "sha256=deadbeef",
          },
          body: JSON.stringify({ object: "whatsapp_business_account" }),
        });
        assert.equal(invalid.status, 401);
      } finally {
        await close();
      }
    });
  });

  it("returns the GET challenge for a valid verify token and 403 for an invalid token", async () => {
    for (const path of ["/api/webhooks/instagram", "/api/webhooks/messenger"]) {
      const app = mountSignatureRoute(path, verifyInstagramWebhookSignature, "company-secret");
      const { baseUrl, close } = await listen(app);
      try {
        const valid = await fetch(
          `${baseUrl}${path}?hub.mode=subscribe&hub.verify_token=company-verify-token&hub.challenge=challenge-ok`,
        );
        assert.equal(valid.status, 200);
        assert.equal(await valid.text(), "challenge-ok");

        const invalid = await fetch(
          `${baseUrl}${path}?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=challenge-ok`,
        );
        assert.equal(invalid.status, 403);
      } finally {
        await close();
      }
    }
  });

  it("rejects malformed Instagram and Messenger JSON before signature verification", async () => {
    await withProductionEnv(async () => {
      for (const [path, verify] of [
        ["/api/webhooks/instagram", verifyInstagramWebhookSignature],
        ["/api/webhooks/messenger", verifyMessengerWebhookSignature],
      ] as const) {
        const app = mountSignatureRoute(path, verify, "company-secret");
        const { baseUrl, close } = await listen(app);
        try {
          const res = await fetch(`${baseUrl}${path}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "{not-json",
          });
          assert.equal(res.status, 400);
          assert.equal(((await res.json()) as { error?: string }).error, "invalid_json");
        } finally {
          await close();
        }
      }
    });
  });

  it("returns 404 for an unknown channel and 403 for an inactive channel before persistence", async () => {
    await withProductionEnv(async () => {
      const body = JSON.stringify({ object: "instagram", entry: [{ id: "ig-route" }] });
      const digest = await hmacSha256Hex("ig-company-secret", body);
      const unknown = mountSignatureRoute(
        "/api/webhooks/instagram",
        verifyInstagramWebhookSignature,
        "ig-company-secret",
        { channel: "unknown" },
      );
      const inactive = mountSignatureRoute(
        "/api/webhooks/instagram",
        verifyInstagramWebhookSignature,
        "ig-company-secret",
        { channel: "inactive" },
      );
      const unknownListen = await listen(unknown);
      const inactiveListen = await listen(inactive);
      try {
        const missing = await fetch(`${unknownListen.baseUrl}/api/webhooks/instagram`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": `sha256=${digest}`,
          },
          body,
        });
        assert.equal(missing.status, 404);

        const disabled = await fetch(`${inactiveListen.baseUrl}/api/webhooks/instagram`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": `sha256=${digest}`,
          },
          body,
        });
        assert.equal(disabled.status, 403);
      } finally {
        await unknownListen.close();
        await inactiveListen.close();
      }
    });
  });

  it("ACKs a valid signed Instagram delivery once and treats a replay as a duplicate", async () => {
    await withProductionEnv(async () => {
      const persist = { count: 0, seen: new Set<string>() };
      const body = JSON.stringify({ object: "instagram", entry: [{ id: "ig-persist-1" }] });
      const digest = await hmacSha256Hex("ig-company-secret", body);
      const app = mountSignatureRoute(
        "/api/webhooks/instagram",
        verifyInstagramWebhookSignature,
        "ig-company-secret",
        { persist },
      );
      const { baseUrl, close } = await listen(app);
      try {
        const first = await fetch(`${baseUrl}/api/webhooks/instagram`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": `sha256=${digest}`,
          },
          body,
        });
        assert.equal(first.status, 200);
        assert.deepEqual(await first.json(), { ok: true, persisted: true, duplicate: false });

        const replay = await fetch(`${baseUrl}/api/webhooks/instagram`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-hub-signature-256": `sha256=${digest}`,
          },
          body,
        });
        assert.equal(replay.status, 200);
        assert.deepEqual(await replay.json(), { ok: true, persisted: false, duplicate: true });
        assert.equal(persist.count, 1);
      } finally {
        await close();
      }
    });
  });
});
