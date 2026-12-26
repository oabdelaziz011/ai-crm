import type { SupabaseClient } from "@supabase/supabase-js";
import {
  WHATSAPP_MESSAGE_PURPOSES,
  WHATSAPP_PURPOSE_TEMPLATE_SPECS,
  type WhatsAppMessagePurpose,
} from "@/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates";
import {
  isMetaApprovedTemplateStatus,
  mapMetaWhatsAppTemplateStatus,
  normalizeWhatsAppTemplateLanguage,
  whatsappTemplateLanguagesMatch,
  type CompanyWhatsAppTemplateMetaStatus,
} from "@/lib/notifications/providers/whatsapp/services/whatsapp-template-meta-status";
import {
  listMetaWhatsAppMessageTemplates,
  type MetaListedWhatsAppTemplate,
} from "@/lib/notifications/providers/whatsapp/services/whatsapp-template-meta-client";
import {
  WhatsAppTemplateSetupError,
  WHATSAPP_TEMPLATE_SETUP_PENDING,
  isMissingCompanyWhatsAppTemplatesRelation,
} from "@/lib/notifications/providers/whatsapp/services/whatsapp-template-setup-error";
import { describeWhatsAppTemplateLifecycle, isWhatsAppTemplateStatusEventOnly } from "@/lib/notifications/providers/whatsapp/services/whatsapp-template-lifecycle";
import { recordCompanyWhatsAppTemplateStatusChange } from "@/lib/notifications/providers/whatsapp/services/whatsapp-template-status-history";

export type CompanyWhatsAppTemplateRecord = {
  id: string;
  companyId: string;
  purposeKey: WhatsAppMessagePurpose | string;
  languageCode: string;
  metaTemplateName: string;
  metaTemplateId: string | null;
  metaStatus: CompanyWhatsAppTemplateMetaStatus;
  category: string | null;
  recipient: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  lastErrorCode: string | null;
  createdAt: string;
  updatedAt: string;
};

type TemplateRow = {
  id: string;
  company_id: string;
  purpose_key: string;
  language_code: string;
  meta_template_name: string;
  meta_template_id: string | null;
  meta_status: string;
  category: string | null;
  recipient: string | null;
  last_synced_at: string | null;
  last_error: string | null;
  last_error_code: string | null;
  created_at: string;
  updated_at: string;
};

/** Transactional purposes only — connection_test / hello_world are separate. */
export const WHATSAPP_TRANSACTIONAL_PURPOSES: WhatsAppMessagePurpose[] =
  WHATSAPP_MESSAGE_PURPOSES.filter((p) => p !== "connection_test");

