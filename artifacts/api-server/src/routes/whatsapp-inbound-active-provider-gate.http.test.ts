/**
 * HTTP-level proof that Meta + Evolution inbound gates allow independent
 * connections. A disabled connection is ignored; the other provider is not required.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import express from "express";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateWhatsAppInboundConnectionGate } from "../services/whatsapp-provider-manager/whatsapp-inbound-active-provider-gate.js";

const COMPANY = "d0000010-0001-4001-8001-000000000002";
const OTHER = "d0000010-0001-4001-8001-000000000003";

function createInboundGateApp(
  connections: Record<string, { meta?: string | null; evolution?: string | null }>,
) {
  const app = express();
  app.use(express.json());

  app.post("/api/webhooks/whatsapp/:companyChannelId", async (req, res) => {
    const companyId = String(req.body?.companyId ?? "");
    const connectionId = connections[companyId]?.meta ?? null;
    const gate = evaluateWhatsAppInboundConnectionGate({
      channel: "meta",
      connectionId,
      connectionEnabled: Boolean(connectionId),
    });
    if (gate.action === "ignore") {
      res.status(gate.httpStatus).json(gate.body);
      return;
    }
    res.status(200).json({ ok: true, continued: true, connectionId: gate.connectionId });
  });

  app.post("/api/webhooks/evolution-whatsapp/:companyId", async (req, res) => {
    const companyId = String(req.params.companyId ?? "");
    const connectionId = connections[companyId]?.evolution ?? null;
    const gate = evaluateWhatsAppInboundConnectionGate({
      channel: "evolution",
      connectionId,
      connectionEnabled: Boolean(connectionId),
    });
    if (gate.action === "ignore") {
      res.status(gate.httpStatus).json(gate.body);
      return;
    }
    res.status(200).json({ ok: true, continued: true, connectionId: gate.connectionId });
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

describe("HTTP WhatsApp inbound connection gates", () => {
  it("webhooks.ts wires evaluateWhatsAppInboundConnectionGate for Meta and Evolution", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, "webhooks.ts"), "utf8");
    assert.match(source, /evaluateWhatsAppInboundConnectionGate/);
    assert.match(source, /whatsappProvider: "meta_cloud"/);
    assert.match(source, /whatsappConnectionId: metaConnectionId/);
    assert.match(source, /channel:\s*"meta"/);
    assert.match(source, /channel:\s*"evolution"/);
    assert.match(source, /createServiceDataClient\(\)/);
    assert.match(source, /whatsapp_connection_resolution_failed/);
    assert.doesNotMatch(source, /createClient\(/);
  });

  it("allows Meta and Evolution inbound for the same company at the same time", async () => {
    const app = createInboundGateApp({
      [COMPANY]: { meta: "conn-meta", evolution: "conn-evo" },
    });
    const { baseUrl, close } = await listen(app);
    try {
      const meta = await fetch(`${baseUrl}/api/webhooks/whatsapp/cc-demo`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ companyId: COMPANY }),
      });
      const evolution = await fetch(`${baseUrl}/api/webhooks/evolution-whatsapp/${COMPANY}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ event: "messages.upsert", data: {} }),
      });
      assert.equal(meta.status, 200);
      assert.equal(evolution.status, 200);
      assert.equal(((await meta.json()) as { connectionId: string }).connectionId, "conn-meta");
      assert.equal(((await evolution.json()) as { connectionId: string }).connectionId, "conn-evo");
    } finally {
      await close();
    }
  });

  it("ignores a disabled Evolution connection without blocking Meta", async () => {
    const app = createInboundGateApp({
      [COMPANY]: { meta: "conn-meta", evolution: null },
    });
    const { baseUrl, close } = await listen(app);
    try {
      const evolution = await fetch(`${baseUrl}/api/webhooks/evolution-whatsapp/${COMPANY}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ event: "messages.upsert" }),
      });
      assert.equal(evolution.status, 202);
      assert.equal(((await evolution.json()) as { ignored: string }).ignored, "evolution_connection_disabled");

      const meta = await fetch(`${baseUrl}/api/webhooks/whatsapp/cc-demo`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ companyId: COMPANY }),
      });
      assert.equal(meta.status, 200);
    } finally {
      await close();
    }
  });

  it("preserves tenant isolation — OTHER company connection does not unblock DEMO", async () => {
    const app = createInboundGateApp({
      [COMPANY]: { meta: null, evolution: null },
      [OTHER]: { meta: "other-meta", evolution: "other-evo" },
    });
    const { baseUrl, close } = await listen(app);
    try {
      const demoMeta = await fetch(`${baseUrl}/api/webhooks/whatsapp/cc-demo`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ companyId: COMPANY }),
      });
      assert.equal(demoMeta.status, 202);
      assert.equal(((await demoMeta.json()) as { ignored: string }).ignored, "meta_connection_disabled");

      const otherMeta = await fetch(`${baseUrl}/api/webhooks/whatsapp/cc-other`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ companyId: OTHER }),
      });
      assert.equal(otherMeta.status, 200);
    } finally {
      await close();
    }
  });
});
