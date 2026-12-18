import type { SupabaseClient } from "@supabase/supabase-js";

export async function recordCompanyWhatsAppTemplateStatusChange(
  client: SupabaseClient,
  input: {
    companyId: string;
    purposeKey: string;
    languageCode: string;
    metaTemplateName: string;
    metaTemplateId?: string | null;
    wabaId?: string | null;
    fromStatus?: string | null;
    toStatus: string;
    reason?: string | null;
    source: string;
  },
): Promise<void> {
  const fromStatus = input.fromStatus ? String(input.fromStatus) : null;
  if (fromStatus && fromStatus === input.toStatus) return;
  const { error } = await client.from("company_whatsapp_template_status_history").insert({
    company_id: input.companyId,
    purpose_key: input.purposeKey,
    language_code: input.languageCode,
    meta_template_name: input.metaTemplateName,
    meta_template_id: input.metaTemplateId ?? null,
    waba_id: input.wabaId ?? null,
    from_status: fromStatus,
    to_status: input.toStatus,
    reason: input.reason ?? null,
    source: input.source,
    changed_at: new Date().toISOString(),
  });
  const message = error?.message ?? "";
  if (error && !/company_whatsapp_template_status_history|schema cache|does not exist/i.test(message)) {
    throw new Error(message || "Template status history could not be recorded.");
  }
}
