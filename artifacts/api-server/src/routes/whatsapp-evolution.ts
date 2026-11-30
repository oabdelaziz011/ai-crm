import { Router, type IRouter } from "express";
import { createClient } from "@supabase/supabase-js";
import { providerOpsRateLimiter } from "../middleware/rate-limit.js";
import { requireCompanyScope, requireSupabaseAuth } from "../middleware/supabase-auth.js";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";
import { HttpError } from "../middleware/error-handler.js";
import { assertRouteCommercialFeature } from "../lib/route-commercial-auth.js";
import { isEvolutionWhatsAppEnabled } from "../services/evolution-whatsapp/evolution-whatsapp-flags.js";
import { ensureEvolutionWhatsAppChannel } from "../services/evolution-whatsapp/ensure-evolution-whatsapp-channel.js";
import {
  connectEvolutionWhatsApp,
  disconnectEvolutionWhatsApp,
  getEvolutionWhatsAppStatus,
  loadEvolutionSettings,
  setActiveWhatsAppProvider,
} from "../services/evolution-whatsapp/evolution-whatsapp-service.js";

const router: IRouter = Router();

router.use(providerOpsRateLimiter);
router.use(confineToPathPrefixes("/whatsapp/evolution"));
router.use(requireSupabaseAuth);
router.use(requireCompanyScope("companyId"));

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
    const client = getServiceClient();
    const status = await getEvolutionWhatsAppStatus({ client, companyId });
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
    if (!isEvolutionWhatsAppEnabled()) {
      throw new HttpError(403, "Evolution WhatsApp is disabled.", "EVOLUTION_DISABLED");
    }
    const client = getServiceClient();
    const activeProvider = await setActiveWhatsAppProvider(client, companyId, "evolution_api");
    const settings = await loadEvolutionSettings(client, companyId);
    const channel = await ensureEvolutionWhatsAppChannel(client, {
      companyId,
      phoneNumber: settings.phoneNumber,
      instanceName: settings.instanceName,
    });
    res.json({ activeProvider, companyChannelId: channel.companyChannelId });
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
    const client = getServiceClient();
    const activeProvider = await setActiveWhatsAppProvider(client, companyId, "meta_cloud");
    res.json({ activeProvider });
  } catch (error) {
    next(error);
  }
});

export default router;
