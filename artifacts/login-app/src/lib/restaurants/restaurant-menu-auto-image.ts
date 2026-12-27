import { platformAiRestaurantMenuItemImage } from "@/lib/platform-ai/platform-ai-api-client";

const cache = new Map<string, string>();
const pending = new Map<string, Promise<string>>();
const queue: Array<() => void> = [];
let active = 0;
const MAX_CONCURRENT = 2;

function cacheKey(companyId: string, name: string, category: string): string {
  return `${companyId}|${name.trim()}|${category.trim()}`;
}

function pump(): void {
  while (active < MAX_CONCURRENT && queue.length > 0) {
    const next = queue.shift();
    if (!next) return;
    active += 1;
    next();
  }
}

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    queue.push(() => {
      task().then(resolve, reject).finally(() => {
        active -= 1;
        pump();
      });
    });
    pump();
  });
}

export function peekRestaurantMenuFoodImage(companyId: string, name: string, category: string): string | null {
  return cache.get(cacheKey(companyId, name, category)) ?? null;
}

export async function loadRestaurantMenuFoodImage(companyId: string, name: string, category: string): Promise<string> {
  const key = cacheKey(companyId, name, category);
  const cached = cache.get(key);
  if (cached) return cached;
  const existing = pending.get(key);
  if (existing) return existing;

  const request = enqueue(async () => {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const result = await platformAiRestaurantMenuItemImage({
          companyId,
          name: name.trim(),
          category: category.trim(),
        });
        if (!result.imageBase64 || !result.mimeType.startsWith("image/")) {
          throw new Error("image_render_failed");
        }
        const dataUrl = `data:${result.mimeType};base64,${result.imageBase64}`;
        cache.set(key, dataUrl);
        return dataUrl;
      } catch (error) {
        lastError = error;
        const message = error instanceof Error ? error.message : "";
        const retryable = /Failed to fetch|timed out|provider_unavailable|PROVIDER_UNAVAILABLE|rate_limit|429|Too Many/i.test(message);
        if (!retryable || attempt === 4) break;
        await new Promise((resolve) => setTimeout(resolve, 4000 * (attempt + 1)));
      }
    }
    throw lastError instanceof Error ? lastError : new Error("image_render_failed");
  }).finally(() => {
    pending.delete(key);
  });

  pending.set(key, request);
  return request;
}

export function isGeneratedMenuPlaceholderUrl(url: string | null | undefined, name: string): boolean {
  if (!url) return false;
  if (url.startsWith("data:image/svg")) return true;
  const safeName = name.trim().replace(/[^\w\u0600-\u06FF-]+/g, "-").slice(0, 40) || "menu-item";
  try {
    const file = decodeURIComponent(new URL(url, "http://localhost").pathname.split("/").pop() ?? "");
    return file === `${safeName}.png`;
  } catch {
    return false;
  }
}

export async function restaurantMenuFoodImageFile(dataUrl: string, name: string): Promise<File> {
  const response = await fetch(dataUrl);
  const blob = await response.blob();
  const safeName = name.trim().replace(/[^\w\u0600-\u06FF-]+/g, "-").slice(0, 40) || "menu-item";
  const extension = blob.type === "image/jpeg" ? "jpg" : blob.type === "image/webp" ? "webp" : "png";
  return new File([blob], `${safeName}.${extension}`, { type: blob.type || "image/png" });
}
