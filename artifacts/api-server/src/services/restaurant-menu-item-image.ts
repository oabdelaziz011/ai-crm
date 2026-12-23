import type { SupabaseClient } from "@supabase/supabase-js";
import { createPlatformAIProviderServices } from "@workspace/platform-ai-provider";
import { HttpError } from "../middleware/error-handler.js";
import { logger } from "../lib/logger.js";

const MAX_NAME = 80;
const MAX_CATEGORY = 80;
const IMAGE_TIMEOUT_MS = 90_000;

export type RestaurantMenuItemImageResult = {
  mimeType: string;
  imageBase64: string;
  model: string;
};

type RuntimeConfig = {
  providerKey: string;
  model: string;
  apiKey: string;
  baseUrl: string;
};

type ImageDeps = {
  resolveRuntime?: (companyId: string, providerKey: string, useCase: "chat" | "vision") => Promise<RuntimeConfig>;
  fetchImpl?: typeof fetch;
};

export function normalizeMenuImageText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

export function buildRestaurantMenuFoodImagePrompt(name: string, category: string): string {
  const dish = normalizeMenuImageText(name, MAX_NAME);
  const group = normalizeMenuImageText(category, MAX_CATEGORY);
  const subject = group ? `${dish}, a ${group} dish` : dish;
  return [
    `Photorealistic restaurant food photograph of ${subject}.`,
    "The dish is plated and ready to eat, centered, natural window light, shallow depth of field, appetizing and true to the dish name.",
    "No text, no letters, no numbers, no watermark, no logo, no menu, no people, and no hands.",
  ].join(" ");
}

function readBase64Image(payload: unknown): { mimeType: string; imageBase64: string } | null {
  if (!payload || typeof payload !== "object") return null;
  const data = (payload as { data?: unknown }).data;
  if (Array.isArray(data)) {
    const first = data[0] as { b64_json?: unknown; url?: unknown } | undefined;
    if (typeof first?.b64_json === "string" && first.b64_json.trim()) {
      return { mimeType: "image/png", imageBase64: first.b64_json.trim() };
    }
  }
  const candidates = (payload as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates)) return null;
  for (const candidate of candidates) {
    const parts = (candidate as { content?: { parts?: unknown } })?.content?.parts;
    if (!Array.isArray(parts)) continue;
    for (const part of parts) {
      const inline = (part as { inlineData?: { mimeType?: unknown; data?: unknown }; inline_data?: { mime_type?: unknown; data?: unknown } });
      const mimeType = typeof inline.inlineData?.mimeType === "string"
        ? inline.inlineData.mimeType
        : typeof inline.inline_data?.mime_type === "string"
          ? inline.inline_data.mime_type
          : "";
      const imageBase64 = typeof inline.inlineData?.data === "string"
        ? inline.inlineData.data
        : typeof inline.inline_data?.data === "string"
          ? inline.inline_data.data
          : "";
      if (mimeType.startsWith("image/") && imageBase64.trim()) {
        return { mimeType, imageBase64: imageBase64.trim() };
      }
    }
  }
  return null;
}

async function postJson(
  fetchImpl: typeof fetch,
  url: string,
  headers: Record<string, string>,
  body: Record<string, unknown>,
): Promise<{ ok: boolean; status: number; payload: unknown }> {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS),
  });
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  return { ok: response.ok, status: response.status, payload };
}

async function readGeneratedImage(
  payload: unknown,
  fetchImpl: typeof fetch,
): Promise<{ mimeType: string; imageBase64: string } | null> {
  const inline = readBase64Image(payload);
  if (inline) return inline;
  const data = payload && typeof payload === "object" ? (payload as { data?: unknown }).data : null;
  const first = Array.isArray(data) ? data[0] as { url?: unknown } : null;
  const url = typeof first?.url === "string" ? first.url : "";
  if (!url.startsWith("https://")) return null;
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
  if (!response.ok) return null;
  const mimeType = response.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
  if (!mimeType.startsWith("image/")) return null;
  const imageBase64 = Buffer.from(await response.arrayBuffer()).toString("base64");
  return imageBase64 ? { mimeType, imageBase64 } : null;
}

let cachedImageModels: { at: number; models: string[] } | null = null;

