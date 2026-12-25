import type { RealtimeEvent } from "@workspace/contabo-runtime";

export type RealtimeSubscriberIdentity = {
  userId: string;
  companyId: string;
  isSuperAdmin: boolean;
};

export type RealtimePermissionChecker = {
  hasCompanyPermission(companyId: string, permission: string): Promise<boolean>;
  canReadConversation(conversationId: string): Promise<boolean>;
  loadRow(table: string, recordId: string): Promise<Record<string, unknown> | null>;
};

const TABLE_PERMISSION: Record<string, string> = {
  customers: "customers.view",
  leads: "leads.view",
  lead_stages: "leads.view",
  opportunities: "opportunities.view",
  opportunity_history: "opportunities.view",
  opportunity_stages: "opportunities.view",
  scheduling_bookings: "bookings.view",
  invoices: "invoices.view",
  agent_presence: "handoff.view",
  channel_sessions: "channels.view",
};

const PAYLOAD_FIELDS: Record<string, readonly string[]> = {
  notifications: ["id", "company_id", "user_id", "title", "message", "type", "category", "is_read", "channel", "event_type", "priority", "archived_at", "created_at"],
  customers: ["id", "company_id", "user_id", "updated_at"],
  conversations: ["id", "company_id", "conversation_id", "channel_type", "assigned_user_id", "department_id", "updated_at"],
  conversation_messages: ["id", "conversation_id", "company_id", "message_type", "channel_type", "content", "body", "status", "metadata", "created_at"],
  channel_sessions: ["id", "company_id", "conversation_id", "channel_type", "updated_at"],
  agent_presence: ["id", "company_id", "user_id", "state", "viewing_conversation_id", "last_heartbeat_at", "last_seen_at", "updated_at"],
  leads: ["id", "company_id", "updated_at"],
  lead_stages: ["id", "company_id", "updated_at"],
  opportunities: ["id", "company_id", "updated_at"],
  opportunity_history: ["id", "company_id", "opportunity_id", "updated_at"],
  opportunity_stages: ["id", "company_id", "updated_at"],
  scheduling_bookings: ["id", "company_id", "updated_at"],
  invoices: ["id", "company_id", "updated_at"],
  entity_activities: ["id", "tenant_id", "company_id", "updated_at"],
};

function rowOf(event: RealtimeEvent): Record<string, unknown> | null {
  const row = event.type === "DELETE" ? event.old : event.new;
  return row && typeof row === "object" ? row : null;
}

function textField(row: Record<string, unknown> | null, key: string): string {
  const value = row?.[key];
  return typeof value === "string" ? value.trim() : "";
}

export function minimizeRealtimeEvent(event: RealtimeEvent): RealtimeEvent {
  const fields = PAYLOAD_FIELDS[event.table];
  const minimize = (row: Record<string, unknown> | null | undefined) => {
    if (!row || !fields) return row ?? null;
    const next: Record<string, unknown> = {};
    for (const field of fields) {
      if (field in row) next[field] = row[field];
    }
    return next;
  };
  return {
    ...event,
    new: event.new ? minimize(event.new) : event.new ?? null,
    old: event.old ? minimize(event.old) : event.old ?? null,
  };
}

export async function authorizeRealtimeEvent(
  identity: RealtimeSubscriberIdentity | null,
  streamCompanyId: string,
  event: RealtimeEvent,
  checker: RealtimePermissionChecker,
): Promise<boolean> {
  if (!identity?.userId || !streamCompanyId || !event.companyId || !event.table || !event.recordId) {
    return false;
  }
  if (event.companyId !== streamCompanyId) return false;
  if (!identity.isSuperAdmin && identity.companyId !== streamCompanyId) return false;

  let row = rowOf(event);
  if (!row || (event.table === "notifications" && !("user_id" in row)) || (event.table === "conversation_messages" && !textField(row, "conversation_id"))) {
    row = await checker.loadRow(event.table, event.recordId) ?? row;
  }

  if (event.table === "conversations" || event.table === "conversation_messages") {
    const conversationId = event.table === "conversations"
      ? event.recordId
      : textField(row, "conversation_id");
    if (!conversationId) return false;
    return checker.canReadConversation(conversationId);
  }

  if (event.table === "notifications") {
    if (!row || !("user_id" in row)) return false;
    const rawOwner = row.user_id;
    if (rawOwner == null || rawOwner === "") {
      return checker.hasCompanyPermission(streamCompanyId, "notification.read");
    }
    const ownerId = typeof rawOwner === "string" ? rawOwner.trim() : "";
    if (!ownerId) return false;
    return ownerId === identity.userId;
  }

  if (event.table === "entity_activities") {
    return identity.isSuperAdmin || identity.companyId === streamCompanyId;
  }

  const permission = TABLE_PERMISSION[event.table];
  if (!permission) return false;
  return checker.hasCompanyPermission(streamCompanyId, permission);
}

export const REALTIME_PUBLISHED_TABLES = Object.freeze([
  "notifications",
  "customers",
  "conversations",
  "conversation_messages",
  "channel_sessions",
  "agent_presence",
  "leads",
  "lead_stages",
  "opportunities",
  "opportunity_history",
  "opportunity_stages",
  "scheduling_bookings",
  "invoices",
  "entity_activities",
]);
