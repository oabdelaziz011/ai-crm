import type { SupabaseClient } from "@supabase/supabase-js";
import { applyAppointmentReminderDeliveryStatus } from "./appointment-reminder-test-send.js";

type WhatsAppStatusNode = {
  id?: unknown;
  status?: unknown;
  errors?: Array<{ message?: string; title?: string }>;
};

export function extractWhatsAppDeliveryStatuses(payload: unknown): Array<{
  providerMessageId: string;
  status: "sent" | "delivered" | "read" | "failed";
  errorMessage: string | null;
}> {
  if (!payload || typeof payload !== "object") return [];
  const entries: Array<{
    providerMessageId: string;
    status: "sent" | "delivered" | "read" | "failed";
    errorMessage: string | null;
  }> = [];
  const body = payload as {
    entry?: Array<{ changes?: Array<{ value?: { statuses?: WhatsAppStatusNode[] } }> }>;
  };
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      for (const status of change.value?.statuses ?? []) {
        const providerMessageId = typeof status.id === "string" ? status.id.trim() : "";
        const raw = String(status.status ?? "").trim().toLowerCase();
        if (!providerMessageId) continue;
        if (raw !== "sent" && raw !== "delivered" && raw !== "read" && raw !== "failed") continue;
        entries.push({
          providerMessageId,
          status: raw,
          errorMessage: status.errors?.[0]?.message ?? status.errors?.[0]?.title ?? null,
        });
      }
    }
  }
  return entries;
}

export async function applyWhatsAppDeliveryStatusesToReminderAttempts(
  client: SupabaseClient,
  companyId: string,
  payload: unknown,
): Promise<number> {
  const statuses = extractWhatsAppDeliveryStatuses(payload);
  let updated = 0;
  for (const status of statuses) {
    const result = await applyAppointmentReminderDeliveryStatus(client, {
      companyId,
      providerMessageId: status.providerMessageId,
      status: status.status,
      errorMessage: status.errorMessage,
    });
    updated += result.updated;
  }
  return updated;
}
