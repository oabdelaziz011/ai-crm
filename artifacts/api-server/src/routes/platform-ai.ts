import { createServiceDataClient } from "../platform/service-data-client.js";
import { Router, type IRouter } from "express";
import { createPlatformAIProviderServices } from "@workspace/platform-ai-provider";
import { createAIProviderServices } from "@workspace/ai-provider-layer";
import { providerOpsRateLimiter } from "../middleware/rate-limit.js";
import { requireCompanyScope, requireSupabaseAuth } from "../middleware/supabase-auth.js";
import { HttpError } from "../middleware/error-handler.js";
import { assertRouteCommercialFeature } from "../lib/route-commercial-auth.js";
import { requireRequestAnyCompanyPermission } from "../lib/request-company-permission.js";
import { extractRestaurantMenuImport } from "../services/restaurant-menu-import-extract.js";
import { generateRestaurantMenuItemImage } from "../services/restaurant-menu-item-image.js";
import { translateRestaurantMenuItem } from "../services/restaurant-menu-translate.js";
import { createAiTokensCommercialPort } from "../platform/ai-tokens-commercial-adapter.js";
import { SUGGESTED_REPLIES_FEATURE_CODE } from "../services/suggested-replies-llm.js";
import { generateSuggestedRepliesWithLlm } from "../services/generate-suggested-replies.js";
import { randomUUID } from "node:crypto";

/**
 * Browser-safe Platform AI proxy.
 * Resolves/decrypts provider credentials with service_role and calls the provider
 * server-side. Never returns apiKey / secrets to the client.
 */
const router: IRouter = Router();

router.use(providerOpsRateLimiter);
router.use(requireSupabaseAuth);
router.use(requireCompanyScope("companyId"));

function getServiceClient() {
  return createServiceDataClient();
}

function readString(value: unknown, fallback = ""): string {
  return typeof value === "string" && value.trim() ? value.trim() : fallback;
}

async function assertAiTokenQuota(companyId: string, actorUserId: string | null) {
  const access = await createAiTokensCommercialPort(getServiceClient()).checkAccess({
    companyId,
    actorUserId,
  });
  if (!access.allowed && access.reason === "quota_exceeded") {
    throw new HttpError(429, "AI token quota exceeded", "AI_QUOTA_EXCEEDED");
  }
}

async function recordAiTokenUsage(companyId: string, executionId: string, quantity: number) {
  if (!Number.isFinite(quantity) || quantity <= 0) return;
  await createAiTokensCommercialPort(getServiceClient()).recordUsage({
    companyId,
    executionId,
    quantity,
  });
}

function resolveEffectiveCompanyId(req: {
  body?: { companyId?: unknown };
  supabaseIsSuperAdmin?: boolean;
  supabaseCompanyId?: string | null;
}): string {
  const companyId = String(req.body?.companyId ?? "");
  const effectiveCompanyId =
    req.supabaseIsSuperAdmin && companyId
      ? companyId
      : (req.supabaseCompanyId ?? companyId);
  if (!effectiveCompanyId) {
    throw new HttpError(400, "companyId required", "validation_error");
  }
  return effectiveCompanyId;
}

