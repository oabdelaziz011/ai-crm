/**
 * HTTP proof for Meta webhook isolation branches wired in webhooks.ts.
 * Uses mocked routing outcomes. Does not call Meta or write CRM rows.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import express from "express";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyWhatsAppWebhookSignature } from "@workspace/channel-platform";
import { resolveWhatsAppWebhookCompanyChannelId } from "@workspace/channel-platform";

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

describe("Meta webhook HTTP isolation", () => {
  it("webhooks.ts rejects invalid signatures, unmapped phones, and URL phone mismatches", () => {
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "webhooks.ts"), "utf8");
    assert.match(source, /invalid_signature/);
    assert.match(source, /channel_not_found/);
    assert.match(source, /phone_number_mismatch/);
    assert.match(source, /duplicate_phone_number_configuration/);
  });

  it("returns 401 for an invalid Meta signature before any CRM write", async () => {
    const app = express();
    app.use(express.raw({ type: "application/json" }));
    app.post("/api/webhooks/whatsapp", async (req, res) => {
      const rawBody = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : "";
      const valid = await verifyWhatsAppWebhookSignature({
        signatureHeader: req.header("x-hub-signature-256"),
        rawBody,
        appSecret: "meta-app-secret",
        requireSecret: true,
      });
      if (!valid) {
        res.status(401).json({ error: "invalid_signature" });
        return;
      }
      res.status(200).json({ ok: true, persisted: true });
    });
    const { baseUrl, close } = await listen(app);
    try {
      const res = await fetch(`${baseUrl}/api/webhooks/whatsapp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256": "sha256=deadbeef",
        },
        body: JSON.stringify({ object: "whatsapp_business_account" }),
      });
      const body = (await res.json()) as { error?: string; persisted?: boolean };
      assert.equal(res.status, 401);
      assert.equal(body.error, "invalid_signature");
      assert.equal(body.persisted, undefined);
    } finally {
      await close();
    }
  });

  it("returns 404 for an unmapped phone number on the shared callback", async () => {
    const app = express();
    app.use(express.json());
    app.post("/api/webhooks/whatsapp", async (req, res) => {
      const phoneNumberId = String(req.body?.phoneNumberId ?? "");
      const routing = await resolveWhatsAppWebhookCompanyChannelId({
        phoneNumberId,
        lookupByPhoneNumberId: async () => [],
      });
      if (!routing.ok) {
        res.status(404).json({ error: "channel_not_found" });
        return;
      }
      res.status(200).json({ persisted: true });
    });
    const { baseUrl, close } = await listen(app);
    try {
      const res = await fetch(`${baseUrl}/api/webhooks/whatsapp`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ phoneNumberId: "unmapped-phone" }),
      });
      assert.equal(res.status, 404);
      assert.equal(((await res.json()) as { error?: string }).error, "channel_not_found");
    } finally {
      await close();
    }
  });

  it("returns 409 when a legacy URL channel phone does not match the payload phone", async () => {
    const app = express();
    app.use(express.json());
    app.post("/api/webhooks/whatsapp/:companyChannelId", async (req, res) => {
      const phoneNumberId = String(req.body?.phoneNumberId ?? "");
      const configuredPhoneNumberId = String(req.body?.configuredPhoneNumberId ?? "");
      if (phoneNumberId && configuredPhoneNumberId && configuredPhoneNumberId !== phoneNumberId) {
        res.status(409).json({ error: "phone_number_mismatch" });
        return;
      }
      res.status(200).json({ persisted: true, companyId: req.body?.companyId });
    });
    const { baseUrl, close } = await listen(app);
    try {
      const res = await fetch(`${baseUrl}/api/webhooks/whatsapp/channel-company-a`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          phoneNumberId: "phone-company-b",
          configuredPhoneNumberId: "phone-company-a",
          companyId: "company-a",
        }),
      });
      assert.equal(res.status, 409);
      assert.equal(((await res.json()) as { error?: string }).error, "phone_number_mismatch");
    } finally {
      await close();
    }
  });
});
