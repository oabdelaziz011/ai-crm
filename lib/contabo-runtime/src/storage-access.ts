import { STORAGE_BUCKETS } from "./filesystem-storage.js";

const COMPANY_PREFIX_BUCKETS = new Set([
  "customer-avatars",
  "company-branding",
  "conversation-attachments",
  "entity-files",
  "invoices",
]);

const INTERNAL_BUCKETS = new Set([
  "valueor-abandon-eval",
  "valueor-cutover-review",
  "valueor-cutover-smoke",
  "valueor-readiness-audit",
]);

export function assertStorageAccess(input: {
  bucket: string;
  objectPath: string;
  userId: string | null;
  companyId: string | null;
  isSuperAdmin: boolean;
}): void {
  if (!STORAGE_BUCKETS.includes(input.bucket as (typeof STORAGE_BUCKETS)[number])) {
    throw new Error("unknown_storage_bucket");
  }
  const path = input.objectPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!path || path.includes("..")) throw new Error("invalid_storage_path");
  if (input.isSuperAdmin) return;
  if (!input.userId) throw new Error("storage_auth_required");

  const firstSegment = path.split("/")[0] ?? "";
  if (input.bucket === "avatars") {
    if (firstSegment !== input.userId) throw new Error("storage_forbidden");
    return;
  }
  if (INTERNAL_BUCKETS.has(input.bucket)) {
    throw new Error("storage_forbidden");
  }
  if (COMPANY_PREFIX_BUCKETS.has(input.bucket)) {
    if (!input.companyId || firstSegment !== input.companyId) {
      throw new Error("storage_forbidden");
    }
    return;
  }
  throw new Error("storage_forbidden");
}
