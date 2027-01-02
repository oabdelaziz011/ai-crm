import { supabase } from "@/lib/supabase";
import type { RestaurantWebsiteOptionGroup } from "@/lib/website/restaurant-website-menu";

type GroupRow = {
  id: string;
  product_id: string;
  name: string;
  required?: boolean;
  min_select: number;
  max_select: number;
  sort_order: number;
};

type OptionRow = {
  id: string;
  group_id: string;
  name: string;
  price_delta?: number;
  price?: number;
  is_available: boolean;
  sort_order: number;
};

function sortGroups<T extends { sort_order: number; name: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));
}

/** Preview category names come from the category table. The catalog embed returns null for these rows. */
export async function loadPreviewProductCategories(companyId: string): Promise<Map<string, string>> {
  const { data, error } = await supabase.from("product_categories").select("id, name").eq("company_id", companyId);
  if (error) throw new Error(error.message);
  return new Map((data ?? []).flatMap((row) => {
    const id = String(row.id ?? "");
    const name = String(row.name ?? "").trim();
    return id && name ? [[id, name] as const] : [];
  }));
}

/** Keep a category on the surviving row when duplicate menu names disagree. */
export function preferWebsiteMenuCategories<T extends { name: string; categoryId: string | null }>(items: T[]): T[] {
  const categoryByName = new Map<string, string>();
  for (const item of items) {
    const key = item.name.trim().toLowerCase();
    if (key && item.categoryId && !categoryByName.has(key)) categoryByName.set(key, item.categoryId);
  }
  return items.map((item) => {
    if (item.categoryId) return item;
    const categoryId = categoryByName.get(item.name.trim().toLowerCase());
    return categoryId ? { ...item, categoryId } : item;
  });
}

/** Draft preview reads the same size and extra rows the point of sale uses. */
export async function loadPreviewRestaurantOptions(companyId: string): Promise<Map<string, { variants: RestaurantWebsiteOptionGroup[]; modifiers: RestaurantWebsiteOptionGroup[] }>> {
  const [variantGroups, variants, modifierGroups, modifiers] = await Promise.all([
    supabase.from("restaurant_variant_groups").select("id, product_id, name, required, min_select, max_select, sort_order").eq("company_id", companyId),
    supabase.from("restaurant_variants").select("id, group_id, name, price_delta, is_available, sort_order").eq("company_id", companyId).eq("is_available", true),
    supabase.from("restaurant_modifier_groups").select("id, product_id, name, min_select, max_select, sort_order").eq("company_id", companyId),
    supabase.from("restaurant_modifiers").select("id, group_id, name, price, is_available, sort_order").eq("company_id", companyId).eq("is_available", true),
  ]);
  const error = variantGroups.error || variants.error || modifierGroups.error || modifiers.error;
  if (error) throw new Error(error.message);

  const variantsByGroup = new Map<string, OptionRow[]>();
  for (const row of (variants.data ?? []) as OptionRow[]) {
    const list = variantsByGroup.get(row.group_id) ?? [];
    list.push(row);
    variantsByGroup.set(row.group_id, list);
  }
  const modifiersByGroup = new Map<string, OptionRow[]>();
  for (const row of (modifiers.data ?? []) as OptionRow[]) {
    const list = modifiersByGroup.get(row.group_id) ?? [];
    list.push(row);
    modifiersByGroup.set(row.group_id, list);
  }

  const result = new Map<string, { variants: RestaurantWebsiteOptionGroup[]; modifiers: RestaurantWebsiteOptionGroup[] }>();
  const ensure = (productId: string) => {
    const current = result.get(productId) ?? { variants: [], modifiers: [] };
    result.set(productId, current);
    return current;
  };

  for (const group of sortGroups((variantGroups.data ?? []) as GroupRow[])) {
    const options = sortGroups(variantsByGroup.get(group.id) ?? []).map((option) => ({
      id: option.id,
      name: option.name,
      priceDelta: Number(option.price_delta) || 0,
      price: null,
    }));
    if (!options.length) continue;
    ensure(group.product_id).variants.push({
      id: group.id,
      name: group.name,
      required: group.required !== false,
      minSelect: Number(group.min_select) || 0,
      maxSelect: Number(group.max_select) || 1,
      options,
    });
  }
  for (const group of sortGroups((modifierGroups.data ?? []) as GroupRow[])) {
    const options = sortGroups(modifiersByGroup.get(group.id) ?? []).map((option) => ({
      id: option.id,
      name: option.name,
      priceDelta: null,
      price: Number(option.price) || 0,
    }));
    if (!options.length) continue;
    ensure(group.product_id).modifiers.push({
      id: group.id,
      name: group.name,
      required: (Number(group.min_select) || 0) > 0,
      minSelect: Number(group.min_select) || 0,
      maxSelect: Number(group.max_select) || 1,
      options,
    });
  }
  return result;
}
