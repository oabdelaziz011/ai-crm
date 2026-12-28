import type { SupabaseClient } from "@supabase/supabase-js";
import { extractWhatsAppDeliveryStatuses } from "../appointment-reminder-delivery-webhook.js";

const STATUS_RANK: Record<string, number> = {
  sent: 1,
  delivered: 2,
  read: 3,
  failed: 4,
};

export async function applyWhatsAppDeliveryStatusesToRestaurantNotifications(
  client: SupabaseClient,
  companyId: string,
  payload: unknown,
): Promise<number> {
  const statuses = extractWhatsAppDeliveryStatuses(payload);
  let updated = 0;
  for (const status of statuses) {
    for (const table of ["restaurant_order_customer_notifications", "restaurant_driver_notifications"] as const) {
      const { data } = await client
        .from(table)
        .select("id, delivery_status")
        .eq("company_id", companyId)
        .eq("provider_message_id", status.providerMessageId)
        .maybeSingle();
      if (!data?.id) continue;
      const current = String(data.delivery_status ?? "");
      if (status.status !== "failed" && (STATUS_RANK[current] ?? 0) > (STATUS_RANK[status.status] ?? 0)) {
        continue;
      }
      const patch: Record<string, string | null> = { delivery_status: status.status };
      if (status.status === "failed") {
        patch.last_error = status.errorMessage?.slice(0, 180) || "provider_failed";
        patch.state = "failed";
      }
      const { error } = await client
        .from(table)
        .update(patch)
        .eq("id", data.id)
        .eq("company_id", companyId);
      if (!error) updated += 1;
    }
  }
  return updated;
}
