/**
 * Per-company WhatsApp template onboarding.
 * Meta list/create always uses the requesting company's WABA.
 * Approval is copied only from that WABA's Meta response.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createMetaWhatsAppMessageTemplate,
  listMetaWhatsAppMessageTemplates,
  type MetaListedWhatsAppTemplate,
} from "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-template-meta-client";
import {
  mapMetaWhatsAppTemplateStatus,
  normalizeWhatsAppTemplateLanguage,
} from "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-template-meta-status";
import { describeWhatsAppTemplateLifecycle } from "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-template-lifecycle";
import { recordCompanyWhatsAppTemplateStatusChange } from "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-template-status-history";
import { WhatsAppTemplateMetaClientError } from "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-template-meta-client";
import {
  loadWhatsAppTemplateAdminCredentials,
  WhatsAppTemplateAdminCredentialsError,
} from "../whatsapp-template-admin-credentials.js";
import {
  REQUIRED_ONBOARDING_TEMPLATES,
  masterTemplateExamples,
  type WhatsAppMasterTemplate,
} from "./whatsapp-master-template-library.js";
import {
  metaBodiesMatch,
  validateLocalTemplateBody,
} from "./whatsapp-template-content.js";

export type CompanyTemplateRow = {
  companyId: string;
  purposeKey: string;
  languageCode: string;
  metaTemplateName: string;
  metaTemplateId: string | null;
  metaStatus: string;
  category: string | null;
  wabaId: string | null;
  providerType: string | null;
  masterVersion: number | null;
  structureMatch: boolean | null;
  lastError: string | null;
  previousMetaStatus?: string | null;
  statusChangedAt?: string | null;
  statusReason?: string | null;
};

export type TemplateProvisionAction = "reused" | "created" | "missing" | "mismatch" | "failed" | "local";

export type TemplateProvisionItem = {
  purposeKey: string;
  languageCode: string;
  metaTemplateName: string;
  action: TemplateProvisionAction;
  metaStatus: string;
  wabaId: string | null;
  structureMatch: boolean | null;
  error: string | null;
};

export type CompanyTemplateProvisionResult = {
  companyId: string;
  provider: "meta_cloud" | "evolution" | "none";
  wabaId: string | null;
  submitted: boolean;
  items: TemplateProvisionItem[];
  error: string | null;
};

function languageKey(name: string, language: string): string {
  return `${name.trim().toLowerCase()}::${normalizeWhatsAppTemplateLanguage(language).toLowerCase()}`;
}

export function compareListedTemplate(
  master: WhatsAppMasterTemplate,
  listed: MetaListedWhatsAppTemplate | undefined,
): { match: boolean; reason: string | null } {
  if (!listed) return { match: false, reason: "missing" };
  if (listed.name.trim().toLowerCase() !== master.metaTemplateName) {
    return { match: false, reason: "name" };
  }
  if (normalizeWhatsAppTemplateLanguage(listed.language).toLowerCase() !== master.languageCode.toLowerCase()) {
    return { match: false, reason: "language" };
  }
  if (listed.category && listed.category.toUpperCase() !== master.category) {
    return { match: false, reason: "category" };
  }
  if (listed.bodyText && !metaBodiesMatch(master.metaBody, listed.bodyText)) {
    return { match: false, reason: "structure" };
  }
  return { match: true, reason: null };
}

async function upsertCompanyTemplate(
  client: SupabaseClient,
  row: CompanyTemplateRow,
  source = "sync",
): Promise<void> {
  const previous = (await listCompanyOnboardingTemplates(client, row.companyId)).find(
    (item) => item.purposeKey === row.purposeKey && item.languageCode === row.languageCode,
  );
  const statusChanged = !previous || previous.metaStatus !== row.metaStatus;
  const guidance = describeWhatsAppTemplateLifecycle(row.metaStatus, row.purposeKey);
  const { error } = await client.from("company_whatsapp_templates").upsert(
    {
      company_id: row.companyId,
      purpose_key: row.purposeKey,
      language_code: row.languageCode,
      meta_template_name: row.metaTemplateName,
      meta_template_id: row.metaTemplateId,
      meta_status: row.metaStatus,
      category: row.category,
      waba_id: row.wabaId,
      provider_type: row.providerType,
      master_version: row.masterVersion,
      structure_match: row.structureMatch,
      last_error: row.lastError,
      last_synced_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      previous_meta_status: statusChanged ? previous?.metaStatus ?? null : previous?.metaStatus ?? null,
      status_changed_at: statusChanged ? new Date().toISOString() : undefined,
      status_reason: guidance.reason,
    },
    { onConflict: "company_id,purpose_key,language_code" },
  );
  if (error && /previous_meta_status|status_changed_at|status_reason|schema cache/i.test(error.message)) {
    const retry = await client.from("company_whatsapp_templates").upsert(
      {
        company_id: row.companyId,
        purpose_key: row.purposeKey,
        language_code: row.languageCode,
        meta_template_name: row.metaTemplateName,
        meta_template_id: row.metaTemplateId,
        meta_status: row.metaStatus,
        category: row.category,
        waba_id: row.wabaId,
        provider_type: row.providerType,
        master_version: row.masterVersion,
        structure_match: row.structureMatch,
        last_error: row.lastError,
        last_synced_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "company_id,purpose_key,language_code" },
    );
    if (retry.error) throw new Error(retry.error.message);
  } else if (error) {
    throw new Error(error.message);
  }
  if (statusChanged) {
    await recordCompanyWhatsAppTemplateStatusChange(client, {
      companyId: row.companyId,
      purposeKey: row.purposeKey,
      languageCode: row.languageCode,
      metaTemplateName: row.metaTemplateName,
      metaTemplateId: row.metaTemplateId,
      wabaId: row.wabaId,
      fromStatus: previous?.metaStatus ?? null,
      toStatus: row.metaStatus,
      reason: row.lastError || guidance.reason,
      source,
    });
  }
}

export async function listCompanyOnboardingTemplates(
  client: SupabaseClient,
  companyId: string,
): Promise<CompanyTemplateRow[]> {
  const { data, error } = await client
    .from("company_whatsapp_templates")
    .select(
      "company_id, purpose_key, language_code, meta_template_name, meta_template_id, meta_status, category, waba_id, provider_type, master_version, structure_match, last_error, previous_meta_status, status_changed_at, status_reason",
    )
    .eq("company_id", companyId);
  const listed = error && /previous_meta_status|status_changed_at|status_reason|schema cache/i.test(error.message)
    ? await client
        .from("company_whatsapp_templates")
        .select(
          "company_id, purpose_key, language_code, meta_template_name, meta_template_id, meta_status, category, waba_id, provider_type, master_version, structure_match, last_error",
        )
        .eq("company_id", companyId)
    : { data, error };
  if (listed.error) throw new Error(listed.error.message);
  return (listed.data ?? []).map((raw) => {
    const row = raw as Record<string, unknown>;
    return {
      companyId: String(row.company_id),
      purposeKey: String(row.purpose_key),
      languageCode: String(row.language_code),
      metaTemplateName: String(row.meta_template_name),
      metaTemplateId: row.meta_template_id ? String(row.meta_template_id) : null,
      metaStatus: String(row.meta_status ?? "UNKNOWN"),
      category: row.category ? String(row.category) : null,
      wabaId: row.waba_id ? String(row.waba_id) : null,
      providerType: row.provider_type ? String(row.provider_type) : null,
      masterVersion: typeof row.master_version === "number" ? row.master_version : null,
      structureMatch: typeof row.structure_match === "boolean" ? row.structure_match : null,
      lastError: row.last_error ? String(row.last_error) : null,
      previousMetaStatus: row.previous_meta_status ? String(row.previous_meta_status) : null,
      statusChangedAt: row.status_changed_at ? String(row.status_changed_at) : null,
      statusReason: row.status_reason ? String(row.status_reason) : null,
    };
  });
}

async function resolveReminderProvider(
  client: SupabaseClient,
  companyId: string,
): Promise<"meta_cloud" | "evolution" | "none"> {
  const { resolveCompanyWhatsAppConnection } = await import(
    "../whatsapp-connections/whatsapp-connection-service.js"
  );
  try {
    const connection = await resolveCompanyWhatsAppConnection(client, companyId, {
      workflowKey: "appointment_reminder",
    });
    if (connection.providerType === "evolution" || connection.providerType === "meta_cloud") {
      return connection.providerType;
    }
  } catch {
    return "none";
  }
  return "none";
}

export async function prepareEvolutionCompanyTemplates(
  client: SupabaseClient,
  companyId: string,
): Promise<CompanyTemplateProvisionResult> {
  const items: TemplateProvisionItem[] = [];
  const existing = await listCompanyOnboardingTemplates(client, companyId);
  for (const master of REQUIRED_ONBOARDING_TEMPLATES) {
    const current = existing.find(
      (row) => row.purposeKey === master.purposeKey && row.languageCode === master.languageCode,
    );
    if (current?.providerType === "meta_cloud" && current.metaStatus === "APPROVED") {
      items.push({
        purposeKey: master.purposeKey,
        languageCode: master.languageCode,
        metaTemplateName: master.metaTemplateName,
        action: "reused",
        metaStatus: current.metaStatus,
        wabaId: current.wabaId,
        structureMatch: current.structureMatch,
        error: null,
      });
      continue;
    }
    await upsertCompanyTemplate(client, {
      companyId,
      purposeKey: master.purposeKey,
      languageCode: master.languageCode,
      metaTemplateName: master.metaTemplateName,
      metaTemplateId: null,
      metaStatus: "NOT_CREATED",
      category: master.category,
      wabaId: null,
      providerType: "evolution",
      masterVersion: master.version,
      structureMatch: true,
      lastError: null,
    });
    items.push({
      purposeKey: master.purposeKey,
      languageCode: master.languageCode,
      metaTemplateName: master.metaTemplateName,
      action: "local",
      metaStatus: "NOT_CREATED",
      wabaId: null,
      structureMatch: true,
      error: null,
    });
  }
  return { companyId, provider: "evolution", wabaId: null, submitted: false, items, error: null };
}

export async function syncCompanyOnboardingTemplatesFromMeta(
  client: SupabaseClient,
  companyId: string,
  options?: { fetchFn?: typeof fetch },
): Promise<CompanyTemplateProvisionResult> {
  const { credentials } = await loadWhatsAppTemplateAdminCredentials(client, companyId);
  const listed = await listMetaWhatsAppMessageTemplates({
    accessToken: credentials.accessToken,
    businessAccountId: credentials.businessAccountId,
    apiVersion: credentials.apiVersion,
    fetchFn: options?.fetchFn,
  });
  const byKey = new Map(listed.map((row) => [languageKey(row.name, row.language), row]));
  const items: TemplateProvisionItem[] = [];

  for (const master of REQUIRED_ONBOARDING_TEMPLATES) {
    const found = byKey.get(languageKey(master.metaTemplateName, master.languageCode));
    const compared = compareListedTemplate(master, found);
    const metaStatus = found ? mapMetaWhatsAppTemplateStatus(found.status) : "NOT_CREATED";
    await upsertCompanyTemplate(client, {
      companyId,
      purposeKey: master.purposeKey,
      languageCode: master.languageCode,
      metaTemplateName: master.metaTemplateName,
      metaTemplateId: found?.id ?? null,
      metaStatus,
      category: found?.category ?? master.category,
      wabaId: credentials.businessAccountId,
      providerType: "meta_cloud",
      masterVersion: master.version,
      structureMatch: found ? compared.match : false,
      lastError: compared.match || !found ? null : `Template ${compared.reason} does not match the ValueOR master.`,
    });
    items.push({
      purposeKey: master.purposeKey,
      languageCode: master.languageCode,
      metaTemplateName: master.metaTemplateName,
      action: !found ? "missing" : compared.match ? "reused" : "mismatch",
      metaStatus,
      wabaId: credentials.businessAccountId,
      structureMatch: found ? compared.match : false,
      error: compared.match || !found ? null : `Template ${compared.reason} does not match the ValueOR master.`,
    });
  }

  return {
    companyId,
    provider: "meta_cloud",
    wabaId: credentials.businessAccountId,
    submitted: false,
    items,
    error: null,
  };
}

export async function provisionCompanyOnboardingTemplates(
  client: SupabaseClient,
  companyId: string,
  options?: { submitMissing?: boolean; allowResubmitDeleted?: boolean; fetchFn?: typeof fetch },
): Promise<CompanyTemplateProvisionResult> {
  try {
    await loadWhatsAppTemplateAdminCredentials(client, companyId);
    return provisionMetaTemplates(client, companyId, options);
  } catch (error) {
    if (!(error instanceof WhatsAppTemplateAdminCredentialsError)) throw error;
    const provider = await resolveReminderProvider(client, companyId);
    if (provider === "evolution") {
      return prepareEvolutionCompanyTemplates(client, companyId);
    }
    return {
      companyId,
      provider: "none",
      wabaId: null,
      submitted: false,
      items: [],
      error: error.message,
    };
  }
}

async function provisionMetaTemplates(
  client: SupabaseClient,
  companyId: string,
  options?: { submitMissing?: boolean; allowResubmitDeleted?: boolean; fetchFn?: typeof fetch },
): Promise<CompanyTemplateProvisionResult> {
  const before = await listCompanyOnboardingTemplates(client, companyId);
  const synced = await syncCompanyOnboardingTemplatesFromMeta(client, companyId, options);
  if (options?.submitMissing === false) return synced;

  const { credentials } = await loadWhatsAppTemplateAdminCredentials(client, companyId);
  const items: TemplateProvisionItem[] = [];
  let submitted = false;

  for (const item of synced.items) {
    if (item.action !== "missing") {
      items.push(item);
      continue;
    }
    const prior = before.find(
      (row) => row.purposeKey === item.purposeKey && row.languageCode === item.languageCode,
    );
    const previouslySubmitted = Boolean(prior?.metaTemplateId) && prior?.metaStatus !== "NOT_CREATED";
    if (previouslySubmitted && options?.allowResubmitDeleted !== true) {
      const reason =
        "Meta no longer lists this previously submitted template. ValueOR will not create a duplicate automatically. Refresh status, then use Provision missing templates if Meta confirms it was deleted.";
      await upsertCompanyTemplate(client, {
        companyId,
        purposeKey: item.purposeKey,
        languageCode: item.languageCode,
        metaTemplateName: item.metaTemplateName,
        metaTemplateId: prior?.metaTemplateId ?? null,
        metaStatus: "DELETED",
        category: prior?.category ?? null,
        wabaId: credentials.businessAccountId,
        providerType: "meta_cloud",
        masterVersion: prior?.masterVersion ?? null,
        structureMatch: false,
        lastError: reason,
      }, "sync");
      items.push({ ...item, action: "failed", metaStatus: "DELETED", error: reason });
      continue;
    }
    const master = REQUIRED_ONBOARDING_TEMPLATES.find((row) => row.purposeKey === item.purposeKey);
    if (!master) {
      items.push(item);
      continue;
    }
    try {
      const created = await createMetaWhatsAppMessageTemplate({
        accessToken: credentials.accessToken,
        businessAccountId: credentials.businessAccountId,
        apiVersion: credentials.apiVersion,
        fetchFn: options?.fetchFn,
        name: master.metaTemplateName,
        language: master.languageCode,
        category: master.category,
        bodyText: master.metaBody,
        bodyExampleValues: masterTemplateExamples(master),
        allowCategoryChange: false,
      });
      // Local create success is never treated as approval. Status is confirmed by a later Meta list.
      const mapped = mapMetaWhatsAppTemplateStatus(created.status || "PENDING");
      const metaStatus = mapped === "REJECTED" || mapped === "PAUSED" || mapped === "DISABLED" || mapped === "IN_APPEAL"
        ? mapped
        : "PENDING";
      await upsertCompanyTemplate(client, {
        companyId,
        purposeKey: master.purposeKey,
        languageCode: master.languageCode,
        metaTemplateName: master.metaTemplateName,
        metaTemplateId: created.id || null,
        metaStatus,
        category: created.category ?? master.category,
        wabaId: credentials.businessAccountId,
        providerType: "meta_cloud",
        masterVersion: master.version,
        structureMatch: true,
        lastError: null,
      });
      submitted = true;
      items.push({
        purposeKey: master.purposeKey,
        languageCode: master.languageCode,
        metaTemplateName: master.metaTemplateName,
        action: "created",
        metaStatus,
        wabaId: credentials.businessAccountId,
        structureMatch: true,
        error: null,
      });
    } catch (error) {
      const alreadyExists =
        (error instanceof WhatsAppTemplateMetaClientError && error.code === "meta_template_already_exists") ||
        /already exists|duplicate/i.test(error instanceof Error ? error.message : "");
      if (alreadyExists) {
        const confirmed = await syncCompanyOnboardingTemplatesFromMeta(client, companyId, options);
        const reused = confirmed.items.find(
          (row) => row.purposeKey === item.purposeKey && row.languageCode === item.languageCode,
        );
        if (reused && reused.metaStatus !== "NOT_CREATED") {
          items.push({ ...reused, action: "reused" });
          continue;
        }
      }
      const message = error instanceof Error ? error.message : "Template submission failed.";
      await upsertCompanyTemplate(client, {
        companyId,
        purposeKey: master.purposeKey,
        languageCode: master.languageCode,
        metaTemplateName: master.metaTemplateName,
        metaTemplateId: null,
        metaStatus: "NOT_CREATED",
        category: master.category,
        wabaId: credentials.businessAccountId,
        providerType: "meta_cloud",
        masterVersion: master.version,
        structureMatch: false,
        lastError: message,
      });
      items.push({
        ...item,
        action: "failed",
        error: message,
      });
    }
  }

  if (!submitted) {
    return {
      companyId,
      provider: "meta_cloud",
      wabaId: credentials.businessAccountId,
      submitted,
      items,
      error: null,
    };
  }

  try {
    const confirmed = await syncCompanyOnboardingTemplatesFromMeta(client, companyId, options);
    const failed = items.filter((item) => item.action === "failed" && item.error);
    for (const failure of failed) {
      const current = (await listCompanyOnboardingTemplates(client, companyId)).find(
        (row) => row.purposeKey === failure.purposeKey,
      );
      if (current?.metaStatus === "NOT_CREATED") {
        await upsertCompanyTemplate(client, {
          ...current,
          lastError: failure.error,
        });
      }
    }
    return {
      companyId,
      provider: "meta_cloud",
      wabaId: credentials.businessAccountId,
      submitted: true,
      items: confirmed.items.map((item) => {
        const failure = failed.find((row) => row.purposeKey === item.purposeKey);
        if (!failure || item.metaStatus !== "NOT_CREATED") return item;
        return { ...item, action: "failed" as const, error: failure.error };
      }),
      error: failed[0]?.error ?? null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Meta status could not be retrieved after submission.";
    return {
      companyId,
      provider: "meta_cloud",
      wabaId: credentials.businessAccountId,
      submitted,
      items: items.map((item) =>
        item.action === "created"
          ? { ...item, metaStatus: item.metaStatus === "APPROVED" ? "PENDING" : item.metaStatus, error: message }
          : item,
      ),
      error: message,
    };
  }
}

export async function saveCompanyTemplateOverride(
  client: SupabaseClient,
  input: { companyId: string; purposeKey: string; languageCode: string; localBody: string; userId?: string | null },
): Promise<void> {
  const master = REQUIRED_ONBOARDING_TEMPLATES.find(
    (row) => row.purposeKey === input.purposeKey && row.languageCode === input.languageCode,
  );
  if (!master) throw Object.assign(new Error("Unknown template purpose."), { statusCode: 400 });
  const errors = validateLocalTemplateBody(input.localBody, master.variableKeys);
  if (errors.length) throw Object.assign(new Error(errors.join(" ")), { statusCode: 400 });
  const { error } = await client.from("company_whatsapp_template_overrides").upsert(
    {
      company_id: input.companyId,
      purpose_key: input.purposeKey,
      language_code: input.languageCode,
      local_body: input.localBody.trim(),
      updated_by: input.userId ?? null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "company_id,purpose_key,language_code" },
  );
  if (error) throw new Error(error.message);
}

export async function resolveCompanyLocalTemplateBody(
  client: SupabaseClient,
  companyId: string,
  purposeKey: string,
  languageCode: string,
  fallback: string,
): Promise<string> {
  const { data } = await client
    .from("company_whatsapp_template_overrides")
    .select("local_body")
    .eq("company_id", companyId)
    .eq("purpose_key", purposeKey)
    .eq("language_code", languageCode)
    .maybeSingle();
  const override = typeof data?.local_body === "string" ? data.local_body.trim() : "";
  return override || fallback;
}

export async function provisionCompanyTransactionalTemplates(
  client: SupabaseClient,
  companyId: string,
): Promise<void> {
  const loaded = await loadWhatsAppTemplateAdminCredentials(client, companyId);
  const { provisionCompanyWhatsAppTemplates } = await import(
    "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-template-provisioning"
  );
  const { WHATSAPP_TRANSACTIONAL_PURPOSES } = await import(
    "@login-app/lib/notifications/providers/whatsapp/services/whatsapp-company-templates"
  );
  const { WHATSAPP_MODULE_OPTIONAL_PURPOSES } = await import(
    "@login-app/lib/notifications/providers/whatsapp/templates/whatsapp-purpose-templates"
  );
  // Restaurant purposes are submitted only by the restaurant notification workflow
  // after the matching events are enabled. Sales Journey purposes stay on this path.
  const purposes = WHATSAPP_TRANSACTIONAL_PURPOSES.filter(
    (purpose) => !WHATSAPP_MODULE_OPTIONAL_PURPOSES.includes(purpose),
  );
  for (const languageCode of ["en_US", "ar", "de"]) {
    await provisionCompanyWhatsAppTemplates(client, {
      companyId,
      accessToken: loaded.credentials.accessToken,
      businessAccountId: loaded.credentials.businessAccountId,
      apiVersion: loaded.credentials.apiVersion,
      languageCode,
      purposes,
    });
  }
}

export async function provisionCompanyTemplatesAfterConnect(
  client: SupabaseClient,
  companyId: string,
  provider: "meta_cloud" | "evolution",
): Promise<void> {
  try {
    if (provider === "evolution") {
      await prepareEvolutionCompanyTemplates(client, companyId);
      return;
    }
    const result = await provisionCompanyOnboardingTemplates(client, companyId, { submitMissing: true });
    if (result.error) {
      console.warn("[whatsapp.template-provision]", { companyId, provider, error: result.error });
    }
    await provisionCompanyTransactionalTemplates(client, companyId);
    const { reconcileRestaurantNotificationTemplates } = await import(
      "../restaurant-notifications/restaurant-notification-template-reconcile.js"
    );
    await reconcileRestaurantNotificationTemplates(client, companyId);
  } catch (error) {
    // Connection success must not fail because template preparation is pending.
    console.warn("[whatsapp.template-provision]", {
      companyId,
      provider,
      error: error instanceof Error ? error.message : "Template preparation is pending.",
    });
  }
}