function mapRow(row: TemplateRow): CompanyWhatsAppTemplateRecord {
  return {
    id: row.id,
    companyId: row.company_id,
    purposeKey: row.purpose_key,
    languageCode: row.language_code,
    metaTemplateName: row.meta_template_name,
    metaTemplateId: row.meta_template_id,
    metaStatus: mapMetaWhatsAppTemplateStatus(row.meta_status),
    category: row.category,
    recipient: row.recipient,
    lastSyncedAt: row.last_synced_at,
    lastError: row.last_error,
    lastErrorCode: row.last_error_code,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function throwIfMissingTable(error: { message?: string; code?: string } | null): void {
  if (error && isMissingCompanyWhatsAppTemplatesRelation(error)) {
    throw new WhatsAppTemplateSetupError(
      "WhatsApp template storage is not ready. Apply migration 483 (company_whatsapp_templates) before listing or syncing templates.",
      WHATSAPP_TEMPLATE_SETUP_PENDING,
      503,
    );
  }
}

export function matchMetaTemplateForPurpose(
  purpose: WhatsAppMessagePurpose,
  listed: MetaListedWhatsAppTemplate[],
  languageCode?: string,
): MetaListedWhatsAppTemplate | null {
  const spec = WHATSAPP_PURPOSE_TEMPLATE_SPECS[purpose];
  const wantedName = spec.recommendedMetaName.trim().toLowerCase();
  const wantedLang = normalizeWhatsAppTemplateLanguage(languageCode ?? spec.language);
  const sameName = listed.filter((t) => t.name.trim().toLowerCase() === wantedName);
  if (sameName.length === 0) return null;
  // Exact language match only — never inherit APPROVED status from another language.
  return sameName.find((t) => whatsappTemplateLanguagesMatch(t.language, wantedLang)) ?? null;
}

export async function listCompanyWhatsAppTemplates(
  client: SupabaseClient,
  companyId: string,
): Promise<CompanyWhatsAppTemplateRecord[]> {
  const scoped = companyId.trim();
  if (!scoped) return [];
  const { data, error } = await client
    .from("company_whatsapp_templates")
    .select("*")
    .eq("company_id", scoped)
    .order("purpose_key", { ascending: true });
  if (error) {
    throwIfMissingTable(error);
    throw new Error(error.message);
  }
  return ((data ?? []) as TemplateRow[]).map(mapRow);
}

/** Load company template row for a purpose (any Meta status). Soft-fails missing table → null. */
export async function resolveCompanyWhatsAppTemplateForPurpose(
  client: SupabaseClient,
  input: { companyId: string; purpose: WhatsAppMessagePurpose; languageCode?: string },
): Promise<CompanyWhatsAppTemplateRecord | null> {
  const companyId = input.companyId.trim();
  if (!companyId) return null;
  const { data, error } = await client
    .from("company_whatsapp_templates")
    .select("*")
    .eq("company_id", companyId)
    .eq("purpose_key", input.purpose);
  if (error) {
    if (isMissingCompanyWhatsAppTemplatesRelation(error)) {
      // Soft-fail: treat as not configured (never APPROVED). Callers surface clear errors.
      return null;
    }
    throw new Error(error.message);
  }
  const rows = ((data ?? []) as TemplateRow[]).map(mapRow);
  if (rows.length === 0) return null;
  if (input.languageCode) {
    return rows.find((r) =>
      whatsappTemplateLanguagesMatch(r.languageCode, input.languageCode!),
    ) ?? null;
  }
  const approved = rows.find((r) => isMetaApprovedTemplateStatus(r.metaStatus));
  return approved ?? rows[0] ?? null;
}

export async function resolveApprovedCompanyWhatsAppTemplate(
  client: SupabaseClient,
  input: { companyId: string; purpose: WhatsAppMessagePurpose; languageCode?: string },
): Promise<CompanyWhatsAppTemplateRecord | null> {
  const row = await resolveCompanyWhatsAppTemplateForPurpose(client, input);
  if (!row) return null;
  if (!isMetaApprovedTemplateStatus(row.metaStatus)) return null;
  return row;
}

/**
 * Company-scoped lookup by Meta template name for legacy notification_queue sends.
 * Never returns another company's row. Soft-fails missing table → null (caller fails closed).
 */
export async function resolveCompanyWhatsAppTemplateByMetaName(
  client: SupabaseClient,
  input: { companyId: string; metaTemplateName: string; languageCode?: string },
): Promise<CompanyWhatsAppTemplateRecord | null> {
  const companyId = input.companyId.trim();
  const metaName = input.metaTemplateName.trim();
  if (!companyId || !metaName) return null;

  const { data, error } = await client
    .from("company_whatsapp_templates")
    .select("*")
    .eq("company_id", companyId);

  if (error) {
    if (isMissingCompanyWhatsAppTemplatesRelation(error)) {
      return null;
    }
    throw new Error(error.message);
  }

  const rows = ((data ?? []) as TemplateRow[])
    .map(mapRow)
    .filter((r) => r.metaTemplateName.trim().toLowerCase() === metaName.toLowerCase());

  if (rows.length === 0) return null;

  // When a language is requested, require an exact language match — never inherit
  // APPROVED status from another language variant of the same Meta name.
  if (input.languageCode) {
    return (
      rows.find((r) => whatsappTemplateLanguagesMatch(r.languageCode, input.languageCode!)) ??
      null
    );
  }

  const approved = rows.find((r) => isMetaApprovedTemplateStatus(r.metaStatus));
  return approved ?? rows[0] ?? null;
}

export type UpsertCompanyWhatsAppTemplateInput = {
  companyId: string;
  purposeKey: string;
  languageCode: string;
  metaTemplateName: string;
  metaTemplateId?: string | null;
  metaStatus: CompanyWhatsAppTemplateMetaStatus | string;
  category?: string | null;
  recipient?: string | null;
  lastSyncedAt?: string | null;
  lastError?: string | null;
  lastErrorCode?: string | null;
};

export async function upsertCompanyWhatsAppTemplate(
  client: SupabaseClient,
  input: UpsertCompanyWhatsAppTemplateInput,
): Promise<void> {
  const companyId = input.companyId.trim();
  if (!companyId) throw new Error("companyId required");
  const syncedAt = input.lastSyncedAt ?? new Date().toISOString();
  const nextStatus = mapMetaWhatsAppTemplateStatus(input.metaStatus);
  const existing = (await listCompanyWhatsAppTemplates(client, companyId)).find(
    (row) =>
      String(row.purposeKey) === String(input.purposeKey) &&
      normalizeWhatsAppTemplateLanguage(row.languageCode) === normalizeWhatsAppTemplateLanguage(input.languageCode),
  );
  const payload = {
    company_id: companyId,
    purpose_key: input.purposeKey,
    language_code: normalizeWhatsAppTemplateLanguage(input.languageCode),
    meta_template_name: input.metaTemplateName,
    meta_template_id: input.metaTemplateId ?? null,
    meta_status: nextStatus,
    previous_meta_status: existing && existing.metaStatus !== nextStatus ? existing.metaStatus : existing?.metaStatus ?? null,
    status_changed_at: !existing || existing.metaStatus !== nextStatus ? syncedAt : undefined,
    status_reason: describeWhatsAppTemplateLifecycle(nextStatus, String(input.purposeKey)).reason,
    category: input.category ?? null,
    recipient: input.recipient ?? null,
    last_synced_at: syncedAt,
    last_error: input.lastError ?? null,
    last_error_code: input.lastErrorCode ?? null,
    updated_at: syncedAt,
  };
  const { error } = await client.from("company_whatsapp_templates").upsert(payload, {
    onConflict: "company_id,purpose_key,language_code",
  });
  if (error && /previous_meta_status|status_changed_at|status_reason|schema cache/i.test(error.message)) {
    const { previous_meta_status: _previous, status_changed_at: _changed, status_reason: _reason, ...legacy } = payload;
    const retry = await client.from("company_whatsapp_templates").upsert(legacy, {
      onConflict: "company_id,purpose_key,language_code",
    });
    if (retry.error) {
      throwIfMissingTable(retry.error);
      throw new Error(retry.error.message);
    }
  } else if (error) {
    throwIfMissingTable(error);
    throw new Error(error.message);
  }
  if (!existing || existing.metaStatus !== nextStatus) {
    await recordCompanyWhatsAppTemplateStatusChange(client, {
      companyId,
      purposeKey: String(input.purposeKey),
      languageCode: normalizeWhatsAppTemplateLanguage(input.languageCode),
      metaTemplateName: input.metaTemplateName,
      metaTemplateId: input.metaTemplateId ?? null,
      fromStatus: existing?.metaStatus ?? null,
      toStatus: nextStatus,
      reason: input.lastError ?? describeWhatsAppTemplateLifecycle(nextStatus, String(input.purposeKey)).reason,
      source: "sync",
    });
  }
}

export type SyncCompanyWhatsAppTemplatesResult = {
  companyId: string;
  syncedAt: string;
  listedFromMeta: number;
  upserted: number;
  notCreated: number;
  approved: number;
  templates: CompanyWhatsAppTemplateRecord[];
};

/**
 * Sync catalog purposes against Meta list for one company.
 * Does not create templates on Meta (use provision). Enforces company_id on every write.
 */
export async function syncCompanyWhatsAppTemplatesFromMeta(
  client: SupabaseClient,
  input: {
    companyId: string;
    accessToken: string;
    businessAccountId: string;
    apiVersion?: string;
    languageCode?: string;
    purposes?: WhatsAppMessagePurpose[];
    listedTemplates?: MetaListedWhatsAppTemplate[];
    fetchFn?: typeof fetch;
  },
): Promise<SyncCompanyWhatsAppTemplatesResult> {
  const companyId = input.companyId.trim();
  if (!companyId) throw new Error("companyId required");

  const listed =
    input.listedTemplates ??
    (await listMetaWhatsAppMessageTemplates({
      accessToken: input.accessToken,
      businessAccountId: input.businessAccountId,
      apiVersion: input.apiVersion,
      fetchFn: input.fetchFn,
    }));

  const purposes = input.purposes ?? [...WHATSAPP_MESSAGE_PURPOSES];
  const syncedAt = new Date().toISOString();
  let upserted = 0;
  let notCreated = 0;
  let approved = 0;

  // Preserve prior NOT_CREATED diagnostics across sync (do not wipe last_error).
  const existingRows = await listCompanyWhatsAppTemplates(client, companyId);
  const existingByKey = new Map(
    existingRows.map((row) => [
      `${row.purposeKey}|${normalizeWhatsAppTemplateLanguage(row.languageCode)}`,
      row,
    ]),
  );

  for (const purpose of purposes) {
    const spec = WHATSAPP_PURPOSE_TEMPLATE_SPECS[purpose];
    const languageCode = normalizeWhatsAppTemplateLanguage(
      input.languageCode ?? spec.language,
    );
    const match = matchMetaTemplateForPurpose(purpose, listed, languageCode);
    const metaStatus = match
      ? mapMetaWhatsAppTemplateStatus(match.status)
      : ("NOT_CREATED" as const);
    if (metaStatus === "NOT_CREATED") notCreated += 1;
    if (isMetaApprovedTemplateStatus(metaStatus)) approved += 1;

    const existing = existingByKey.get(`${purpose}|${languageCode}`);
    // Clear errors only after Meta confirms the template exists (any non-NOT_CREATED).
    // Remaining NOT_CREATED keeps sanitized last_error from provision failures.
    const lastError = match ? null : (existing?.lastError ?? null);
    const lastErrorCode = match ? null : (existing?.lastErrorCode ?? null);

    await upsertCompanyWhatsAppTemplate(client, {
      companyId,
      purposeKey: purpose,
      languageCode,
      metaTemplateName: match?.name ?? spec.recommendedMetaName,
      metaTemplateId: match?.id || null,
      metaStatus,
      category: match?.category ?? spec.category,
      recipient: spec.recipient,
      lastSyncedAt: syncedAt,
      lastError,
      lastErrorCode,
    });
    upserted += 1;
  }

  const templates = await listCompanyWhatsAppTemplates(client, companyId);
  return {
    companyId,
    syncedAt,
    listedFromMeta: listed.length,
    upserted,
    notCreated,
    approved,
    templates,
  };
}

export function getWhatsAppPurposeCatalogForApi() {
  return WHATSAPP_MESSAGE_PURPOSES.map((purpose) => {
    const spec = WHATSAPP_PURPOSE_TEMPLATE_SPECS[purpose];
    return {
      purpose,
      recommendedMetaName: spec.recommendedMetaName,
      language: normalizeWhatsAppTemplateLanguage(spec.language),
      category: spec.category,
      recipient: spec.recipient,
      body: spec.body,
      variableKeys: spec.variableKeys,
      examples: spec.examples,
      allowsHelloWorld: spec.allowsHelloWorld,
      description: spec.description,
      transactional: purpose !== "connection_test",
    };
  });
}

/** Apply a Meta template status webhook event to one company (tenant-scoped). */
export async function applyMetaTemplateStatusUpdateForCompany(
  client: SupabaseClient,
  input: {
    companyId: string;
    metaTemplateId?: string | null;
    metaTemplateName?: string | null;
    languageCode?: string | null;
    eventOrStatus: string;
  },
): Promise<{ updated: number }> {
  const companyId = input.companyId.trim();
  if (!companyId) return { updated: 0 };
  if (isWhatsAppTemplateStatusEventOnly(input.eventOrStatus)) {
    return { updated: 0 };
  }
  const status = mapMetaWhatsAppTemplateStatus(input.eventOrStatus);
  const syncedAt = new Date().toISOString();

  const patch = {
    meta_status: status,
    status_reason: describeWhatsAppTemplateLifecycle(status, input.metaTemplateName ?? "whatsapp_template").reason,
    status_changed_at: syncedAt,
    last_synced_at: syncedAt,
    last_error: null,
    last_error_code: null,
    updated_at: syncedAt,
    ...(input.metaTemplateId ? { meta_template_id: String(input.metaTemplateId) } : {}),
  };

  const languageCode = input.languageCode
    ? normalizeWhatsAppTemplateLanguage(String(input.languageCode))
    : null;
  if (!input.metaTemplateId && (!input.metaTemplateName || !languageCode)) {
    // Name-only updates would change every language of that template.
    return { updated: 0 };
  }

  let lookup = client
    .from("company_whatsapp_templates")
    .select("id, purpose_key, language_code, meta_template_name, meta_template_id, meta_status")
    .eq("company_id", companyId);
  if (input.metaTemplateId) {
    lookup = lookup.eq("meta_template_id", String(input.metaTemplateId));
  } else {
    lookup = lookup
      .eq("meta_template_name", String(input.metaTemplateName).trim())
      .eq("language_code", languageCode);
  }
  const existing = await lookup;
  if (existing.error) {
    throwIfMissingTable(existing.error);
    throw new Error(existing.error.message);
  }
  const rows = (existing.data ?? []) as Array<{
    id?: string;
    purpose_key?: string | null;
    language_code?: string | null;
    meta_template_name?: string | null;
    meta_template_id?: string | null;
    meta_status?: string | null;
  }>;
  if (rows.length === 0) return { updated: 0 };

  const ids = rows.map((row) => String(row.id ?? "")).filter(Boolean);
  let update = client.from("company_whatsapp_templates").update(patch).eq("company_id", companyId);
  update = ids.length === 1 ? update.eq("id", ids[0]) : update.in("id", ids);
  let updated = await update.select("id");
  if (updated.error && /status_reason|status_changed_at|schema cache/i.test(updated.error.message)) {
    let retry = client
      .from("company_whatsapp_templates")
      .update({
        meta_status: status,
        last_synced_at: syncedAt,
        last_error: null,
        last_error_code: null,
        updated_at: syncedAt,
        ...(input.metaTemplateId ? { meta_template_id: String(input.metaTemplateId) } : {}),
      })
      .eq("company_id", companyId);
    retry = ids.length === 1 ? retry.eq("id", ids[0]) : retry.in("id", ids);
    updated = await retry.select("id");
  }
  if (updated.error) {
    throwIfMissingTable(updated.error);
    throw new Error(updated.error.message);
  }

  for (const row of rows) {
    const purposeKey = String(row.purpose_key ?? "").trim();
    const rowLanguage = String(row.language_code ?? languageCode ?? "").trim();
    const templateName = String(row.meta_template_name ?? input.metaTemplateName ?? "").trim();
    if (!purposeKey || !rowLanguage || !templateName) continue;
    if (row.meta_status === status) continue;
    await recordCompanyWhatsAppTemplateStatusChange(client, {
      companyId,
      purposeKey,
      languageCode: rowLanguage,
      metaTemplateName: templateName,
      metaTemplateId: row.meta_template_id ?? input.metaTemplateId ?? null,
      fromStatus: row.meta_status ?? null,
      toStatus: status,
      reason: describeWhatsAppTemplateLifecycle(status, templateName).reason,
      source: "webhook",
    });
  }
  return { updated: (updated.data ?? []).length };
}
