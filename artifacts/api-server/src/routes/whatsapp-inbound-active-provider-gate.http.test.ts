/**
 * HTTP-level proof that Meta + Evolution inbound gates return
 * meta_not_active / evolution_not_active when active_provider = none.
 *
 * Uses the same evaluateWhatsAppInboundActiveProviderGate helper wired into webhooks.ts.
 * No DB writes / no provider-state changes — getActive is injected.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import express from "express";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  evaluateWhatsAppInboundActiveProviderGate,
  type WhatsAppInboundActiveProvider,
} from "../services/whatsapp-provider-manager/whatsapp-inbound-active-provider-gate.js";

const COMPANY = "d0000010-0001-4001-8001-000000000002";
const OTHER = "d0000010-0001-4001-8001-000000000003";

function createInboundGateApp(getActive: (companyId: string) => Promise<WhatsAppInboundActiveProvider>) {
  const app = express();
  app.use(express.json());

  // Mirrors Meta inbound gate after company channel is resolved.
  app.post("/api/webhooks/whatsapp/:companyChannelId", async (req, res) => {
    const companyId = String(req.body?.companyId ?? "");
    try {
      const active = await getActive(companyId);
      const gate = evaluateWhatsAppInboundActiveProviderGate({
        channel: "meta",
        activeProvider: active,
      });
      if (gate.action === "ignore") {
        res.status(gate.httpStatus).json(gate.body);
        return;
      }
      res.status(200).json({ ok: true, continued: true });
    } catch (error) {
      res.status(503).json({
        error: "whatsapp_active_provider_resolution_failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  // Mirrors Evolution message inbound gate (connection updates are a separate path).
  app.post("/api/webhooks/evolution-whatsapp/:companyId", async (req, res) => {
    const companyId = String(req.params.companyId ?? "");
    try {
      const active = await getActive(companyId);
      const gate = evaluateWhatsAppInboundActiveProviderGate({
        channel: "evolution",
        activeProvider: active,
      });
      if (gate.action === "ignore") {
        res.status(gate.httpStatus).json(gate.body);
        return;
      }
      res.status(200).json({ ok: true, continued: true });
    } catch (error) {
      res.status(503).json({
        error: "whatsapp_active_provider_resolution_failed",
        message: error instanceof Error ? error.message : String(error),
      });
    }
  });

  return app;
}

async function listen(app: express.Express): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("expected TCP listen address");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe("HTTP WhatsApp inbound active-provider gates", () => {
  it("webhooks.ts wires evaluateWhatsAppInboundActiveProviderGate for Meta and Evolution", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, "webhooks.ts"), "utf8");
    assert.match(source, /evaluateWhatsAppInboundActiveProviderGate/);
    assert.match(source, /channel:\s*"meta"/);
    assert.match(source, /channel:\s*"evolution"/);
    assert.match(source, /supabase_unavailable_for_active_provider_gate/);
  });

  it("Meta inbound returns meta_not_active when active_provider = none", async () => {
    const app = createInboundGateApp(async () => "none");
    const { baseUrl, close } = await listen(app);
    try {
      const res = await fetch(`${baseUrl}/api/webhooks/whatsapp/cc-demo`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ companyId: COMPANY }),
      });
      assert.equal(res.status, 202);
      const body = (await res.json()) as {
        ok: boolean;
        ignored: string;
        activeProvider: string;
      };
      assert.equal(body.ok, true);
      assert.equal(body.ignored, "meta_not_active");
      assert.equal(body.activeProvider, "none");
    } finally {
      await close();
    }
  });

  it("Evolution inbound returns evolution_not_active when active_provider = none", async () => {
    const app = createInboundGateApp(async () => "none");
    const { baseUrl, close } = await listen(app);
    try {
      const res = await fetch(`${baseUrl}/api/webhooks/evolution-whatsapp/${COMPANY}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ event: "messages.upsert", data: {} }),
      });
      assert.equal(res.status, 202);
      const body = (await res.json()) as {
        ok: boolean;
        ignored: string;
        activeProvider: string;
      };
      assert.equal(body.ok, true);
      assert.equal(body.ignored, "evolution_not_active");
      assert.equal(body.activeProvider, "none");
    } finally {
      await close();
    }
  });

  it("preserves tenant isolation — OTHER company active does not unblock DEMO", async () => {
    const activeByCompany: Record<string, WhatsAppInboundActiveProvider> = {
      [COMPANY]: "none",
      [OTHER]: "meta_cloud",
    };
    const app = createInboundGateApp(async (companyId) => activeByCompany[companyId] ?? "none");
    const { baseUrl, close } = await listen(app);
    try {
      const demoMeta = await fetch(`${baseUrl}/api/webhooks/whatsapp/cc-demo`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ companyId: COMPANY }),
      });
      assert.equal(demoMeta.status, 202);
      assert.equal(((await demoMeta.json()) as { ignored: string }).ignored, "meta_not_active");

      const otherMeta = await fetch(`${baseUrl}/api/webhooks/whatsapp/cc-other`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ companyId: OTHER }),
      });
      assert.equal(otherMeta.status, 200);
      assert.equal(((await otherMeta.json()) as { continued: boolean }).continued, true);
    } finally {
      await close();
    }
  });
});
