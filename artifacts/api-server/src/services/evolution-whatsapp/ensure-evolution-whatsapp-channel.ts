import type { SupabaseClient } from "@supabase/supabase-js";

export type EnsureEvolutionWhatsAppChannelResult = {
  companyChannelId: string;
  created: boolean;
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function whatsappCatalogKey(row: unknown): string {
  const embedded = (row as { communication_channel?: { key?: string } | { key?: string }[] })
    .communication_channel;
  const key = Array.isArray(embedded) ? embedded[0]?.key : embedded?.key;
  return String(key ?? "").toLowerCase();
}

/** True when the row is Meta Cloud (or another non-Evolution) WhatsApp channel. */
export function isMetaOwnedWhatsAppChannelRow(row: {
  provider?: unknown;
  configuration?: unknown;
}): boolean {
  const provider = String(row.provider ?? "").trim().toLowerCase();
  if (provider === "evolution_api") return false;
  if (
    provider === "meta_cloud" ||
    provider === "meta" ||
    provider === "cloud_api" ||
    provider === "facebook"
  ) {
    return true;
  }

  const config = asRecord(row.configuration);
  const source = String(config.credentialsSource ?? "").toLowerCase();
  if (source.includes("evolution")) return false;
  if (source.includes("meta") || source === "company_whatsapp_settings") return true;

  // Any non-empty foreign provider must not be rewritten to Evolution.
  if (provider && provider !== "evolution_api") return true;
  return false;
}

/**
 * Ensure the company has an enabled WhatsApp company_channels row for Evolution.
 * Never rewrites Meta-owned WhatsApp channel rows — creates a dedicated Evolution row instead.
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
    .limit(50);

  if (existingError) throw new Error(existingError.message);

  const whatsappRows = (existingRows ?? []).filter(
    (row) => whatsappCatalogKey(row) === "whatsapp",
  );

  const evolutionRows = whatsappRows.filter(
    (row) => String((row as { provider?: unknown }).provider ?? "").toLowerCase() === "evolution_api",
  );
  const evolutionExisting = evolutionRows[0];
  const reusableExisting =
    evolutionExisting ??
    whatsappRows.find((row) => !isMetaOwnedWhatsAppChannelRow(row as { provider?: unknown; configuration?: unknown }));

  if (reusableExisting?.id) {
    const prevConfig =
      reusableExisting.configuration && typeof reusableExisting.configuration === "object"
        ? (reusableExisting.configuration as Record<string, unknown>)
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
      .eq("id", reusableExisting.id);
    if (updateError) throw new Error(updateError.message);
    const duplicateIds = evolutionRows
      .map((row) => String((row as { id?: unknown }).id ?? ""))
      .filter((id) => id && id !== String(reusableExisting.id));
    if (duplicateIds.length > 0) {
      const { error: disableError } = await client
        .from("company_channels")
        .update({ is_enabled: false, updated_at: new Date().toISOString() })
        .eq("company_id", companyId)
        .in("id", duplicateIds);
      if (disableError) throw new Error(disableError.message);
    }
    return { companyChannelId: reusableExisting.id as string, created: false };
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
      display_name: "WhatsApp (Evolution)",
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
    .select("id, provider, configuration, communication_channel:communication_channels(key)")
    .eq("company_id", companyId)
    .eq("is_enabled", true)
    .is("deleted_at", null)
    .order("updated_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(error.message);
  const evolution = (data ?? []).find((entry) => {
    if (whatsappCatalogKey(entry) !== "whatsapp") return false;
    return String((entry as { provider?: unknown }).provider ?? "").toLowerCase() === "evolution_api";
  });
  return evolution?.id ? String(evolution.id) : null;
}
