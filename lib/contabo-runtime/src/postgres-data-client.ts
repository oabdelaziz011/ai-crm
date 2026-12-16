import {
  executeDataQuery,
  executeRpc,
  type SqlPool,
} from "./data-executor.js";
import {
  deleteStorageObject,
  getStorageObject,
  listStorageObjects,
  putStorageObject,
  signStorageUrl,
  STORAGE_BUCKETS,
} from "./filesystem-storage.js";
import { assertStorageAccess } from "./storage-access.js";
import type { DataQueryRequest } from "./query-builder.js";
import type { TenantQueryContext } from "./tenant-context.js";

type QueryResult = { data: unknown; error: { message: string } | null; count: number | null };

class QueryBuilder implements PromiseLike<QueryResult> {
  private request: DataQueryRequest;
  private singleMode: "many" | "single" | "maybe" = "many";

  constructor(
    table: string,
    private readonly pool: SqlPool,
    private readonly context: TenantQueryContext | null,
  ) {
    this.request = { table, action: "select", columns: "*" };
  }

  select(columns = "*", options?: { count?: "exact"; head?: boolean }) {
    this.request.columns = columns;
    this.request.count = options?.count;
    this.request.head = options?.head;
    return this;
  }

  insert(values: Record<string, unknown> | Array<Record<string, unknown>>) {
    this.request.action = "insert";
    this.request.values = values;
    return this;
  }

  update(values: Record<string, unknown>) {
    this.request.action = "update";
    this.request.values = values;
    return this;
  }

  upsert(values: Record<string, unknown> | Array<Record<string, unknown>>, options?: { onConflict?: string }) {
    this.request.action = "upsert";
    this.request.values = values;
    this.request.onConflict = options?.onConflict;
    return this;
  }

  delete() {
    this.request.action = "delete";
    return this;
  }

  eq(column: string, value: unknown) { return this.addFilter("eq", column, value); }
  neq(column: string, value: unknown) { return this.addFilter("neq", column, value); }
  gt(column: string, value: unknown) { return this.addFilter("gt", column, value); }
  gte(column: string, value: unknown) { return this.addFilter("gte", column, value); }
  lt(column: string, value: unknown) { return this.addFilter("lt", column, value); }
  lte(column: string, value: unknown) { return this.addFilter("lte", column, value); }
  like(column: string, value: unknown) { return this.addFilter("like", column, value); }
  ilike(column: string, value: unknown) { return this.addFilter("ilike", column, value); }
  in(column: string, value: unknown[]) { return this.addFilter("in", column, value); }
  is(column: string, value: unknown) { return this.addFilter("is", column, value); }
  contains(column: string, value: unknown) { return this.addFilter("contains", column, value); }
  not(column: string, operator: string, value: unknown) {
    if (operator === "is") return this.addFilter("not_is", column, value);
    if (operator === "eq") return this.addFilter("not_eq", column, value);
    throw new Error("unsupported_not_operator");
  }
  filter(column: string, operator: string, value: unknown) {
    const mapped = operator === "cs" ? "contains" : operator;
    const allowed = new Set(["eq", "neq", "gt", "gte", "lt", "lte", "like", "ilike", "in", "is", "contains", "not_eq", "not_is"]);
    if (!allowed.has(mapped)) throw new Error("unsupported_filter_operator");
    return this.addFilter(mapped as NonNullable<DataQueryRequest["filters"]>[number]["op"], column, value);
  }

  or(expression: string) {
    this.request.or = expression;
    return this;
  }

  match(values: Record<string, unknown>) {
    for (const [column, value] of Object.entries(values)) this.eq(column, value);
    return this;
  }

  order(column: string, options?: { ascending?: boolean }) {
    this.request.order = [...(this.request.order ?? []), { column, ascending: options?.ascending !== false }];
    return this;
  }

  limit(count: number) {
    this.request.limit = count;
    return this;
  }

  range(from: number, to: number) {
    this.request.offset = from;
    this.request.limit = to - from + 1;
    return this;
  }

  single() {
    this.singleMode = "single";
    return this;
  }

  maybeSingle() {
    this.singleMode = "maybe";
    return this;
  }

  private addFilter(op: NonNullable<DataQueryRequest["filters"]>[number]["op"], column: string, value: unknown) {
    this.request.filters = [...(this.request.filters ?? []), { op, column, value }];
    return this;
  }

