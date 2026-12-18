import { createServiceDataClient } from "../platform/service-data-client.js";
import { Router, type IRouter } from "express";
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
import {
  getEvolutionBusinessProfile,
  updateEvolutionBusinessProfile,
} from "../services/evolution-whatsapp/evolution-business-profile.js";
import {
  saveWhatsAppProfileSnapshot,
  writeWhatsAppProfileAudit,
} from "../services/whatsapp-profile-snapshot.js";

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
  return createServiceDataClient();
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
    void import("../services/whatsapp-templates/whatsapp-onboarding-templates.js")
      .then(({ provisionCompanyTemplatesAfterConnect }) =>
        provisionCompanyTemplatesAfterConnect(client, companyId, "evolution"),
      )
      .catch(() => undefined);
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

router.post("/whatsapp/evolution/business-profile/get", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "").trim();
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    await requireEvolutionManage(req, companyId);
    const client = getServiceClient();
    const profile = await getEvolutionBusinessProfile({ client, companyId });
    await saveWhatsAppProfileSnapshot(client, {
      companyId,
      provider: "evolution_api",
      profile: profile as unknown as Record<string, unknown>,
      providerConfirmed: profile.providerConfirmed,
      lastError: profile.lastError,
    });
    res.json({ profile });
  } catch (error) {
    next(error);
  }
});

router.post("/whatsapp/evolution/business-profile/update", async (req, res, next) => {
  try {
    const companyId = String(req.body?.companyId ?? "").trim();
    if (!companyId) throw new HttpError(400, "companyId required", "bad_request");
    await assertRouteCommercialFeature(companyId, "whatsapp_channel");
    await requireEvolutionManage(req, companyId);
    const client = getServiceClient();
    const profile = await updateEvolutionBusinessProfile({
      client,
      companyId,
      displayName: req.body?.displayName,
      about: req.body?.about,
      pictureBase64: req.body?.pictureBase64,
    });
    await saveWhatsAppProfileSnapshot(client, {
      companyId,
      provider: "evolution_api",
      profile: profile as unknown as Record<string, unknown>,
      providerConfirmed: profile.providerConfirmed,
      lastError: profile.lastError,
    });
    await writeWhatsAppProfileAudit(client, {
      companyId,
      provider: "evolution_api",
      action: "update",
      ok: profile.providerConfirmed,
    });
    if (!profile.providerConfirmed) {
      throw new HttpError(502, "Evolution did not confirm the profile update.", "EVOLUTION_PROFILE_UNCONFIRMED");
    }
    res.json({ profile });
  } catch (error) {
    const err = error as Error & { statusCode?: number; code?: string };
    if (err.statusCode) {
      next(new HttpError(err.statusCode, err.message, err.code ?? "bad_request"));
      return;
    }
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
