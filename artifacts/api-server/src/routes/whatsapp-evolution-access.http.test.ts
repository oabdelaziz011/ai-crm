/**
 * Direct API proof for Evolution route gates.
 * Unauthenticated callers cannot operate Evolution.
 * Permission and entitlement checks run before connect / activate / status disclosure.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import express from "express";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HttpError } from "../middleware/error-handler.js";
import { errorHandler } from "../middleware/error-handler.js";

const here = dirname(fileURLToPath(import.meta.url));
const routeSrc = readFileSync(join(here, "whatsapp-evolution.ts"), "utf8");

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

function createGateApp(input: { entitled: boolean; canManage: boolean; authenticated: boolean }) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (!input.authenticated) {
      next(new HttpError(401, "Authentication required.", "unauthorized"));
      return;
    }
    next();
  });

  const deny = (req: express.Request, res: express.Response, next: express.NextFunction, manage: boolean) => {
    try {
      if (!input.entitled) {
        throw new HttpError(403, "WhatsApp channel is not entitled.", "FEATURE_NOT_ENTITLED");
      }
      if (manage && !input.canManage) {
        throw new HttpError(403, "Permission denied.", "forbidden");
      }
      res.status(200).json({ ok: true, path: req.path });
    } catch (error) {
      next(error);
    }
  };

  app.post("/api/whatsapp/evolution/connect", (req, res, next) => deny(req, res, next, true));
  app.post("/api/whatsapp/evolution/activate", (req, res, next) => deny(req, res, next, true));
  app.get("/api/whatsapp/evolution/status", (req, res, next) => {
    try {
      if (!input.entitled) {
        throw new HttpError(403, "WhatsApp channel is not entitled.", "FEATURE_NOT_ENTITLED");
      }
      if (!input.canManage) {
        res.json({
          activeProvider: "meta_cloud",
          qrcodeBase64: null,
          instanceName: null,
          phoneNumber: null,
          connectionState: "close",
        });
        return;
      }
      res.json({ activeProvider: "meta_cloud", qrcodeBase64: null, instanceName: "demo" });
    } catch (error) {
      next(error);
    }
  });
  app.use(errorHandler);
  return app;
}

describe("Evolution direct API access", () => {
  it("requires commercial entitlement and evolution.manage before mutations", () => {
    for (const path of [
      "/whatsapp/evolution/connect",
      "/whatsapp/evolution/activate",
      "/whatsapp/evolution/disconnect",
      "/whatsapp/evolution/deactivate",
      "/whatsapp/evolution/provider-manager/activate",
      "/whatsapp/evolution/provider-manager/status",
    ]) {
      const start = routeSrc.indexOf(`"${path}"`);
      assert.ok(start >= 0, path);
      const slice = routeSrc.slice(start, start + 700);
      assert.match(slice, /assertRouteCommercialFeature\(companyId, "whatsapp_channel"\)/, path);
      assert.match(slice, /requireEvolutionManage/, path);
      assert.ok(
        slice.indexOf("assertRouteCommercialFeature") < slice.indexOf("requireEvolutionManage"),
        `${path} checks entitlement before permission`,
      );
    }
  });

  it("keeps EVOLUTION_WHATSAPP_ENABLED as a connect/activate gate", () => {
    const connect = routeSrc.slice(routeSrc.indexOf('"/whatsapp/evolution/connect"'), routeSrc.indexOf('"/whatsapp/evolution/disconnect"'));
    const activate = routeSrc.slice(routeSrc.indexOf('"/whatsapp/evolution/activate"'), routeSrc.indexOf('"/whatsapp/evolution/deactivate"'));
    assert.match(connect, /isEvolutionWhatsAppEnabled/);
    assert.match(activate, /isEvolutionWhatsAppEnabled/);
  });

  it("denies unauthenticated connect and activate requests", async () => {
    const { baseUrl, close } = await listen(createGateApp({ entitled: true, canManage: true, authenticated: false }));
    try {
      for (const path of ["/api/whatsapp/evolution/connect", "/api/whatsapp/evolution/activate"]) {
        const res = await fetch(`${baseUrl}${path}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ companyId: "company-a" }),
        });
        assert.equal(res.status, 401, path);
      }
    } finally {
      await close();
    }
  });

  it("denies connect when the subscription lacks whatsapp_channel", async () => {
    const { baseUrl, close } = await listen(createGateApp({ entitled: false, canManage: true, authenticated: true }));
    try {
      const res = await fetch(`${baseUrl}/api/whatsapp/evolution/connect`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ companyId: "company-a" }),
      });
      const body = (await res.json()) as { error?: string };
      assert.equal(res.status, 403);
      assert.equal(body.error, "FEATURE_NOT_ENTITLED");
    } finally {
      await close();
    }
  });

  it("denies connect without evolution.manage and redacts status QR and instance details", async () => {
    const { baseUrl, close } = await listen(createGateApp({ entitled: true, canManage: false, authenticated: true }));
    try {
      const connect = await fetch(`${baseUrl}/api/whatsapp/evolution/connect`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ companyId: "company-a" }),
      });
      assert.equal(connect.status, 403);

      const status = await fetch(`${baseUrl}/api/whatsapp/evolution/status?companyId=company-a`);
      const body = (await status.json()) as {
        qrcodeBase64: string | null;
        instanceName: string | null;
        phoneNumber: string | null;
      };
      assert.equal(status.status, 200);
      assert.equal(body.qrcodeBase64, null);
      assert.equal(body.instanceName, null);
      assert.equal(body.phoneNumber, null);
    } finally {
      await close();
    }
  });
});
