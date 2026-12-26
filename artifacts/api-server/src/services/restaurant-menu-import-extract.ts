import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAIProviderServices, AIProviderTimeoutError, type ChatContentPart } from "@workspace/ai-provider-layer";
import { createPlatformAIProviderServices } from "@workspace/platform-ai-provider";
import { HttpError } from "../middleware/error-handler.js";
import { logger } from "../lib/logger.js";
import {
  normalizeRestaurantMenuImportExtraction,
  type RestaurantMenuImportReviewPayload,
} from "./restaurant-menu-import-normalize.js";
import { buildRestaurantMenuPdfParts } from "./restaurant-menu-import-pdf.js";

const IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const SYSTEM_PROMPT = [
  "You extract restaurant menus from photos, from page-labeled PDF text, and from images of scanned PDF pages.",
  "Return one JSON object and no other text.",
  "Languages may be Arabic (ar), English (en), or German (de). Set source_language to the dominant language.",
  "Do not invent item names, descriptions, prices, variants, or modifiers.",
  "If a price is not printed, set base_price to null and confidence to \"missing\".",
  "If a name or price is unclear, set confidence to \"low\" or \"ambiguous\".",
  "Confidence must be one of: high, low, missing, ambiguous.",
  "Include variants and modifiers only when they are clearly printed.",
  "Set currency to a 3-letter code only when it is printed, otherwise null.",
  "PDF text pages are labeled \"Page N of <file>\". A scanned page is labeled \"Page N image of <file>\" and is followed by an image of that page.",
  "Read the labeled pages in order. Do not invent items for a page you were not shown.",
  "A note that a non-PDF file could not be read means you did not see that file. Do not guess its contents.",
  "Shape:",
  "{",
  "  \"source_language\": \"ar\" | \"en\" | \"de\",",
  "  \"currency\": string | null,",
  "  \"categories\": [{",
  "    \"name\": string,",
  "    \"description\": string | null,",
  "    \"sort_order\": number,",
  "    \"items\": [{",
  "      \"name\": string,",
  "      \"description\": string | null,",
  "      \"item_number\": string | null,",
  "      \"base_price\": number | null,",
  "      \"confidence\": \"high\" | \"low\" | \"missing\" | \"ambiguous\",",
  "      \"variants\": [{ \"group_name\": string, \"options\": [{ \"name\": string, \"price_delta\": number | null, \"confidence\": \"high\" | \"low\" | \"missing\" | \"ambiguous\" }] }],",
  "      \"modifiers\": [{ \"group_name\": string, \"options\": [{ \"name\": string, \"price\": number | null, \"confidence\": \"high\" | \"low\" | \"missing\" | \"ambiguous\" }] }]",
  "    }]",
  "  }]",
  "}",
].join("\n");

type ImportFileRow = {
  id: string;
  storage_bucket: string | null;
  storage_path: string | null;
  file_name: string | null;
  mime_type: string | null;
};

export type RestaurantMenuImportExtractResult = {
  jobId: string;
  status: "needs_review";
  reviewPayload: RestaurantMenuImportReviewPayload;
  providerKey: string;
  model: string;
  usage: { inputTokens: number; outputTokens: number; totalTokens: number };
  latencyMs: number;
  executionId: string;
};

function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

function asRows<T>(data: unknown): T[] {
  if (Array.isArray(data)) return data as T[];
  if (data && typeof data === "object") return [data as T];
  return [];
}

function isCompanyContextRpcError(message: string): boolean {
  return /company_required|restaurant_menu_forbidden|job_forbidden|current_company_id|permission denied/i.test(message);
}

function safeFailureText(error: unknown): string {
  const raw = error instanceof Error ? error.message : "provider_unavailable";
  return raw
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/\b(?:sk|rk)-[A-Za-z0-9_-]{8,}\b/g, "[secret]")
    .slice(0, 400);
}

