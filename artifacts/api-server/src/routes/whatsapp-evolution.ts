import { Router, type IRouter } from "express";
import { createClient } from "@supabase/supabase-js";
import { providerOpsRateLimiter } from "../middleware/rate-limit.js";
import { requireCompanyScope, requireSupabaseAuth } from "../middleware/supabase-auth.js";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";
import { HttpError } from "../middleware/error-handler.js";
import { assertRouteCommercialFeature } from "../lib/route-commercial-auth.js";
import { requireRequestCompanyPermission } from "../lib/request-company-permission.js";
import { isEvolutionWhatsAppEnabled } from "../services/evolution-whatsapp/evolution-whatsapp-flags.js";
import {
  connectEvolutionWhatsApp,
  disconnectEvolutionWhatsApp,
  getEvolutionWhatsAppStatus,
} from "../services/evolution-whatsapp/evolution-whatsapp-service.js";
import {
  activateWhatsAppProvider,
  getCompanyWhatsAppProviderSnapshot,
} from "../services/whatsapp-provider-manager/whatsapp-provider-manager.js";

const router: IRouter = Router();

export const EVOLUTION_MANAGE_PERMISSION = "evolution.manage";

router.use(confineToPathPrefixes("/whatsapp/evolution"));
router.use(providerOpsRateLimiter);
router.use(requireSupabaseAuth);
router.use(requireCompanyScope("companyId"));

async function requireEvolutionManage(req: Parameters<typeof requireRequestCompanyPermission>[0], companyId: string) {
  await requireRequestCompanyPermission(req, companyId, EVOLUTION_MANAGE_PERMISSION);
}

function getServiceClient() {
  const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new HttpError(503, "Supabase service credentials missing", "supabase_unavailable");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

router.get("/whatsapp/evolution/status", async (req, res, next) => {
  try {
    const companyId = String(req.query?.companyId ?? req.body?.companyId ?? "").trim();
    if (!companyId) {
      throw new HttpError(400, "companyId required", "bad_request");
    }
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    let canManageEvolution = true;
    try {
      await requireEvolutionManage(req, companyId);
    } catch (error) {
      if (error instanceof HttpError && error.statusCode === 403) {
        canManageEvolution = false;
      } else {
        throw error;
      }
    }
    const client = getServiceClient();
    const status = await getEvolutionWhatsAppStatus({ client, companyId });
    if (!canManageEvolution) {
      res.json({
        enabled: status.activeProvider === "evolution_api",
        featureEnabled: status.featureEnabled,
        baseUrl: null,
        instanceName: null,
        connectionState: "close",
        phoneNumber: null,
        lastError: null,
        activeProvider: status.activeProvider,
        qrcodeBase64: null,
        companyChannelId: null,
      });
      return;
    }
    res.json(status);
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/evolution/connect", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "").trim();
    if (!companyId) {
      throw new HttpError(400, "companyId required", "bad_request");
    }
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    await requireEvolutionManage(req, companyId);
    if (!isEvolutionWhatsAppEnabled()) {
      throw new HttpError(403, "Evolution WhatsApp is disabled.", "EVOLUTION_DISABLED");
    }
    const client = getServiceClient();
    const result = await connectEvolutionWhatsApp({ client, companyId });
    res.json(result);
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/evolution/disconnect", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "").trim();
    if (!companyId) {
      throw new HttpError(400, "companyId required", "bad_request");
    }
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    await requireEvolutionManage(req, companyId);
    const client = getServiceClient();
    await disconnectEvolutionWhatsApp({ client, companyId });
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/evolution/activate", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "").trim();
    if (!companyId) {
      throw new HttpError(400, "companyId required", "bad_request");
    }
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    await requireEvolutionManage(req, companyId);
    if (!isEvolutionWhatsAppEnabled()) {
      throw new HttpError(403, "Evolution WhatsApp is disabled.", "EVOLUTION_DISABLED");
    }
    const client = getServiceClient();
    const snapshot = await activateWhatsAppProvider({
      client,
      companyId,
      target: "evolution_api",
    });
    const evo = snapshot.methods.find((m) => m.method === "evolution_qr");
    res.json({
      activeProvider: snapshot.activeProvider,
      messagingAvailable: snapshot.messagingAvailable,
      companyChannelId: undefined,
      evolutionStatus: evo?.status ?? null,
      snapshot,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/evolution/deactivate", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "").trim();
    if (!companyId) {
      throw new HttpError(400, "companyId required", "bad_request");
    }
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    await requireEvolutionManage(req, companyId);
    const client = getServiceClient();
    // Activate Meta only when Meta is ready — otherwise leave Evolution or set none via explicit disconnect.
    const snapshot = await activateWhatsAppProvider({
      client,
      companyId,
      target: "meta_cloud",
    });
    res.json({
      activeProvider: snapshot.activeProvider,
      messagingAvailable: snapshot.messagingAvailable,
      snapshot,
    });
  } catch (error) {
    next(error);
  }
});

router.get("/whatsapp/evolution/provider-manager/status", async (req, res, next) => {
  try {
    const companyId = String(req.query?.companyId ?? req.body?.companyId ?? "").trim();
    if (!companyId) {
      throw new HttpError(400, "companyId required", "bad_request");
    }
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    await requireEvolutionManage(req, companyId);
    const client = getServiceClient();
    const snapshot = await getCompanyWhatsAppProviderSnapshot(client, companyId);
    res.json(snapshot);
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/evolution/provider-manager/activate", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "").trim();
    const target = String(req.body?.target ?? "").trim();
    if (!companyId) {
      throw new HttpError(400, "companyId required", "bad_request");
    }
    if (target !== "meta_cloud" && target !== "evolution_api") {
      throw new HttpError(400, "target must be meta_cloud or evolution_api", "bad_request");
    }
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    await requireEvolutionManage(req, companyId);
    const client = getServiceClient();
    const snapshot = await activateWhatsAppProvider({
      client,
      companyId,
      target,
    });
    res.json(snapshot);
  } catch (error) {
    next(error);
  }
});

export default router;
