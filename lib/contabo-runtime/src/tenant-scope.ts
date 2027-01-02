import type { DataQueryRequest, QueryFilter } from "./query-builder.js";
import type { TenantQueryContext } from "./tenant-context.js";

/** Platform catalogs stay readable to a platform super admin. Tenant rows never do. */
const PLATFORM_TABLES = new Set([
  "companies",
  "profiles",
  "roles",
  "permissions",
  "role_permissions",
  "company_subscriptions",
  "subscription_plans",
  "platform_admin_contexts",
  "communication_channels",
  "feature_definitions",
  "feature_definition_permissions",
  "whatsapp_master_templates",
]);

export function isPlatformTable(table: string): boolean {
  return PLATFORM_TABLES.has(table) || table.startsWith("platform_");
}

function companyFilter(companyId: string): QueryFilter {
  return { op: "eq", column: "company_id", value: companyId };
}

function requestedCompanyIds(request: DataQueryRequest): string[] {
  const ids: string[] = [];
  for (const filter of request.filters ?? []) {
    if (filter.column === "company_id" && filter.op === "eq" && typeof filter.value === "string") {
      ids.push(filter.value);
    }
  }
  const rows = Array.isArray(request.values) ? request.values : request.values ? [request.values] : [];
  for (const row of rows) {
    if (typeof row.company_id === "string") ids.push(row.company_id);
  }
  return ids;
}

export function scopeTenantDataQuery(
  request: DataQueryRequest,
  context: TenantQueryContext | null,
): DataQueryRequest {
  if (!context || context.role === "service_role" || isPlatformTable(request.table)) return request;
  if (!context.companyId) throw new Error("company_required");
  for (const requested of requestedCompanyIds(request)) {
    if (requested !== context.companyId) throw new Error("cross_company_access_denied");
  }

  const filters = [...(request.filters ?? [])];
  if (!filters.some((filter) => filter.column === "company_id" && filter.op === "eq")) {
    filters.push(companyFilter(context.companyId));
  }

  if (request.action === "insert" || request.action === "upsert") {
    const stamp = (row: Record<string, unknown>) => ({ ...row, company_id: context.companyId });
    const values = Array.isArray(request.values)
      ? request.values.map(stamp)
      : stamp(request.values ?? {});
    return { ...request, filters, values };
  }

  return { ...request, filters };
}

const LOCAL_PLATFORM_COMPANY_CONTEXT_RPC = "open_platform_company_context";

/** Local development only. Production and staging keep the existing RPC company match. */
export function isLocalPlatformCompanyContextRuntime(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const nodeEnv = String(env.NODE_ENV ?? "").trim().toLowerCase();
  const valueorEnv = String(env.VALUEOR_ENV ?? "").trim().toLowerCase();
  if (nodeEnv === "production" || valueorEnv === "production" || valueorEnv === "staging") {
    return false;
  }
  return nodeEnv === "development" || nodeEnv === "test" || valueorEnv === "local";
}

function allowsLocalPlatformCompanyContextOpen(
  rpcName: string | undefined,
  context: TenantQueryContext,
  env: NodeJS.ProcessEnv,
): boolean {
  return (
    rpcName === LOCAL_PLATFORM_COMPANY_CONTEXT_RPC &&
    context.role === "authenticated" &&
    context.isSuperAdmin === true &&
    isLocalPlatformCompanyContextRuntime(env)
  );
}

export function assertRpcCompanyScope(
  args: Record<string, unknown>,
  context: TenantQueryContext | null,
  rpcName?: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!context || context.role === "service_role") return;
  const requested = args.p_company_id ?? args.company_id;
  if (typeof requested !== "string" || !requested) return;
  if (allowsLocalPlatformCompanyContextOpen(rpcName, context, env)) return;
  if (!context.companyId || requested !== context.companyId) {
    throw new Error("cross_company_access_denied");
  }
}