function classifyProviderError(error: unknown): {
  code: "provider_timeout" | "provider_unavailable";
  status: number;
  httpCode: string;
} {
  const timedOut = error instanceof AIProviderTimeoutError
    || (error instanceof Error && /timed out|timeout|aborted/i.test(error.message));
  if (timedOut) {
    return { code: "provider_timeout", status: 504, httpCode: "PROVIDER_TIMEOUT" };
  }
  return { code: "provider_unavailable", status: 503, httpCode: "PROVIDER_UNAVAILABLE" };
}

export function parseRestaurantMenuImportModelJson(text: string): unknown {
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

async function readStorageBytes(client: SupabaseClient, bucket: string, storagePath: string): Promise<Buffer> {
  const downloaded = await client.storage.from(bucket).download(storagePath);
  if (downloaded.error || downloaded.data == null) {
    throw new HttpError(502, "file_unreadable", "FILE_UNREADABLE");
  }
  const data = downloaded.data as unknown;
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof Uint8Array) return Buffer.from(data);
  if (typeof (data as { arrayBuffer?: () => Promise<ArrayBuffer> }).arrayBuffer === "function") {
    const bytes = await (data as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer();
    return Buffer.from(bytes);
  }
  throw new HttpError(502, "file_unreadable", "FILE_UNREADABLE");
}

function jobFailureFromHttpError(error: HttpError): { code: string; message: string } {
  switch (error.code) {
    case "PDF_PAGE_RENDER_FAILED":
      return { code: "pdf_page_render_failed", message: error.message };
    case "TOO_MANY_RASTER_PAGES":
      return { code: "too_many_raster_pages", message: error.message };
    case "PDF_UNREADABLE":
      return { code: "pdf_unreadable", message: error.message };
    default: {
      const code = error.message || "provider_unavailable";
      return { code, message: code };
    }
  }
}

function httpErrorForPdfBuild(failure: Exclude<Awaited<ReturnType<typeof buildRestaurantMenuPdfParts>>, { ok: true }>): HttpError {
  switch (failure.code) {
    case "too_many_pages":
      return new HttpError(400, "too_many_pages", "TOO_MANY_PAGES");
    case "too_many_raster_pages":
      return new HttpError(400, failure.message, "TOO_MANY_RASTER_PAGES");
    case "pdf_unreadable":
      return new HttpError(422, failure.message, "PDF_UNREADABLE");
    case "pdf_page_render_failed":
      return new HttpError(422, failure.message, "PDF_PAGE_RENDER_FAILED");
    default: {
      const unreachable: never = failure;
      return unreachable;
    }
  }
}

async function updateJob(
  client: SupabaseClient,
  jobId: string,
  companyId: string,
  patch: Record<string, unknown>,
  statuses: string[],
): Promise<boolean> {
  const updated = await client
    .from("restaurant_menu_import_jobs")
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq("id", jobId)
    .eq("company_id", companyId)
    .in("status", statuses)
    .select("id")
    .maybeSingle();
  return !updated.error && Boolean(updated.data);
}

/**
 * Service-role RPCs are granted, but they still read current_company_id from the
 * caller profile. When that context is missing, apply the same column update
 * filtered by the effective company id.
 */
async function runJobRpc(
  client: SupabaseClient,
  jobId: string,
  companyId: string,
  name: string,
  args: Record<string, unknown>,
  patch: Record<string, unknown>,
  statuses: string[],
): Promise<void> {
  const rpc = await client.rpc(name, args);
  if (!rpc.error) return;
  if (/invalid_status/i.test(rpc.error.message) && !isCompanyContextRpcError(rpc.error.message)) {
    throw new HttpError(409, "invalid_status", "invalid_status");
  }
  logger.warn({ jobId, rpc: name }, "restaurant menu import rpc used company-scoped update");
  const updated = await updateJob(client, jobId, companyId, patch, statuses);
  if (!updated) throw new HttpError(409, "invalid_status", "invalid_status");
}

async function markProcessing(client: SupabaseClient, jobId: string, companyId: string): Promise<void> {
  await runJobRpc(
    client,
    jobId,
    companyId,
    "restaurant_menu_import_mark_processing",
    { p_job_id: jobId },
    { status: "processing", error_code: null, error_message: null },
    ["pending", "uploading", "failed"],
  );
}

async function storeExtraction(
  client: SupabaseClient,
  jobId: string,
  companyId: string,
  providerKey: string,
  model: string,
  raw: Record<string, unknown>,
  reviewPayload: RestaurantMenuImportReviewPayload,
): Promise<void> {
  await runJobRpc(
    client,
    jobId,
    companyId,
    "restaurant_menu_import_store_extraction",
    {
      p_job_id: jobId,
      p_provider_key: providerKey,
      p_model: model,
      p_raw_provider_output: raw,
      p_review_payload: reviewPayload,
    },
    {
      status: "needs_review",
      provider_key: providerKey.slice(0, 200),
      model: model.slice(0, 200),
      raw_provider_output: raw,
      review_payload: reviewPayload,
      error_code: null,
      error_message: null,
    },
    ["processing"],
  );
}

async function markFailed(
  client: SupabaseClient,
  jobId: string,
  companyId: string,
  code: string,
  message: string,
): Promise<void> {
  try {
    await runJobRpc(
      client,
      jobId,
      companyId,
      "restaurant_menu_import_mark_failed",
      { p_job_id: jobId, p_error_code: code, p_error_message: message },
      { status: "failed", error_code: code.slice(0, 120), error_message: message.slice(0, 400) },
      ["processing", "uploading", "pending"],
    );
  } catch (error) {
    logger.warn({ jobId, code }, "restaurant menu import could not mark failed");
    if (error instanceof HttpError && error.code === "invalid_status") return;
  }
}

async function buildUserContent(
  client: SupabaseClient,
  files: ImportFileRow[],
): Promise<ChatContentPart[]> {
  const parts: ChatContentPart[] = [{
    type: "text",
    text: "Extract the menu from the sources below. PDF pages are labeled in order and may be text or images. Do not invent names or prices. Leave unknown prices null.",
  }];
  for (const file of files) {
    const bucket = file.storage_bucket?.trim() || "entity-files";
    const storagePath = file.storage_path?.trim() ?? "";
    const fileName = file.file_name?.trim() || "menu-file";
    const mime = (file.mime_type ?? "").toLowerCase();
    if (!storagePath || bucket !== "entity-files") {
      throw new HttpError(502, "file_unreadable", "FILE_UNREADABLE");
    }
    if (IMAGE_MIME.has(mime)) {
      const bytes = await readStorageBytes(client, bucket, storagePath);
      if (bytes.length === 0) throw new HttpError(502, "file_unreadable", "FILE_UNREADABLE");
      const url = `data:${mime};base64,${bytes.toString("base64")}`;
      parts.push({ type: "image_url", image_url: { url, detail: "auto" } });
      continue;
    }
    if (mime === "application/pdf") {
      const bytes = await readStorageBytes(client, bucket, storagePath);
      const pdf = await buildRestaurantMenuPdfParts(bytes, fileName);
      if (!pdf.ok) throw httpErrorForPdfBuild(pdf);
      parts.push(...pdf.parts);
      continue;
    }
    parts.push({
      type: "text",
      text: `File ${fileName} could not be read as a menu image or PDF text. Do not invent items from it.`,
    });
  }
  return parts;
}

export async function extractRestaurantMenuImport(input: {
  client: SupabaseClient;
  companyId: string;
  jobId: string;
  userId: string | null;
  isSuperAdmin: boolean;
}): Promise<RestaurantMenuImportExtractResult> {
  const companyId = input.companyId.trim();
  const jobId = input.jobId.trim();
  if (!isUuid(companyId) || !isUuid(jobId)) {
    throw new HttpError(400, "validation_error", "validation_error");
  }

  const client = input.client;
  if (!input.isSuperAdmin) {
    const settings = await client
      .from("restaurant_settings")
      .select("enabled, status")
      .eq("company_id", companyId)
      .maybeSingle();
    if (settings.error) throw new HttpError(403, "module_disabled", "module_disabled");
    const row = settings.data as { enabled?: boolean; status?: string } | null;
    if (!row?.enabled || row.status !== "active") {
      throw new HttpError(403, "module_disabled", "module_disabled");
    }
  }

  const jobResult = await client
    .from("restaurant_menu_import_jobs")
    .select("id, company_id, status")
    .eq("id", jobId)
    .eq("company_id", companyId)
    .maybeSingle();
  if (jobResult.error || !jobResult.data) {
    throw new HttpError(404, "job_forbidden", "job_forbidden");
  }

  const filesResult = await client
    .from("restaurant_menu_import_files")
    .select("id, storage_bucket, storage_path, file_name, mime_type, created_at")
    .eq("job_id", jobId)
    .eq("company_id", companyId)
    .order("created_at", { ascending: true });
  if (filesResult.error) throw new HttpError(502, "file_unreadable", "FILE_UNREADABLE");
  const files = asRows<ImportFileRow>(filesResult.data);
  if (files.length === 0) throw new HttpError(400, "no_files", "NO_FILES");

  await markProcessing(client, jobId, companyId);

  try {
    const userContent = await buildUserContent(client, files);
    const platform = createPlatformAIProviderServices(client);
    const providers = createAIProviderServices(client);
    let runtime: { providerKey: string; model: string; apiKey: string; baseUrl: string };
    try {
      runtime = await platform.platform.resolveRuntimeConfig(companyId, "openai", "vision");
    } catch {
      logger.warn({ jobId }, "restaurant menu import runtime config unavailable");
      throw new HttpError(503, "provider_unavailable", "PROVIDER_UNAVAILABLE");
    }
    if (!runtime.apiKey.trim()) {
      throw new HttpError(503, "provider_unavailable", "PROVIDER_UNAVAILABLE");
    }

    const executionId = `restaurant-menu-import:${jobId}:${randomUUID()}`;
    const response = await providers.gateway.chatCompletion({
      providerKey: runtime.providerKey,
      model: runtime.model,
      temperature: 0.1,
      maxTokens: 6000,
      messages: [
        { role: "system", content: SYSTEM_PROMPT },
        { role: "user", content: userContent },
      ],
      context: {
        companyId,
        userId: input.userId,
        executionId,
      },
      metadata: {
        apiKey: runtime.apiKey,
        baseUrl: runtime.baseUrl,
        companyId,
        usesPlatformKey: true,
        response_format: "json",
        feature: "restaurant_menu_import",
      },
    });

    const parsed = parseRestaurantMenuImportModelJson(response.text ?? "");
    const reviewPayload = normalizeRestaurantMenuImportExtraction(parsed);
    const usage = {
      inputTokens: Number(response.usage?.inputTokens ?? 0),
      outputTokens: Number(response.usage?.outputTokens ?? 0),
      totalTokens: Number(response.usage?.totalTokens ?? 0),
    };
    const providerKey = response.providerKey || runtime.providerKey;
    const model = response.model || runtime.model;
    await storeExtraction(client, jobId, companyId, providerKey, model, {
      text: response.text ?? "",
      model,
      usage,
    }, reviewPayload);

    return {
      jobId,
      status: "needs_review",
      reviewPayload,
      providerKey,
      model,
      usage,
      latencyMs: Number(response.latencyMs ?? 0),
      executionId,
    };
  } catch (error) {
    if (error instanceof HttpError) {
      const failure = jobFailureFromHttpError(error);
      await markFailed(client, jobId, companyId, failure.code, failure.message);
      logger.warn({ jobId, code: failure.code }, "restaurant menu import extraction failed");
      throw error;
    }
    const failure = classifyProviderError(error);
    await markFailed(client, jobId, companyId, failure.code, safeFailureText(error).slice(0, 200) || failure.code);
    logger.warn({ jobId, code: failure.code }, "restaurant menu import provider failed");
    throw new HttpError(failure.status, failure.code, failure.httpCode);
  }
}
