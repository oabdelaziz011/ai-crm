import type { SupabaseClient } from "@supabase/supabase-js";

export type WhatsAppProfileProvider = "meta_cloud" | "evolution_api";

export async function saveWhatsAppProfileSnapshot(
  client: SupabaseClient,
  input: {
    companyId: string;
    provider: WhatsAppProfileProvider;
    profile: Record<string, unknown>;
    providerConfirmed: boolean;
    lastError?: string | null;
  },
): Promise<void> {
  const { error } = await client.from("whatsapp_business_profile_snapshots").upsert(
    {
      company_id: input.companyId,
      provider: input.provider,
      profile: JSON.stringify(input.profile),
      provider_confirmed: input.providerConfirmed,
      synced_at: input.providerConfirmed ? new Date().toISOString() : undefined,
      last_error: input.lastError ?? null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "company_id,provider" },
  );
  if (error) {
    // Snapshot table may be absent before migration 503; profile reads must still work.
    console.warn("[whatsapp-profile] snapshot save skipped:", error.message);
  }
}

export async function loadWhatsAppProfileSnapshot(
  client: SupabaseClient,
  companyId: string,
  provider: WhatsAppProfileProvider,
): Promise<{
  profile: Record<string, unknown>;
  providerConfirmed: boolean;
  syncedAt: string | null;
  lastError: string | null;
} | null> {
  const { data, error } = await client
    .from("whatsapp_business_profile_snapshots")
    .select("profile, provider_confirmed, synced_at, last_error")
    .eq("company_id", companyId)
    .eq("provider", provider)
    .maybeSingle();
  if (error || !data) return null;
  return {
    profile: (data.profile ?? {}) as Record<string, unknown>,
    providerConfirmed: Boolean(data.provider_confirmed),
    syncedAt: typeof data.synced_at === "string" ? data.synced_at : null,
    lastError: typeof data.last_error === "string" ? data.last_error : null,
  };
}

export async function writeWhatsAppProfileAudit(
  client: SupabaseClient,
  input: {
    companyId: string;
    provider: WhatsAppProfileProvider;
    action: string;
    ok: boolean;
  },
): Promise<void> {
  const { error } = await client.from("communication_audit_log").insert({
    company_id: input.companyId,
    channel: "whatsapp",
    template_key: "business_profile",
    recipient_hash: "profile",
    status: input.ok ? "updated" : "failed",
    provider: input.provider,
    idempotency_key: `profile:${input.provider}:${input.action}:${Date.now()}`,
    provider_response: { action: input.action, ok: input.ok },
  });
  if (error) console.warn("[whatsapp-profile] audit skipped:", error.message);
}