router.post("/suggested-replies", async (req, res, next) => {
  try {
    const effectiveCompanyId = resolveEffectiveCompanyId(req);
    const conversationId = readString(req.body?.conversationId);
    if (!conversationId) {
      throw new HttpError(400, "conversationId required", "validation_error");
    }

    await assertRouteCommercialFeature(effectiveCompanyId, SUGGESTED_REPLIES_FEATURE_CODE);

    const client = getServiceClient();
    const hintTargetLanguage = readString(req.body?.targetLanguage);
    const result = await generateSuggestedRepliesWithLlm({
      client,
      companyId: effectiveCompanyId,
      conversationId,
      userId: req.supabaseUser?.id ?? null,
      hintTone: readString(req.body?.tone) || null,
      hintIntent: readString(req.body?.intent) || null,
      hintTargetLanguage:
        hintTargetLanguage === "ar" || hintTargetLanguage === "en" ? hintTargetLanguage : null,
      refreshSeed: typeof req.body?.refreshSeed === "number" ? req.body.refreshSeed : null,
    });

    res.json({
      suggestions: result.suggestions.map((text) => ({ text })),
      targetLanguage: result.targetLanguage,
      source: result.source,
      model: result.model,
      providerKey: result.providerKey,
      usage: result.usage,
      latencyMs: result.latencyMs,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/chat-completion", async (req, res, next) => {
  try {
    const effectiveCompanyId = resolveEffectiveCompanyId(req);
    await assertRouteCommercialFeature(effectiveCompanyId, "ai_assistant");
    await assertAiTokenQuota(effectiveCompanyId, req.supabaseUser?.id ?? null);

    const providerKey = readString(req.body?.providerKey, "openai");
    const useCase = readString(req.body?.useCase, "chat") as "chat" | "tool_calling" | "embeddings";
    const model = readString(req.body?.model) || undefined;
    const messages = Array.isArray(req.body?.messages) ? req.body.messages : null;
    if (!messages || messages.length === 0) {
      throw new HttpError(400, "messages required", "validation_error");
    }

    const client = getServiceClient();
    const platform = createPlatformAIProviderServices(client);
    const providers = createAIProviderServices(client);

    const runtime = await platform.platform.resolveRuntimeConfig(
      effectiveCompanyId,
      providerKey,
      useCase === "embeddings" ? "chat" : useCase,
    );

    const response = await providers.gateway.chatCompletion({
      providerKey: runtime.providerKey,
      model: model ?? runtime.model,
      temperature: typeof req.body?.temperature === "number" ? req.body.temperature : undefined,
      maxTokens: typeof req.body?.maxTokens === "number" ? req.body.maxTokens : undefined,
      topP: typeof req.body?.topP === "number" ? req.body.topP : undefined,
      messages,
      tools: Array.isArray(req.body?.tools) ? req.body.tools : undefined,
      context: {
        companyId: effectiveCompanyId,
        userId: req.supabaseUser?.id ?? null,
        conversationId:
          typeof req.body?.conversationId === "string" ? req.body.conversationId : undefined,
        executionId: typeof req.body?.executionId === "string" ? req.body.executionId : undefined,
      },
      metadata: {
        apiKey: runtime.apiKey,
        baseUrl: runtime.baseUrl,
        companyId: effectiveCompanyId,
        usesPlatformKey: true,
        response_format: req.body?.responseFormat === "json" ? "json" : undefined,
      },
    });

    await recordAiTokenUsage(
      effectiveCompanyId,
      typeof req.body?.executionId === "string" && req.body.executionId.trim()
        ? req.body.executionId.trim()
        : `platform-chat:${randomUUID()}`,
      Number(response.usage?.totalTokens ?? 0),
    );

    res.json({
      text: response.text,
      model: response.model,
      providerKey: response.providerKey,
      finishReason: response.finishReason,
      usage: response.usage,
      latencyMs: response.latencyMs,
      estimatedCostUsd: response.estimatedCostUsd,
      toolCalls: response.toolCalls,
      assistantMessage: response.assistantMessage,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/embeddings", async (req, res, next) => {
  try {
    const effectiveCompanyId = resolveEffectiveCompanyId(req);
    await assertRouteCommercialFeature(effectiveCompanyId, "ai_assistant");
    await assertAiTokenQuota(effectiveCompanyId, req.supabaseUser?.id ?? null);

    const providerKey = readString(req.body?.providerKey, "openai");
    const model = readString(req.body?.model) || undefined;
    const inputBody = req.body?.input;
    const text =
      typeof inputBody === "string"
        ? inputBody
        : Array.isArray(inputBody)
          ? inputBody.map(String).join("\n")
          : "";
    if (!text.trim()) {
      throw new HttpError(400, "input required", "validation_error");
    }

    const client = getServiceClient();
    const platform = createPlatformAIProviderServices(client);
    const providers = createAIProviderServices(client);

    const runtime = await platform.platform.resolveRuntimeConfig(
      effectiveCompanyId,
      providerKey,
      "embeddings",
    );

    const response = await providers.gateway.createEmbeddings({
      providerKey: runtime.providerKey,
      model: model ?? runtime.model,
      input: text,
      context: {
        companyId: effectiveCompanyId,
        userId: req.supabaseUser?.id ?? null,
      },
      metadata: {
        apiKey: runtime.apiKey,
        baseUrl: runtime.baseUrl,
        companyId: effectiveCompanyId,
        usesPlatformKey: true,
      },
    });

    await recordAiTokenUsage(
      effectiveCompanyId,
      `platform-embeddings:${randomUUID()}`,
      Number(response.usage?.totalTokens ?? response.usage?.inputTokens ?? 0),
    );

    res.json({
      vectors: response.vectors,
      vector: response.vectors[0] ?? null,
      dimensions: response.dimensions,
      model: response.model,
      providerKey: response.providerKey,
      usage: response.usage,
      latencyMs: response.latencyMs,
      estimatedCostUsd: response.estimatedCostUsd,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/restaurant-menu-import/extract", async (req, res, next) => {
  try {
    const effectiveCompanyId = resolveEffectiveCompanyId(req);
    const jobId = readString(req.body?.jobId);
    if (!jobId) throw new HttpError(400, "jobId required", "validation_error");

    await assertRouteCommercialFeature(effectiveCompanyId, "restaurants");
    await assertAiTokenQuota(effectiveCompanyId, req.supabaseUser?.id ?? null);
    await requireRequestAnyCompanyPermission(req, effectiveCompanyId, [
      "restaurant.menu.import",
      "restaurant.menu.edit",
    ]);

    const result = await extractRestaurantMenuImport({
      client: getServiceClient(),
      companyId: effectiveCompanyId,
      jobId,
      userId: req.supabaseUser?.id ?? null,
      isSuperAdmin: Boolean(req.supabaseIsSuperAdmin),
    });

    await recordAiTokenUsage(effectiveCompanyId, result.executionId, result.usage.totalTokens);

    res.json({
      jobId: result.jobId,
      status: result.status,
      reviewPayload: result.reviewPayload,
      providerKey: result.providerKey,
      model: result.model,
      usage: result.usage,
      latencyMs: result.latencyMs,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/restaurant-menu-translate", async (req, res, next) => {
  try {
    const effectiveCompanyId = resolveEffectiveCompanyId(req);
    await assertRouteCommercialFeature(effectiveCompanyId, "restaurants");
    await assertAiTokenQuota(effectiveCompanyId, req.supabaseUser?.id ?? null);
    await requireRequestAnyCompanyPermission(req, effectiveCompanyId, [
      "restaurant.menu.import",
      "restaurant.menu.edit",
    ]);

    const result = await translateRestaurantMenuItem({
      client: getServiceClient(),
      companyId: effectiveCompanyId,
      userId: req.supabaseUser?.id ?? null,
      sourceLanguage: req.body?.sourceLanguage,
      name: req.body?.name,
      description: req.body?.description,
    });

    await recordAiTokenUsage(effectiveCompanyId, result.executionId, result.usage.totalTokens);

    res.json({
      sourceLanguage: result.sourceLanguage,
      translations: result.translations,
      providerKey: result.providerKey,
      model: result.model,
      usage: result.usage,
    });
  } catch (error) {
    next(error);
  }
});

router.post("/restaurant-menu-item-image", async (req, res, next) => {
  try {
    const effectiveCompanyId = resolveEffectiveCompanyId(req);
    await assertRouteCommercialFeature(effectiveCompanyId, "restaurants");
    await assertAiTokenQuota(effectiveCompanyId, req.supabaseUser?.id ?? null);
    await requireRequestAnyCompanyPermission(req, effectiveCompanyId, [
      "restaurant.menu.import",
      "restaurant.menu.edit",
    ]);

    const result = await generateRestaurantMenuItemImage({
      client: getServiceClient(),
      companyId: effectiveCompanyId,
      name: req.body?.name,
      category: req.body?.category,
    });

    res.json({
      mimeType: result.mimeType,
      imageBase64: result.imageBase64,
      model: result.model,
    });
  } catch (error) {
    next(error);
  }
});

export default router;
