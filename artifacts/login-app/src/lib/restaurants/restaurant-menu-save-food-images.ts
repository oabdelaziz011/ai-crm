import { uploadCompanyBrandAsset } from "@/lib/company-workspace/services/company-brand-upload";
import { supabase } from "@/lib/supabase";
import type { RestaurantMenuCategoryRow, RestaurantMenuItem } from "@/lib/restaurants/restaurant-menu";
import {
  isGeneratedMenuPlaceholderUrl,
  loadRestaurantMenuFoodImage,
  restaurantMenuFoodImageFile,
} from "@/lib/restaurants/restaurant-menu-auto-image";

export function restaurantMenuItemNeedsFoodImage(
  item: Pick<RestaurantMenuItem, "name" | "imageUrls"> & { imageCleared?: boolean },
): boolean {
  if (item.imageCleared) return false;
  return item.imageUrls.length === 0 || isGeneratedMenuPlaceholderUrl(item.imageUrls[0], item.name);
}

export function restaurantMenuImageUrlLoads(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(true);
    image.onerror = () => resolve(false);
    image.src = url;
  });
}

/** Regenerates and stores photos for published items whose saved files no longer load. */
export async function repairRestaurantPublishedFoodImages(input: {
  companyId: string;
  items: Array<Pick<RestaurantMenuItem, "id" | "name" | "categoryId" | "imageUrls">>;
  categories: Array<Pick<RestaurantMenuCategoryRow, "id" | "name">>;
}): Promise<number> {
  let repaired = 0;
  for (const item of input.items) {
    const currentUrl = item.imageUrls[0] ?? "";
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
  const missing = input.items.filter(restaurantMenuItemNeedsFoodImage);
  for (const item of missing) {
    const categoryName = input.categories.find((category) => category.id === item.categoryId)?.name ?? "";
    const dataUrl = await loadRestaurantMenuFoodImage(input.companyId, item.name, categoryName, item.id);
    const publicUrl = await uploadRestaurantMenuFoodImage(input.companyId, dataUrl, item.name, item.id);
    const { error } = await supabase.rpc("restaurant_menu_item_image_save", {
      p_product_id: item.id,
      p_image_urls: [publicUrl],
    });
    if (error) throw new Error(error.message);
  }
  return missing.length;
}