  then<TResult1 = QueryResult, TResult2 = never>(
    onfulfilled?: ((value: QueryResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ) {
    return this.execute().then(onfulfilled, onrejected);
  }

  private async execute(): Promise<QueryResult> {
    const result = await executeDataQuery(this.pool, this.request, this.context);
    if (result.error) return result;
    if (this.request.head || this.singleMode === "many") return result;
    const rows = Array.isArray(result.data) ? result.data : [];
    if (rows.length === 1) return { data: rows[0], error: null, count: result.count };
    if (this.singleMode === "maybe" && rows.length === 0) return { data: null, error: null, count: result.count };
    return { data: null, error: { message: "JSON object requested, multiple (or no) rows returned" }, count: result.count };
  }
}

function storageRoot(): string {
  return process.env.VALUEOR_FILE_STORAGE_ROOT?.trim() || "/var/lib/valueor/storage";
}

function storageApi(context: TenantQueryContext | null) {
  return {
    from(bucket: string) {
      return {
        async upload(objectPath: string, content: Buffer | Uint8Array | ArrayBuffer) {
          try {
            if (!context) throw new Error("storage_auth_required");
            assertStorageAccess({
              bucket,
              objectPath,
              userId: context.userId,
              companyId: context.companyId,
              isSuperAdmin: context.isSuperAdmin || context.role === "service_role",
            });
            const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content as ArrayBuffer);
            const stored = await putStorageObject(storageRoot(), bucket, objectPath, bytes);
            return { data: stored, error: null };
          } catch (error) {
            return { data: null, error: { message: error instanceof Error ? error.message : "storage_failed" } };
          }
        },
        async download(objectPath: string) {
          try {
            if (!context) throw new Error("storage_auth_required");
            assertStorageAccess({
              bucket,
              objectPath,
              userId: context.userId,
              companyId: context.companyId,
              isSuperAdmin: context.isSuperAdmin || context.role === "service_role",
            });
            const bytes = await getStorageObject(storageRoot(), bucket, objectPath);
            return { data: bytes, error: null };
          } catch (error) {
            return { data: null, error: { message: error instanceof Error ? error.message : "not_found" } };
          }
        },
        async remove(paths: string[]) {
          try {
            for (const objectPath of paths) {
              if (!context) throw new Error("storage_auth_required");
              assertStorageAccess({
                bucket,
                objectPath,
                userId: context.userId,
                companyId: context.companyId,
                isSuperAdmin: context.isSuperAdmin || context.role === "service_role",
              });
              await deleteStorageObject(storageRoot(), bucket, objectPath);
            }
            return { data: paths, error: null };
          } catch (error) {
            return { data: null, error: { message: error instanceof Error ? error.message : "storage_failed" } };
          }
        },
        async createSignedUrl(objectPath: string, expiresIn: number) {
          try {
            if (!context) throw new Error("storage_auth_required");
            assertStorageAccess({
              bucket,
              objectPath,
              userId: context.userId,
              companyId: context.companyId,
              isSuperAdmin: context.isSuperAdmin || context.role === "service_role",
            });
            const expiresAt = Math.floor(Date.now() / 1000) + Math.max(30, expiresIn);
            const secret = process.env.FIRST_PARTY_AUTH_SECRET ?? "";
            const signature = signStorageUrl(secret, { bucket, path: objectPath, expiresAt });
            const origin = (process.env.VITE_API_SERVER_URL ?? process.env.API_PUBLIC_ORIGIN ?? "").replace(/\/$/, "");
            const signedUrl = `${origin}/api/storage/object/${encodeURIComponent(bucket)}/${objectPath.split("/").map(encodeURIComponent).join("/")}?expiresAt=${expiresAt}&signature=${encodeURIComponent(signature)}`;
            return { data: { signedUrl }, error: null };
          } catch (error) {
            return { data: null, error: { message: error instanceof Error ? error.message : "storage_failed" } };
          }
        },
        getPublicUrl(objectPath: string) {
          const origin = (process.env.VITE_API_SERVER_URL ?? process.env.API_PUBLIC_ORIGIN ?? "").replace(/\/$/, "");
          return {
            data: {
              publicUrl: `${origin}/api/storage/object/${encodeURIComponent(bucket)}/${objectPath.split("/").map(encodeURIComponent).join("/")}`,
            },
          };
        },
        async list(prefix = "") {
          try {
            if (!context) throw new Error("storage_auth_required");
            const folder = String(prefix ?? "").replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
            assertStorageAccess({
              bucket,
              objectPath: folder,
              userId: context.userId,
              companyId: context.companyId,
              isSuperAdmin: context.isSuperAdmin || context.role === "service_role",
            });
            const data = await listStorageObjects(storageRoot(), bucket, folder);
            return { data, error: null };
          } catch (error) {
            return { data: [], error: { message: error instanceof Error ? error.message : "storage_failed" } };
          }
        },
      };
    },
    async listBuckets() {
      return { data: STORAGE_BUCKETS.map((name) => ({ name })), error: null };
    },
  };
}

export function createPostgresDataClient(pool: SqlPool, context: TenantQueryContext | null) {
  return {
    from(table: string) {
      return new QueryBuilder(table, pool, context);
    },
    async rpc(name: string, args: Record<string, unknown> = {}) {
      return executeRpc(pool, name, args, context);
    },
    storage: storageApi(context),
  };
}

export function serviceTenantContext(): TenantQueryContext {
  return {
    userId: "00000000-0000-4000-8000-000000000000",
    role: "service_role",
    companyId: null,
    isSuperAdmin: true,
  };
}
