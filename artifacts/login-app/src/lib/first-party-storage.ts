/** Browser storage endpoints for the first-party Contabo runtime. */

export function firstPartyBrowserEnabled(): boolean {
  return true;
}

export function firstPartyApiOrigin(): string {
  const viteEnv = (import.meta as { env?: Record<string, string | undefined> }).env;
  const fromVite = String(viteEnv?.VITE_API_SERVER_URL ?? "").trim();
  const fromProcess = typeof process !== "undefined" ? String(process.env.VITE_API_SERVER_URL ?? "").trim() : "";
  return (fromVite || fromProcess).replace(/\/$/, "");
}

export function storageObjectUploadUrl(bucket: string, storagePath: string, _legacyOrigin = ""): string {
  const encodedPath = storagePath.split("/").map(encodeURIComponent).join("/");
  const origin = firstPartyApiOrigin();
  if (!origin) throw new Error("API origin unavailable");
  return `${origin}/api/storage/object/${encodeURIComponent(bucket)}/${encodedPath}`;
}

export function firstPartyPublicObjectUrl(bucket: string, storagePath: string): string | null {
  const origin = firstPartyApiOrigin();
  if (!origin) return null;
  const encodedPath = storagePath.split("/").map(encodeURIComponent).join("/");
  return `${origin}/api/storage/object/${encodeURIComponent(bucket)}/${encodedPath}`;
}
