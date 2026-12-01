import type { SupabaseClient } from "@supabase/supabase-js";

export type EnsureEvolutionWhatsAppChannelResult = {
  companyChannelId: string;
  created: boolean;
};

/**
 * Ensure the company has an enabled WhatsApp company_channels row for Evolution.
 * Meta sync requires company_whatsapp_settings; Evolution-only tenants need this path.
 */
export async function ensureEvolutionWhatsAppChannel(
  client: SupabaseClient,
  input: {
    companyId: string;
    phoneNumber?: string | null;
    instanceName?: string | null;
  },
): Promise<EnsureEvolutionWhatsAppChannelResult> {
  const companyId = input.companyId.trim();
  if (!companyId) {
    throw new Error("companyId is required");
  }

  const syntheticPhoneNumberId = `evolution:${(
    input.phoneNumber?.replace(/\D/g, "") ||
    input.instanceName?.trim() ||
    companyId
  ).slice(0, 64)}`;

  const { data: existingRows, error: existingError } = await client
    .from("company_channels")
    .select(
      "id, is_enabled, provider, configuration, communication_channel:communication_channels(key)",
    )
    .eq("company_id", companyId)
    .is("deleted_at", null)
    .order("updated_at", { ascending: false })
    .limit(20);

  if (existingError) throw new Error(existingError.message);

  const existing = (existingRows ?? []).find((row) => {
    const embedded = (row as { communication_channel?: { key?: string } | { key?: string }[] })
      .communication_channel;
    const key = Array.isArray(embedded) ? embedded[0]?.key : embedded?.key;
    return String(key ?? "").toLowerCase() === "whatsapp";
  });

  if (existing?.id) {
    const prevConfig =
      existing.configuration && typeof existing.configuration === "object"
        ? (existing.configuration as Record<string, unknown>)
        : {};
    const nextConfiguration = {
      ...prevConfig,
      credentialsSource: "company_evolution_whatsapp_settings",
      phoneNumberId: syntheticPhoneNumberId,
    };
    const { error: updateError } = await client
      .from("company_channels")
      .update({
        is_enabled: true,
        status: "active",
        provider: "evolution_api",
        configuration: nextConfiguration,
        updated_at: new Date().toISOString(),
      })
      .eq("id", existing.id);
    if (updateError) throw new Error(updateError.message);
    return { companyChannelId: existing.id as string, created: false };
  }

  const { data: catalog, error: catalogError } = await client
    .from("communication_channels")
    .select("id")
    .eq("key", "whatsapp")
    .maybeSingle();
  if (catalogError) throw new Error(catalogError.message);
  if (!catalog?.id) {
    throw new Error("WhatsApp communication channel catalog row is missing");
  }

  const { data: defaultRow, error: defaultError } = await client
    .from("company_channels")
    .select("id")
    .eq("company_id", companyId)
    .eq("is_default", true)
    .is("deleted_at", null)
    .limit(1)
    .maybeSingle();
  if (defaultError) throw new Error(defaultError.message);

  const { data: inserted, error: insertError } = await client
    .from("company_channels")
    .insert({
      company_id: companyId,
      channel_id: catalog.id,
      display_name: "WhatsApp",
      status: "active",
      provider: "evolution_api",
      configuration: {
        credentialsSource: "company_evolution_whatsapp_settings",
        phoneNumberId: syntheticPhoneNumberId,
      },
      is_default: !defaultRow?.id,
      is_enabled: true,
      health_status: "unknown",
    })
    .select("id")
    .single();

  if (insertError) throw new Error(insertError.message);
  if (!inserted?.id) throw new Error("Failed to create Evolution WhatsApp channel");
  return { companyChannelId: inserted.id as string, created: true };
}

export async function findEnabledWhatsAppCompanyChannelId(
  client: SupabaseClient,
  companyId: string,
): Promise<string | null> {
  const { data, error } = await client
    .from("company_channels")
    .select("id, communication_channel:communication_channels(key)")
    .eq("company_id", companyId)
    .eq("is_enabled", true)
    .is("deleted_at", null)
    .order("updated_at", { ascending: false })
    .limit(20);
  if (error) throw new Error(error.message);
  const row = (data ?? []).find((entry) => {
    const embedded = (entry as { communication_channel?: { key?: string } | { key?: string }[] })
      .communication_channel;
    const key = Array.isArray(embedded) ? embedded[0]?.key : embedded?.key;
    return String(key ?? "").toLowerCase() === "whatsapp";
  });
  return row?.id ? String(row.id) : null;
}
