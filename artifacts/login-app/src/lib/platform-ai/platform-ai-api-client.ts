import type { RestaurantMenuImportReviewPayload } from "@/lib/restaurants/restaurant-menu-import";
import { supabase } from "@/lib/supabase";
import {
  isAuthenticatedApiConfigured,
  resolveAuthenticatedApiBase,
} from "@/lib/api-server/normalize-api-base";

/** Platform AI proxy can be slow on cold runtime; avoid indefinite UI hangs. */
export const PLATFORM_AI_REQUEST_TIMEOUT_MS = 120_000;

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === "AbortError";
}

async function buildAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function postPlatformAiApi<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const base = resolveAuthenticatedApiBase();
  if (!base) {
    throw new Error(
      "VITE_API_SERVER_URL is not configured. Platform AI credentials cannot be resolved in the browser.",
    );
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), PLATFORM_AI_REQUEST_TIMEOUT_MS);

  let response: Response;
  try {
    response = await fetch(`${base}/platform-ai${path}`, {
      method: "POST",
      headers: await buildAuthHeaders(),
      credentials: "include",
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    if (isAbortError(error)) {
      throw new Error(
        "Platform AI request timed out. The server may be restarting — please try again.",
      );
    }
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }

  let payload: T & { error?: string; message?: string; code?: string };
  try {
    payload = (await response.json()) as T & { error?: string; message?: string; code?: string };
  } catch {
    throw new Error(`Platform AI API returned non-JSON (${response.status})`);
  }

  if (!response.ok) {
    throw new Error(payload.message ?? payload.error ?? `Platform AI API failed (${response.status})`);
  }
  return payload;
}

export function assertPlatformAiApiConfigured(): void {
  if (!isAuthenticatedApiConfigured()) {
    throw new Error(
      "VITE_API_SERVER_URL is not configured. Platform-managed AI keys require the API server.",
    );
  }
}

export type PlatformAiChatCompletionRequest = {
  companyId: string;
  providerKey?: string;
  useCase?: "chat" | "tool_calling";
  model?: string;
  messages: Array<Record<string, unknown>>;
  temperature?: number;
  maxTokens?: number;
  topP?: number;
  tools?: unknown[];
  conversationId?: string;
  executionId?: string;
  responseFormat?: "json" | "text";
};

export type PlatformAiChatCompletionResponse = {
  text: string;
  model: string;
  providerKey: string;
  finishReason: string;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
  latencyMs: number;
  estimatedCostUsd?: number;
  toolCalls?: Array<{ id: string; name: string; arguments: Record<string, unknown> }>;
  assistantMessage?: Record<string, unknown>;
};

export type PlatformAiEmbeddingsRequest = {
  companyId: string;
  providerKey?: string;
  model?: string;
  input: string | string[];
};

export type PlatformAiEmbeddingsResponse = {
  vectors: number[][];
  vector: number[] | null;
  dimensions: number;
  model: string;
  providerKey: string;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
  latencyMs: number;
};

export function platformAiChatCompletion(
  body: PlatformAiChatCompletionRequest,
): Promise<PlatformAiChatCompletionResponse> {
  assertPlatformAiApiConfigured();
  return postPlatformAiApi<PlatformAiChatCompletionResponse>("/chat-completion", body);
}

export function platformAiEmbeddings(
  body: PlatformAiEmbeddingsRequest,
): Promise<PlatformAiEmbeddingsResponse> {
  assertPlatformAiApiConfigured();
  return postPlatformAiApi<PlatformAiEmbeddingsResponse>("/embeddings", body);
}

export type PlatformAiSuggestedRepliesRequest = {
  companyId: string;
  conversationId: string;
  targetLanguage?: "ar" | "en";
  tone?: string;
  intent?: string;
  refreshSeed?: number;
};

export type PlatformAiSuggestedRepliesResponse = {
  suggestions: Array<{ text: string }>;
  targetLanguage: "ar" | "en";
  source: "llm";
  model: string;
  providerKey: string;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
  latencyMs: number;
};

export type PlatformAiRestaurantMenuImportExtractRequest = {
  companyId: string;
  jobId: string;
};

export type PlatformAiRestaurantMenuImportExtractResponse = {
  jobId: string;
  status: "needs_review";
  reviewPayload: RestaurantMenuImportReviewPayload;
  providerKey: string;
  model: string;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
  latencyMs: number;
};

export function platformAiRestaurantMenuImportExtract(
  body: PlatformAiRestaurantMenuImportExtractRequest,
): Promise<PlatformAiRestaurantMenuImportExtractResponse> {
  assertPlatformAiApiConfigured();
  return postPlatformAiApi<PlatformAiRestaurantMenuImportExtractResponse>(
    "/restaurant-menu-import/extract",
    body,
  );
}

export type PlatformAiRestaurantMenuItemImageRequest = {
  companyId: string;
  name: string;
  category: string;
};

export type PlatformAiRestaurantMenuItemImageResponse = {
  mimeType: string;
  imageBase64: string;
  model: string;
};

export type PlatformAiRestaurantMenuTranslateRequest = {
  companyId: string;
  sourceLanguage: "ar" | "en" | "de";
  name: string;
  description: string;
};

export type PlatformAiRestaurantMenuTranslateResponse = {
  sourceLanguage: "ar" | "en" | "de";
  translations: Record<"ar" | "en" | "de", { name: string; description: string }>;
  providerKey: string;
  model: string;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
};

export function platformAiRestaurantMenuTranslate(
  body: PlatformAiRestaurantMenuTranslateRequest,
): Promise<PlatformAiRestaurantMenuTranslateResponse> {
  assertPlatformAiApiConfigured();
  return postPlatformAiApi<PlatformAiRestaurantMenuTranslateResponse>(
    "/restaurant-menu-translate",
    body,
  );
}

export function platformAiRestaurantMenuItemImage(
  body: PlatformAiRestaurantMenuItemImageRequest,
): Promise<PlatformAiRestaurantMenuItemImageResponse> {
  assertPlatformAiApiConfigured();
  return postPlatformAiApi<PlatformAiRestaurantMenuItemImageResponse>(
    "/restaurant-menu-item-image",
    body,
  );
}

export function platformAiSuggestedReplies(
  body: PlatformAiSuggestedRepliesRequest,
): Promise<PlatformAiSuggestedRepliesResponse> {
  assertPlatformAiApiConfigured();
  return postPlatformAiApi<PlatformAiSuggestedRepliesResponse>("/suggested-replies", body);
}

/** True when metadata indicates platform-managed credentials (no browser secret). */
export function metadataNeedsPlatformAiProxy(metadata: Record<string, unknown> | undefined): boolean {
  if (!metadata) return false;
  if (metadata.__platformApiProxy === true) return true;
  if (metadata.usesPlatformKey === true) {
    const apiKey =
      typeof metadata.apiKey === "string"
        ? metadata.apiKey
        : typeof metadata.api_key === "string"
          ? metadata.api_key
          : "";
    return !apiKey.trim();
  }
  return false;
}
