import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAIProviderServices, AIProviderTimeoutError } from "@workspace/ai-provider-layer";
import { createPlatformAIProviderServices } from "@workspace/platform-ai-provider";
import { HttpError } from "../middleware/error-handler.js";
import { logger } from "../lib/logger.js";

const LANGUAGES = ["ar", "en", "de"] as const;
const MAX_NAME = 160;
const MAX_DESCRIPTION = 800;

export type RestaurantMenuTranslateLanguage = (typeof LANGUAGES)[number];

export type RestaurantMenuTranslatedCopy = {
  name: string;
  description: string;
};

export type RestaurantMenuTranslateResult = {
  sourceLanguage: RestaurantMenuTranslateLanguage;
  translations: Record<RestaurantMenuTranslateLanguage, RestaurantMenuTranslatedCopy>;
  providerKey: string;
  model: string;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
  executionId: string;
};

type RuntimeConfig = {
  providerKey: string;
  model: string;
  apiKey: string;
  baseUrl: string;
};

type TranslateDeps = {
  resolveRuntime?: (companyId: string) => Promise<RuntimeConfig>;
  complete?: (input: {
    runtime: RuntimeConfig;
    companyId: string;
    userId: string | null;
    executionId: string;
    messages: Array<{ role: "system" | "user"; content: string }>;
  }) => Promise<{ text?: string | null; providerKey?: string; model?: string; usage?: { inputTokens?: number; outputTokens?: number; totalTokens?: number } }>;
};

function cleanText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export function isRestaurantMenuTranslateLanguage(value: unknown): value is RestaurantMenuTranslateLanguage {
  return value === "ar" || value === "en" || value === "de";
}

function parseModelJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) throw new HttpError(502, "invalid_ai_response", "INVALID_AI_RESPONSE");
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const body = (fenced?.[1] ?? trimmed).trim();
  try {
    return JSON.parse(body) as unknown;
  } catch {
    const start = body.indexOf("{");
    const end = body.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(body.slice(start, end + 1)) as unknown;
      } catch {
        throw new HttpError(502, "invalid_ai_response", "INVALID_AI_RESPONSE");
      }
    }
    throw new HttpError(502, "invalid_ai_response", "INVALID_AI_RESPONSE");
  }
}

export function normalizeRestaurantMenuTranslation(
  payload: unknown,
  sourceLanguage: RestaurantMenuTranslateLanguage,
  name: string,
  description: string,
): Record<RestaurantMenuTranslateLanguage, RestaurantMenuTranslatedCopy> {
  const root = payload && typeof payload === "object" ? payload as Record<string, unknown> : {};
  const translations = {} as Record<RestaurantMenuTranslateLanguage, RestaurantMenuTranslatedCopy>;
  for (const language of LANGUAGES) {
    const row = root[language] && typeof root[language] === "object"
      ? root[language] as Record<string, unknown>
      : {};
    const translatedName = cleanText(row.name, MAX_NAME);
    const translatedDescription = cleanText(row.description, MAX_DESCRIPTION);
    translations[language] = {
      name: language === sourceLanguage ? name : translatedName || name,
      description: language === sourceLanguage ? description : (description ? translatedDescription : ""),
    };
  }
  if (!translations.ar.name || !translations.en.name || !translations.de.name) {
    throw new HttpError(502, "invalid_ai_response", "INVALID_AI_RESPONSE");
  }
  return translations;
}

export async function translateRestaurantMenuItem(
  input: {
    client: SupabaseClient;
    companyId: string;
    userId: string | null;
    sourceLanguage: unknown;
    name: unknown;
    description: unknown;
  },
  deps: TranslateDeps = {},
): Promise<RestaurantMenuTranslateResult> {
  const sourceLanguage = isRestaurantMenuTranslateLanguage(input.sourceLanguage) ? input.sourceLanguage : null;
  const name = cleanText(input.name, MAX_NAME);
  const description = cleanText(input.description, MAX_DESCRIPTION);
  if (!sourceLanguage) throw new HttpError(400, "invalid_language", "validation_error");
  if (!name) throw new HttpError(400, "invalid_name", "validation_error");

  const resolveRuntime = deps.resolveRuntime ?? (async (companyId) => {
    const platform = createPlatformAIProviderServices(input.client);
    return platform.platform.resolveRuntimeConfig(companyId, "openai", "chat");
  });

  let runtime: RuntimeConfig;
  try {
    runtime = await resolveRuntime(input.companyId);
  } catch {
    logger.warn({ companyId: input.companyId }, "restaurant menu translate runtime unavailable");
    throw new HttpError(503, "provider_unavailable", "PROVIDER_UNAVAILABLE");
  }
  if (!runtime.apiKey.trim()) throw new HttpError(503, "provider_unavailable", "PROVIDER_UNAVAILABLE");

  const executionId = `restaurant-menu-translate:${randomUUID()}`;
  const messages = [
    {
      role: "system" as const,
      content: [
        "You translate restaurant menu item names and descriptions.",
        "Return one JSON object and no other text.",
        "Keep the source language text exactly as given.",
        "Translate naturally for a restaurant menu. Do not add prices, ingredients, or marketing claims that are not in the source.",
        "If the description is empty, return an empty description in every language.",
        'Shape: {"ar":{"name":string,"description":string},"en":{"name":string,"description":string},"de":{"name":string,"description":string}}',
      ].join("\n"),
    },
    {
      role: "user" as const,
      content: JSON.stringify({ sourceLanguage, name, description }),
    },
  ];

  const complete = deps.complete ?? (async (request) => {
    const providers = createAIProviderServices(input.client);
    return providers.gateway.chatCompletion({
      providerKey: request.runtime.providerKey,
      model: request.runtime.model,
      temperature: 0.1,
      maxTokens: 700,
      messages: request.messages,
      context: {
        companyId: request.companyId,
        userId: request.userId,
        executionId: request.executionId,
      },
      metadata: {
        apiKey: request.runtime.apiKey,
        baseUrl: request.runtime.baseUrl,
        companyId: request.companyId,
        usesPlatformKey: true,
        response_format: "json",
        feature: "restaurant_menu_translate",
      },
    });
  });

  try {
    const response = await complete({
      runtime,
      companyId: input.companyId,
      userId: input.userId,
      executionId,
      messages,
    });
    return {
      sourceLanguage,
      translations: normalizeRestaurantMenuTranslation(parseModelJson(response.text ?? ""), sourceLanguage, name, description),
      providerKey: response.providerKey || runtime.providerKey,
      model: response.model || runtime.model,
      usage: {
        inputTokens: Number(response.usage?.inputTokens ?? 0),
        outputTokens: Number(response.usage?.outputTokens ?? 0),
        totalTokens: Number(response.usage?.totalTokens ?? 0),
      },
      executionId,
    };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    const timedOut = error instanceof AIProviderTimeoutError
      || (error instanceof Error && /timed out|timeout|aborted/i.test(error.message));
    if (timedOut) throw new HttpError(504, "provider_timeout", "PROVIDER_TIMEOUT");
    logger.warn({ err: error instanceof Error ? error.message : "provider_unavailable" }, "restaurant menu translate failed");
    throw new HttpError(503, "provider_unavailable", "PROVIDER_UNAVAILABLE");
  }
}