async function listOpenAiImageModels(runtime: RuntimeConfig, fetchImpl: typeof fetch): Promise<string[]> {
  if (cachedImageModels && Date.now() - cachedImageModels.at < 10 * 60_000) return cachedImageModels.models;
  const baseUrl = runtime.baseUrl.replace(/\/+$/, "") || "https://api.openai.com/v1";
  try {
    const response = await fetchImpl(`${baseUrl}/models`, {
      headers: { Authorization: `Bearer ${runtime.apiKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    const payload = await response.json().catch(() => null) as { data?: Array<{ id?: unknown }> } | null;
    const models = Array.isArray(payload?.data)
      ? payload.data.map((row) => String(row.id ?? "")).filter((id) => /^gpt-image-/i.test(id) && !/\d{4}-\d{2}-\d{2}$/.test(id))
      : [];
    const unique = [...new Set(models)].sort().reverse();
    cachedImageModels = { at: Date.now(), models: unique };
    return unique;
  } catch {
    return [];
  }
}

async function generateWithOpenAi(
  runtime: RuntimeConfig,
  prompt: string,
  fetchImpl: typeof fetch,
): Promise<RestaurantMenuItemImageResult | null> {
  const baseUrl = runtime.baseUrl.replace(/\/+$/, "") || "https://api.openai.com/v1";
  const discovered = await listOpenAiImageModels(runtime, fetchImpl);
  const models = ["gpt-image-2", ...discovered, "gpt-image-1", "dall-e-3"].filter((model, index, all) => all.indexOf(model) === index);
  for (const model of models) {
    const result = await postJson(fetchImpl, `${baseUrl}/images/generations`, {
      Authorization: `Bearer ${runtime.apiKey}`,
    }, { model, prompt, size: "1024x1024" });
    const image = result.ok ? await readGeneratedImage(result.payload, fetchImpl) : null;
    if (image) return { ...image, model };
    logger.warn({ model, status: result.status }, "restaurant menu food image model failed");
  }
  return null;
}

async function generateWithGemini(
  runtime: RuntimeConfig,
  prompt: string,
  fetchImpl: typeof fetch,
): Promise<RestaurantMenuItemImageResult | null> {
  const baseUrl = runtime.baseUrl.replace(/\/+$/, "") || "https://generativelanguage.googleapis.com/v1beta";
  const model = "gemini-2.5-flash-image";
  const result = await postJson(
    fetchImpl,
    `${baseUrl}/models/${model}:generateContent`,
    { "x-goog-api-key": runtime.apiKey },
    {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
    },
  );
  const image = result.ok ? readBase64Image(result.payload) : null;
  if (image) return { ...image, model };
  logger.warn({ model, status: result.status }, "restaurant menu food image model failed");
  return null;
}

export async function generateRestaurantMenuItemImage(
  input: {
    client: SupabaseClient;
    companyId: string;
    name: unknown;
    category: unknown;
  },
  deps: ImageDeps = {},
): Promise<RestaurantMenuItemImageResult> {
  const name = normalizeMenuImageText(input.name, MAX_NAME);
  const category = normalizeMenuImageText(input.category, MAX_CATEGORY);
  if (!name) throw new HttpError(400, "invalid_name", "validation_error");

  const prompt = buildRestaurantMenuFoodImagePrompt(name, category);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const resolveRuntime = deps.resolveRuntime ?? (async (companyId, providerKey, useCase) => {
    const platform = createPlatformAIProviderServices(input.client);
    return platform.platform.resolveRuntimeConfig(companyId, providerKey, useCase);
  });

  try {
    const openai = await resolveRuntime(input.companyId, "openai", "vision");
    if (openai.apiKey.trim()) {
      const image = await generateWithOpenAi(openai, prompt, fetchImpl);
      if (image) return image;
    }
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : "runtime_unavailable" }, "restaurant menu openai image runtime unavailable");
  }

  try {
    const gemini = await resolveRuntime(input.companyId, "gemini", "chat");
    if (gemini.apiKey.trim()) {
      const image = await generateWithGemini(gemini, prompt, fetchImpl);
      if (image) return image;
    }
  } catch (error) {
    logger.warn({ err: error instanceof Error ? error.message : "runtime_unavailable" }, "restaurant menu gemini image runtime unavailable");
  }

  throw new HttpError(503, "provider_unavailable", "PROVIDER_UNAVAILABLE");
}
