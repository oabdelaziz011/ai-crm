import { platformAiRestaurantMenuItemImage } from "@/lib/platform-ai/platform-ai-api-client";

const cache = new Map<string, string>();
const pending = new Map<string, Promise<string>>();
const queue: Array<() => void> = [];
let active = 0;
const MAX_CONCURRENT = 2;

function cacheKey(companyId: string, name: string, category: string, productId = ""): string {
  return `${companyId}|${productId.trim()}|${name.trim()}|${category.trim()}`;
}

function safeImageName(name: string): string {
  return name.trim().replace(/[^\w\u0600-\u06FF-]+/g, "-").slice(0, 40) || "menu-item";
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

export function peekRestaurantMenuFoodImage(
  companyId: string,
  name: string,
  category: string,
  productId = "",
): string | null {
  return cache.get(cacheKey(companyId, name, category, productId)) ?? null;
}

export async function loadRestaurantMenuFoodImage(
  companyId: string,
  name: string,
  category: string,
  productId = "",
): Promise<string> {
  const key = cacheKey(companyId, name, category, productId);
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

export function isGeneratedMenuPlaceholderUrl(
  url: string | null | undefined,
  name: string,
  productId = "",
): boolean {
  if (!url) return false;
  if (url.startsWith("data:image/svg")) return true;
  const safeName = safeImageName(name);
  try {
    const file = decodeURIComponent(new URL(url, "http://localhost").pathname.split("/").pop() ?? "");
    if (file === `${safeName}.png`) return true;
    return Boolean(productId) && file === `${productId}-${safeName}.png`;
  } catch {
    return false;
  }
}

export async function restaurantMenuFoodImageFile(dataUrl: string, name: string, productId = ""): Promise<File> {
  const response = await fetch(dataUrl);
  const blob = await response.blob();
  const safeName = safeImageName(name);
  const extension = blob.type === "image/jpeg" ? "jpg" : blob.type === "image/webp" ? "webp" : "png";
  const prefix = productId.trim() ? `${productId.trim()}-` : "";
  return new File([blob], `${prefix}${safeName}.${extension}`, { type: blob.type || "image/png" });
}
