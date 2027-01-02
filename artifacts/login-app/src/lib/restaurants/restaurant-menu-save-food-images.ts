import { extractCompanyBrandStoragePath } from "@/lib/company-workspace/services/company-brand-upload";
import { uploadCompanyBrandAsset } from "@/lib/company-workspace/services/company-brand-upload";
import { firstPartyPublicObjectUrl } from "@/lib/first-party-storage";
import { supabase } from "@/lib/supabase";
import type { RestaurantMenuCategoryRow, RestaurantMenuItem } from "@/lib/restaurants/restaurant-menu";
import {
  isGeneratedMenuPlaceholderUrl,
  loadRestaurantMenuFoodImage,
  restaurantMenuFoodImageFile,
} from "@/lib/restaurants/restaurant-menu-auto-image";

const COMPANY_BRANDING_BUCKET = "company-branding";

/** Serve a stored branding image from the current API origin, including older localhost hosts. */
export function resolveRestaurantMenuStoredImageUrl(url: string | null | undefined): string | null {
  const value = url?.trim() ?? "";
  if (!value) return null;
  const storagePath = extractCompanyBrandStoragePath(value);
  if (!storagePath) return value;
  return firstPartyPublicObjectUrl(COMPANY_BRANDING_BUCKET, storagePath) ?? value;
}

export function restaurantMenuItemNeedsFoodImage(
  item: Pick<RestaurantMenuItem, "name" | "imageUrls"> & { id?: string; imageCleared?: boolean },
): boolean {
  if (item.imageCleared) return false;
  const stored = resolveRestaurantMenuStoredImageUrl(item.imageUrls[0]);
  return !stored || isGeneratedMenuPlaceholderUrl(stored, item.name, item.id);
}

export function restaurantMenuImageUrlLoads(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const image = new Image();
    const timer = window.setTimeout(() => resolve(false), 2500);
    image.onload = () => {
      window.clearTimeout(timer);
      resolve(true);
    };
    image.onerror = () => {
      window.clearTimeout(timer);
      resolve(false);
    };
    image.src = url;
  });
}

const persistedGeneratedImages = new Set<string>();

/** Stores a generated photo once so the next visit reuses the saved file. */
export async function persistGeneratedRestaurantMenuImage(input: {
  companyId: string;
  productId: string;
  name: string;
  dataUrl: string;
}): Promise<string | null> {
  const key = `${input.companyId}:${input.productId}`;
  if (!input.productId || persistedGeneratedImages.has(key)) return null;
  persistedGeneratedImages.add(key);
  try {
    const publicUrl = await uploadRestaurantMenuFoodImage(input.companyId, input.dataUrl, input.name, input.productId);
    const { error } = await supabase.rpc("restaurant_menu_item_image_save", {
      p_product_id: input.productId,
      p_image_urls: [publicUrl],
    });
    if (error) throw new Error(error.message);
    return publicUrl;
  } catch {
    persistedGeneratedImages.delete(key);
    return null;
  }
}

/** Regenerates and stores photos for published items whose saved files no longer load. */
export async function repairRestaurantPublishedFoodImages(input: {
  companyId: string;
  items: Array<Pick<RestaurantMenuItem, "id" | "name" | "categoryId" | "imageUrls">>;
  categories: Array<Pick<RestaurantMenuCategoryRow, "id" | "name">>;
}): Promise<number> {
  let repaired = 0;
  for (const item of input.items) {
    const currentUrl = resolveRestaurantMenuStoredImageUrl(item.imageUrls[0]) ?? "";
    const missing = !currentUrl || !(await restaurantMenuImageUrlLoads(currentUrl));
    if (!missing) continue;
    const categoryName = input.categories.find((category) => category.id === item.categoryId)?.name ?? "";
    const dataUrl = await loadRestaurantMenuFoodImage(input.companyId, item.name, categoryName, item.id);
    const publicUrl = await uploadRestaurantMenuFoodImage(input.companyId, dataUrl, item.name, item.id);
    const { error } = await supabase.rpc("restaurant_menu_item_image_save", {
      p_product_id: item.id,
      p_image_urls: [publicUrl],
    });
    if (error) continue;
    repaired += 1;
  }
  return repaired;
}

export function isStoredRestaurantMenuImageUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return url.includes("/api/storage/object/company-branding/")
    || url.includes("/storage/v1/object/public/company-branding/");
}

export async function uploadRestaurantMenuFoodImage(
  companyId: string,
  dataUrl: string,
  name: string,
  productId = "",
): Promise<string> {
  const file = await restaurantMenuFoodImageFile(dataUrl, name, productId);
  const uploaded = await uploadCompanyBrandAsset({ companyId, slot: "product-gallery", file });
  if (!uploaded.publicUrl) throw new Error("image_render_failed");
  return uploaded.publicUrl;
}

/** Generates a realistic food photo for each draft item that still has no real image, then stores it. */
export async function saveRestaurantMenuFoodImages(input: {
  companyId: string;
  draftId: string;
  items: RestaurantMenuItem[];
  categories: RestaurantMenuCategoryRow[];
}): Promise<number> {
  let saved = 0;
  for (const item of input.items) {
    if (item.imageCleared) continue;
    const stored = resolveRestaurantMenuStoredImageUrl(item.imageUrls[0]);
    const placeholder = isGeneratedMenuPlaceholderUrl(stored, item.name, item.id);
    if (stored && !placeholder && await restaurantMenuImageUrlLoads(stored)) continue;
    const categoryName = input.categories.find((category) => category.id === item.categoryId)?.name ?? "";
    const dataUrl = await loadRestaurantMenuFoodImage(input.companyId, item.name, categoryName, item.id);
    const publicUrl = await uploadRestaurantMenuFoodImage(input.companyId, dataUrl, item.name, item.id);
    const { error } = await supabase.rpc("restaurant_menu_item_image_save", {
      p_product_id: item.id,
      p_image_urls: [publicUrl],
    });
    if (error) throw new Error(error.message);
    saved += 1;
  }
  return saved;
}
