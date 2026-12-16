import { CompanyRealtimeHub, type RealtimeEvent } from "./realtime-hub.js";

export const REALTIME_CHANNEL = "valueor_events";

export function parseRealtimePayload(payload: string): RealtimeEvent | null {
  try {
    const parsed = JSON.parse(payload) as Partial<RealtimeEvent> & { new?: unknown; old?: unknown };
    if (!parsed.companyId || !parsed.table || !parsed.recordId || !parsed.type) return null;
    if (parsed.type !== "INSERT" && parsed.type !== "UPDATE" && parsed.type !== "DELETE") return null;
    return {
      companyId: parsed.companyId,
      table: parsed.table,
      type: parsed.type,
      recordId: parsed.recordId,
      new: parsed.new && typeof parsed.new === "object" ? parsed.new as Record<string, unknown> : null,
      old: parsed.old && typeof parsed.old === "object" ? parsed.old as Record<string, unknown> : null,
    };
  } catch {
    return null;
  }
}

export function attachListenNotify(
  hub: CompanyRealtimeHub,
  onPayload: (payload: string) => void,
): (payload: string) => void {
  return (payload: string) => {
    onPayload(payload);
    const event = parseRealtimePayload(payload);
    if (event) hub.publish(event);
  };
}
