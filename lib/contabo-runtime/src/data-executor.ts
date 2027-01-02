import { assertIdentifier, compileDataQuery, compileRpc, parseSelect, type DataQueryRequest } from "./query-builder.js";
import { tenantContextSql, type TenantQueryContext } from "./tenant-context.js";
import {
  assertRpcCompanyScope,
  isLocalPlatformCompanyContextRuntime,
  scopeTenantDataQuery,
} from "./tenant-scope.js";
import type { SqlClient } from "./postgres-auth-store.js";

const PUBLIC_RPCS = new Set([
  "resolve_public_company_host",
  "website_public_resolve",
  "website_public_commerce_access",
  "website_public_products",
  "website_company_currency",
  "website_public_shop_zones",
  "website_public_shop_order",
  "website_public_shop_checkout",
  "website_public_payment_options",
  // Country catalog only. These RPCs return no merchant credentials.
  "company_payment_providers_for_country",
  "company_payment_recommend_for_country",
  // Published menu and token-gated order status only. Checkout session RPCs stay off this list.
  "website_public_restaurant_menu",
  "website_public_restaurant_order_track",
  "website_public_submit_contact",
  "website_booking_catalog",
  "website_service_pricing",
  "website_slug_available",
  "portal_start_auth_challenge",
  "portal_verify_auth_challenge",
  "portal_resolve_customer_by_phone",
  "portal_upsert_customer",
  "portal_consume_check_in_token",
  "portal_create_check_in_token",
  "portal_get_document_signed_url",
]);

export function isPublicRpc(name: string): boolean {
  return PUBLIC_RPCS.has(name);
}

export type SqlPool = {
  connect(): Promise<SqlClient & { release(): void }>;
};

function asTextArray(value: unknown): string[] | null {
  if (value == null) return null;
  if (Array.isArray(value)) return value.map((item) => (item == null ? "" : String(item)));
  if (typeof value === "string" && value.startsWith("{") && value.endsWith("}")) {
    const inner = value.slice(1, -1);
    if (!inner) return [];
    return inner.split(",");
  }
  return null;
}

function rpcInputParameters(row: Record<string, unknown>): Array<{ name: string | null; type: string }> {
  const types = asTextArray(row.input_types) ?? [];
  const names = asTextArray(row.proargnames) ?? [];
  const modes = asTextArray(row.proargmodes);
  if (!modes) {
    return types.map((type, index) => ({ name: names[index] || null, type }));
  }
  const inputs: Array<{ name: string | null; type: string }> = [];
  let typeIndex = 0;
  for (let index = 0; index < modes.length; index += 1) {
    const mode = modes[index];
    if (mode === "i" || mode === "b" || mode === "v") {
      inputs.push({ name: names[index] || null, type: types[typeIndex] ?? "" });
      typeIndex += 1;
    }
  }
  return inputs;
}

/** Resolve public RPC input types before SET ROLE so json/jsonb arrays can be bound correctly. */
export async function loadRpcArgumentTypes(
  client: SqlClient,
  name: string,
  argNames: string[],
): Promise<Record<string, string>> {
  const result = await client.query(
    `select
        p.proargnames,
        p.proargmodes,
        coalesce(
          (
            select array_agg(pg_catalog.format_type(t.oid, null) order by t.ord)
            from unnest(coalesce(p.proargtypes::oid[], '{}'::oid[])) with ordinality as t(oid, ord)
          ),
          '{}'::text[]
        ) as input_types
       from pg_catalog.pg_proc p
       join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public'
        and p.proname = $1
        and p.prokind = 'f'`,
    [name],
  );
  const candidates = result.rows
    .map((row) => rpcInputParameters(row))
    .filter((inputs) => {
      const names = new Set(inputs.map((input) => input.name).filter(Boolean));
      return argNames.every((argName) => names.has(argName));
    })
    .sort((left, right) => (left.length - argNames.length) - (right.length - argNames.length));
  const chosen = candidates[0];
  if (!chosen) return {};
  const types: Record<string, string> = {};
  for (const input of chosen) {
    if (input.name) types[input.name] = input.type;
  }
  return types;
}

