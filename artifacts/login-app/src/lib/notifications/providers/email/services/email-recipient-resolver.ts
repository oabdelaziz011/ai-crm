import type { SupabaseClient } from "@supabase/supabase-js";

export async function resolveRecipientEmail(
  client: SupabaseClient,
  notificationId: string | null,
  params: Record<string, string>,
): Promise<string | null> {
  if (params.email?.trim()) return params.email.trim();
  if (params.recipientEmail?.trim()) return params.recipientEmail.trim();
  if (params.customerEmail?.trim()) return params.customerEmail.trim();

  const customerId = params.customerId?.trim() || params.customer_id?.trim();
  if (customerId) {
    const { data: customer } = await client
      .from("customers")
      .select("email")
      .eq("id", customerId)
      .maybeSingle();
    if (customer?.email?.trim()) return customer.email.trim();
  }

  if (!notificationId) return null;

  const { data, error } = await client
    .from("notifications")
    .select("user_id")
    .eq("id", notificationId)
    .maybeSingle();

  if (error || !data?.user_id) return null;

  const { data: profile } = await client
    .from("profiles")
    .select("email")
    .eq("id", data.user_id)
    .maybeSingle();

  return profile?.email?.trim() ?? null;
}

export async function resolveRecipientLanguage(
  client: SupabaseClient,
  notificationId: string | null,
  params: Record<string, string>,
): Promise<string | null> {
  const explicit = params.language?.trim() || params.locale?.trim() || params.preferredLanguage?.trim();
  if (explicit) return explicit;

  try {
    const customerId = params.customerId?.trim() || params.customer_id?.trim();
    if (customerId) {
      const { data: customer } = await client
        .from("customers")
        .select("preferred_language")
        .eq("id", customerId)
        .maybeSingle();
      if (customer?.preferred_language?.trim()) return customer.preferred_language.trim();
    }

    if (!notificationId) return null;
    const { data } = await client
      .from("notifications")
      .select("user_id")
      .eq("id", notificationId)
      .maybeSingle();
    if (!data?.user_id) return null;
    const { data: profile } = await client
      .from("profiles")
      .select("preferred_language")
      .eq("id", data.user_id)
      .maybeSingle();
    return profile?.preferred_language?.trim() ?? null;
  } catch {
    return null;
  }
}
