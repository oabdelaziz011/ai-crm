/**
 * Types/constants for dashboard section identity without React/page imports.
 * Safe for Node/api-server typecheck graphs that only need section IDs.
 */
export const DASHBOARD_BASE_PATH = "/dashboard";

export type DashboardSectionId =
  | "omnichannel"
  | "channels"
  | "ai-usage"
  | "ai-analytics"
  | "company"
  | "website"
  | "customers"
  | "tickets"
  | "bookings"
  | "calendar"
  | "scheduling"
  | "product-demos"
  | "universal-operations"
  | "leads"
  | "opportunities"
  | "products"
  | "quotes"
  | "quotes-send-requests"
  | "sales-orders"
  | "communication"
  | "campaigns"
  | "email"
  | "sms"
  | "invoices"
  | "financial"
  | "executive"
  | "organization"
  | "integrations"
  | "marketplace"
  | "companies"
  | "workspace"
  | "subscriptions"
  | "audit-logs"
  | "users"
  | "roles"
  | "whatsapp"
  | "ai-assistant"
  | "ai-employees"
  | "ai-chat"
  | "knowledge"
  | "prompts"
  | "automation"
  | "reports"
  | "settings"
  | "demo-scenarios"
  | "platform-ai-operations";

export type DashboardSidebarGroupId =
  | "user-management"
  | "ai-platform"
  | "company-hub"
  | "sales";