async function withTenant<T>(
  pool: SqlPool,
  context: TenantQueryContext | null,
  run: (client: SqlClient) => Promise<T>,
  prepare?: (client: SqlClient) => Promise<void>,
): Promise<T> {
  const client = await pool.connect();
  await client.query("begin");
  try {
    if (prepare) await prepare(client);
    if (context) {
      const role = context.role === "service_role" ? "service_role" : "authenticated";
      await client.query(`set local role ${role}`);
      const settings = tenantContextSql(context);
      await client.query(settings.sql, settings.values);
    } else {
      await client.query("set local role anon");
    }
    const result = await run(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback");
    throw error;
  } finally {
    client.release();
  }
}

async function assertLocalOpenCompanyIsActive(
  client: SqlClient,
  args: Record<string, unknown>,
  context: TenantQueryContext | null,
): Promise<void> {
  if (!context || context.role !== "authenticated" || context.isSuperAdmin !== true) return;
  if (!isLocalPlatformCompanyContextRuntime()) return;
  const companyId = typeof args.p_company_id === "string" ? args.p_company_id.trim() : "";
  if (!companyId) throw new Error("company_not_found");
  const result = await client.query(
    `select status, approval_status
       from public.companies
      where id = $1
      limit 1`,
    [companyId],
  );
  const row = result.rows[0] as { status?: string | null; approval_status?: string | null } | undefined;
  if (!row) throw new Error("company_not_found");
  if (String(row.status ?? "") !== "Active" || String(row.approval_status ?? "") === "rejected") {
    throw new Error("company_unavailable");
  }
}

function unwrapRpcRows(rows: Array<Record<string, unknown>>): unknown {
  if (rows.length === 0) return null;
  const keys = Object.keys(rows[0] ?? {});
  if (rows.length === 1) {
    if (keys.length === 1) return rows[0]?.[keys[0] ?? ""] ?? null;
    return rows[0];
  }
  if (keys.length === 1) return rows.map((row) => row[keys[0] ?? ""]);
  return rows;
}

function singularStem(name: string): string {
  if (name.endsWith("ies") && name.length > 3) return `${name.slice(0, -3)}y`;
  if (name.endsWith("ches") || name.endsWith("shes") || name.endsWith("xes") || name.endsWith("zes")) {
    return name.slice(0, -2);
  }
  if (name.endsWith("s") && !name.endsWith("ss")) return name.slice(0, -1);
  return name;
}

function singularForeignKey(relation: string): string {
  return `${singularStem(relation)}_id`;
}

/** Resolve the parent-row FK used to load an embedded relation. */
export function resolveEmbedForeignKey(
  row: Record<string, unknown> | undefined,
  embed: { relation: string; foreignKey: string | null },
): string {
  if (embed.foreignKey && (!row || embed.foreignKey in row)) return embed.foreignKey;
  const guessed = singularForeignKey(embed.relation);
  if (row && guessed in row) return guessed;
  // company_channels.channel_id references communication_channels.id.
  // Callers often omit channel_id from the select list; the parent fetch must still resolve it.
  if (embed.relation === "communication_channels") return "channel_id";
  // ai_provider_connections.provider_id references ai_provider_definitions.id
  if (embed.relation === "ai_provider_definitions" && row && "provider_id" in row) return "provider_id";
  // Table names do not always match the foreign-key stem used by scheduling joins.
  if (embed.relation === "branches" && row && "branch_id" in row) return "branch_id";
  if (embed.relation === "scheduling_services" && row && "service_id" in row) return "service_id";
  if (embed.relation === "scheduling_resources" && row && "resource_id" in row) return "resource_id";
  if (embed.foreignKey) return embed.foreignKey;
  if (row && `${embed.relation}_id` in row) return `${embed.relation}_id`;
  return guessed;
}

/** Child column that points back at the parent row when the parent does not store the relation id. */
export function resolveReverseEmbedForeignKey(
  parentTable: string,
  row: Record<string, unknown> | undefined,
  embed: { relation: string; foreignKey: string | null },
): string | null {
  if (!row || !("id" in row)) return null;
  const belongsTo = resolveEmbedForeignKey(row, embed);
  if (belongsTo in row) return null;
  if (embed.foreignKey && !(embed.foreignKey in row)) return embed.foreignKey;
  return `${singularStem(parentTable)}_id`;
}

function embedColumnsWithForeignKey(columns: string, foreignKey: string): string {
  if (columns.trim() === "*") return "*";
  const selected = columns.split(",").map((column) => column.trim()).filter(Boolean);
  if (selected.includes(foreignKey)) return columns;
  return `${columns}, ${foreignKey}`;
}

async function loadTableColumnTypes(client: SqlClient, table: string): Promise<Record<string, string>> {
  const result = await client.query(
    `select column_name, udt_name
       from information_schema.columns
      where table_schema = 'public'
        and table_name = $1`,
    [table],
  );
  const types: Record<string, string> = {};
  for (const row of result.rows) {
    const name = String(row.column_name ?? "");
    const udt = String(row.udt_name ?? "");
    if (name) types[name] = udt;
  }
  return types;
}

function requestFiltersCompany(request: DataQueryRequest): boolean {
  return (request.filters ?? []).some((filter) => filter.column === "company_id");
}

function requestValuesHaveCompany(request: DataQueryRequest): boolean {
  const rows = Array.isArray(request.values) ? request.values : request.values ? [request.values] : [];
  return rows.some((row) => typeof row.company_id === "string");
}

/** Child tables such as conversation_messages have no company_id. Keep tenant RLS, skip the missing column. */
function omitMissingCompanyScope(
  original: DataQueryRequest,
  scoped: DataQueryRequest,
  columnTypes: Record<string, string>,
): DataQueryRequest {
  if (columnTypes.company_id) return scoped;

  const filters = requestFiltersCompany(original)
    ? scoped.filters
    : (scoped.filters ?? []).filter((filter) => filter.column !== "company_id");

  if (scoped.action !== "insert" && scoped.action !== "upsert") {
    return { ...scoped, filters };
  }

  if (requestValuesHaveCompany(original)) {
    return { ...scoped, filters };
  }

  const strip = (row: Record<string, unknown>) => {
    const next = { ...row };
    delete next.company_id;
    return next;
  };
  const values = Array.isArray(scoped.values)
    ? scoped.values.map(strip)
    : scoped.values
      ? strip(scoped.values)
      : scoped.values;
  return { ...scoped, filters, values };
}

async function childHasColumn(client: SqlClient, table: string, column: string): Promise<boolean> {
  const result = await client.query(
    `select 1
       from information_schema.columns
      where table_schema = 'public'
        and table_name = $1
        and column_name = $2
      limit 1`,
    [table, column],
  );
  return result.rows.length > 0;
}

async function attachEmbeds(
  client: SqlClient,
  rows: Array<Record<string, unknown>>,
  embeds: ReturnType<typeof compileDataQuery>["embeds"],
  parentTable: string,
): Promise<Array<Record<string, unknown>>> {
  if (rows.length === 0 || embeds.length === 0) return rows;
  const next = rows.map((row) => ({ ...row }));
  for (const embed of embeds) {
    const attach = (row: Record<string, unknown>, value: unknown) => {
      row[embed.relation] = value;
      if (embed.alias) row[embed.alias] = value;
    };
    const reverseKey = resolveReverseEmbedForeignKey(parentTable, next[0], embed);
    if (reverseKey && (await childHasColumn(client, embed.relation, reverseKey))) {
      const parentIds = [...new Set(next.map((row) => row.id).filter((value) => value != null))];
      if (parentIds.length === 0) {
        for (const row of next) attach(row, []);
        continue;
      }
      const compiled = compileDataQuery({
        table: embed.relation,
        action: "select",
        columns: embedColumnsWithForeignKey(embed.columns, reverseKey),
        filters: [{ op: "in", column: reverseKey, value: parentIds }],
      });
      const related = await client.query(compiled.sql, compiled.values);
      const grouped = new Map<string, Array<Record<string, unknown>>>();
      for (const relatedRow of related.rows) {
        const key = String(relatedRow[reverseKey] ?? "");
        const bucket = grouped.get(key) ?? [];
        bucket.push(relatedRow);
        grouped.set(key, bucket);
      }
      for (const row of next) {
        attach(row, grouped.get(String(row.id ?? "")) ?? []);
      }
      continue;
    }

    const foreignKey = resolveEmbedForeignKey(next[0], embed);
    const ids = [...new Set(next.map((row) => row[foreignKey]).filter((value) => value != null))];
    if (ids.length === 0) {
      for (const row of next) attach(row, null);
      continue;
    }
    const compiled = compileDataQuery({
      table: embed.relation,
      action: "select",
      columns: embedColumnsWithForeignKey(embed.columns, "id"),
      filters: [{ op: "in", column: "id", value: ids }],
    });
    const related = await client.query(compiled.sql, compiled.values);
    const byId = new Map(related.rows.map((row) => [String(row.id), row]));
    for (const row of next) {
      attach(row, byId.get(String(row[foreignKey] ?? "")) ?? null);
    }
  }
  return embedInnerFilter(next, embeds);
}

/** Parent selects that embed relations must load id and belongs-to keys even when callers omit them. */
export function expandParentSelectForEmbeds(request: DataQueryRequest, embeds: CompiledEmbed[]): DataQueryRequest {
  if (embeds.length === 0) return request;
  const parsed = parseSelect(request.columns);
  if (parsed.columns.includes("*")) return request;
  return { ...request, columns: "*" };
}

type CompiledEmbed = ReturnType<typeof compileDataQuery>["embeds"][number];

/** Restore the caller-facing column list after an internal parent select expansion. */
export function projectEmbeddedSelect(
  rows: Array<Record<string, unknown>>,
  columns: string | undefined,
  embeds: CompiledEmbed[],
): Array<Record<string, unknown>> {
  const parsed = parseSelect(columns);
  if (parsed.columns.includes("*") || embeds.length === 0) return rows;
  const keep = new Set(parsed.columns);
  for (const embed of embeds) {
    keep.add(embed.relation);
    if (embed.alias) keep.add(embed.alias);
  }
  return rows.map((row) => {
    const projected: Record<string, unknown> = {};
    for (const key of keep) {
      if (key in row) projected[key] = row[key];
    }
    return projected;
  });
}

function embedInnerFilter(
  rows: Array<Record<string, unknown>>,
  embeds: ReturnType<typeof compileDataQuery>["embeds"],
): Array<Record<string, unknown>> {
  return rows.filter((row) =>
    embeds.every((embed) => {
      if (!embed.inner) return true;
      const value = row[embed.relation];
      if (Array.isArray(value)) return value.length > 0;
      return value != null;
    }),
  );
}

export async function executeDataQuery(
  pool: SqlPool,
  request: DataQueryRequest,
  context: TenantQueryContext | null,
): Promise<{ data: unknown; error: { message: string } | null; count: number | null }> {
  try {
    const scopedRequest = scopeTenantDataQuery(request, context);
    const rows = await withTenant(pool, context, async (client) => {
      const columnTypes = await loadTableColumnTypes(client, scopedRequest.table);
      const tenantRequest = omitMissingCompanyScope(request, scopedRequest, columnTypes);
      const compiledMeta = compileDataQuery(tenantRequest);
      const parentRequest = expandParentSelectForEmbeds(tenantRequest, compiledMeta.embeds);
      const compiled = compileDataQuery(
        parentRequest,
        parentRequest.action === "select" || parentRequest.action === "delete" ? {} : columnTypes,
      );
      const result = await client.query(compiled.sql, compiled.values);
      if (tenantRequest.count === "exact" && tenantRequest.head === true) return result.rows;
      const attached = await attachEmbeds(client, result.rows, compiledMeta.embeds, tenantRequest.table);
      const dataRows = projectEmbeddedSelect(attached, tenantRequest.columns, compiledMeta.embeds);
      if (tenantRequest.count !== "exact") return dataRows;
      const countQuery = compileDataQuery({ ...tenantRequest, head: true });
      const counted = await client.query(countQuery.sql, countQuery.values);
      return { dataRows, count: Number(counted.rows[0]?.count ?? 0) };
    });
    if (scopedRequest.count === "exact" && scopedRequest.head === true) {
      const count = Number((rows as Array<{ count?: number }>)[0]?.count ?? 0);
      return { data: null, error: null, count };
    }
    if (scopedRequest.count === "exact") {
      const counted = rows as { dataRows: Array<Record<string, unknown>>; count: number };
      return { data: counted.dataRows, error: null, count: counted.count };
    }
    return { data: rows, error: null, count: null };
  } catch (error) {
    return { data: null, error: { message: error instanceof Error ? error.message : "query_failed" }, count: null };
  }
}

export async function executeRpc(
  pool: SqlPool,
  name: string,
  args: Record<string, unknown>,
  context: TenantQueryContext | null,
): Promise<{ data: unknown; error: { message: string } | null }> {
  try {
    if (!context && !isPublicRpc(name)) {
      return { data: null, error: { message: "authentication_required" } };
    }
    const rpcName = assertIdentifier(name, "rpc");
    assertRpcCompanyScope(args, context, rpcName);
    const argNames = Object.keys(args).map((key) => assertIdentifier(key, "rpc_arg"));
    let argTypes: Record<string, string> = {};
    const result = await withTenant(
      pool,
      context,
      (client) => {
        const compiled = compileRpc(rpcName, args, argTypes);
        return client.query(compiled.sql, compiled.values);
      },
      async (client) => {
        argTypes = await loadRpcArgumentTypes(client, rpcName, argNames);
        if (rpcName === "open_platform_company_context") {
          await assertLocalOpenCompanyIsActive(client, args, context);
        }
      },
    );
    return { data: unwrapRpcRows(result.rows), error: null };
  } catch (error) {
    return { data: null, error: { message: error instanceof Error ? error.message : "rpc_failed" } };
  }
}
