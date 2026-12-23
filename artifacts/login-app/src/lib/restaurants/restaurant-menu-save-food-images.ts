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

export function isStoredRestaurantMenuImageUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return url.includes("/api/storage/object/company-branding/")
    || url.includes("/storage/v1/object/public/company-branding/");
}

export async function uploadRestaurantMenuFoodImage(companyId: string, dataUrl: string, name: string): Promise<string> {
  const file = await restaurantMenuFoodImageFile(dataUrl, name);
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
    const dataUrl = await loadRestaurantMenuFoodImage(input.companyId, item.name, categoryName);
    const publicUrl = await uploadRestaurantMenuFoodImage(input.companyId, dataUrl, item.name);
    const { error } = await supabase.rpc("restaurant_menu_item_save", {
      p_product_id: item.id,
      p_menu_version_id: input.draftId,
      p_category_id: item.categoryId,
      p_name: item.name,
      p_description: item.description,
      p_base_price: item.basePrice,
      p_currency: item.currency,
      p_image_urls: [publicUrl],
      p_is_active: null,
      p_sort_order: item.sortOrder,
      p_source_language: item.sourceLanguage,
      p_is_published: item.isPublished,
    });
    if (error) throw new Error(error.message);
  }
  return missing.length;
}
