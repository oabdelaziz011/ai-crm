import { createHmac, timingSafeEqual } from "node:crypto";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

export const STORAGE_BUCKETS = [
  "avatars",
  "customer-avatars",
  "company-branding",
  "conversation-attachments",
  "entity-files",
  "invoices",
  "valueor-abandon-eval",
  "valueor-cutover-review",
  "valueor-cutover-smoke",
  "valueor-readiness-audit",
] as const;

export type StorageBucket = (typeof STORAGE_BUCKETS)[number];

function assertBucket(bucket: string): asserts bucket is StorageBucket {
  if (!STORAGE_BUCKETS.includes(bucket as StorageBucket)) {
    throw new Error("unknown_storage_bucket");
  }
}

function resolveObjectPath(root: string, bucket: string, objectPath: string): string {
  assertBucket(bucket);
  const normalized = objectPath.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized || normalized.includes("..") || path.isAbsolute(normalized)) {
    throw new Error("invalid_storage_path");
  }
  const resolved = path.resolve(root, bucket, normalized);
  const bucketRoot = path.resolve(root, bucket);
  if (!resolved.startsWith(bucketRoot + path.sep) && resolved !== bucketRoot) {
    throw new Error("invalid_storage_path");
  }
  return resolved;
}

export async function putStorageObject(
  root: string,
  bucket: string,
  objectPath: string,
  bytes: Buffer,
): Promise<{ bucket: string; path: string; size: number }> {
  const target = resolveObjectPath(root, bucket, objectPath);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, bytes);
  return { bucket, path: objectPath.replace(/\\/g, "/"), size: bytes.length };
}

export async function getStorageObject(root: string, bucket: string, objectPath: string): Promise<Buffer> {
  return readFile(resolveObjectPath(root, bucket, objectPath));
}

export async function deleteStorageObject(root: string, bucket: string, objectPath: string): Promise<void> {
  await rm(resolveObjectPath(root, bucket, objectPath), { force: true });
}

export type StorageListEntry = {
  name: string;
  id: string;
  metadata: { size: number; mimetype: null };
};

export async function listStorageObjects(
  root: string,
  bucket: string,
  prefix: string,
): Promise<StorageListEntry[]> {
  const normalized = prefix.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/, "");
  const directory = resolveObjectPath(root, bucket, normalized);
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
  const listed: StorageListEntry[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const objectPath = `${normalized}/${entry.name}`;
    const info = await stat(resolveObjectPath(root, bucket, objectPath));
    listed.push({
      name: entry.name,
      id: objectPath,
      metadata: { size: info.size, mimetype: null },
    });
  }
  return listed.sort((left, right) => left.name.localeCompare(right.name));
}

export function signStorageUrl(
  secret: string,
  input: { bucket: string; path: string; expiresAt: number },
): string {
  assertBucket(input.bucket);
  const payload = `${input.bucket}\n${input.path}\n${input.expiresAt}`;
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

export function verifyStorageUrl(
  secret: string,
  input: { bucket: string; path: string; expiresAt: number; signature: string },
): boolean {
  if (input.expiresAt <= Math.floor(Date.now() / 1000)) return false;
  const expected = signStorageUrl(secret, input);
  const left = Buffer.from(input.signature);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}
