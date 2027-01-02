import { useEffect, useState } from "react";
import { loadRestaurantMenuFoodImage } from "@/lib/restaurants/restaurant-menu-auto-image";
import { resolveRestaurantMenuStoredImageUrl, restaurantMenuImageUrlLoads, uploadRestaurantMenuFoodImage } from "@/lib/restaurants/restaurant-menu-save-food-images";
import { supabase } from "@/lib/supabase";
import { RestaurantMenuFoodImage } from "./restaurant-menu-food-image";

export type RestaurantMenuSizeSlide = {
  id: string;
  name: string;
  imageUrl?: string | null;
  priceDelta?: number;
  groupId?: string;
};

export function restaurantMenuSizePrice(basePrice: number, priceDelta = 0): number {
  return Math.round((basePrice + priceDelta) * 100) / 100;
}

export function RestaurantMenuSizePrices({
  sizes,
  basePrice,
  currency,
}: {
  sizes: Array<{ id: string; name: string; priceDelta?: number }>;
  basePrice: number;
  currency: string;
}) {
  return (
    <ul className="grid gap-1">
      {sizes.map((size) => (
        <li key={size.id} className="flex items-baseline justify-between gap-2">
          <span className="min-w-0 truncate text-sm font-medium text-foreground">{size.name}</span>
          <span className="shrink-0 text-sm font-semibold tabular-nums text-foreground" dir="ltr">
            {restaurantMenuSizePrice(basePrice, size.priceDelta).toFixed(2)}
            <span className="ms-1 text-xs font-medium text-muted-foreground">{currency}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

export async function loadRestaurantMenuSizes(
  companyId: string,
): Promise<Record<string, Array<RestaurantMenuSizeSlide & { priceDelta: number; groupId: string }>>> {
  const groups = await supabase
    .from("restaurant_variant_groups")
    .select("id, product_id")
    .eq("company_id", companyId);
  if (groups.error) throw new Error(groups.error.message);
  const groupRows = (groups.data ?? []) as Array<{ id: string; product_id: string }>;
  if (groupRows.length === 0) return {};
  const variants = await supabase
    .from("restaurant_variants")
    .select("id, group_id, name, price_delta, image_url, sort_order")
    .eq("company_id", companyId)
    .in("group_id", groupRows.map((group) => group.id))
    .order("sort_order", { ascending: true });
  if (variants.error) throw new Error(variants.error.message);
  const productByGroup = new Map(groupRows.map((group) => [group.id, group.product_id]));
  const byItem: Record<string, Array<RestaurantMenuSizeSlide & { priceDelta: number; groupId: string }>> = {};
  for (const row of (variants.data ?? []) as Array<{ id: string; group_id: string; name: string; price_delta: number | string; image_url: string | null }>) {
    const productId = productByGroup.get(row.group_id);
    if (!productId) continue;
    const list = byItem[productId] ?? [];
    list.push({
      id: row.id,
      name: row.name,
      imageUrl: row.image_url,
      priceDelta: Number(row.price_delta ?? 0),
      groupId: row.group_id,
    });
    byItem[productId] = list;
  }
  return byItem;
}

export async function saveMissingRestaurantMenuSizePhotos(input: {
  companyId: string;
  items: Array<{ id: string; name: string; categoryId: string | null }>;
  categories: Array<{ id: string; name: string }>;
  sizesByItem: Record<string, Array<RestaurantMenuSizeSlide & { priceDelta: number; groupId: string }>>;
}): Promise<boolean> {
  let saved = false;
  for (const item of input.items) {
    const sizes = input.sizesByItem[item.id] ?? [];
    for (const size of sizes) {
      const stored = resolveRestaurantMenuStoredImageUrl(size.imageUrl);
      if (stored && await restaurantMenuImageUrlLoads(stored)) continue;
      const categoryName = input.categories.find((category) => category.id === item.categoryId)?.name ?? "";
      const photoName = `${item.name} ${size.name}`.trim();
      const dataUrl = await loadRestaurantMenuFoodImage(input.companyId, photoName, categoryName, size.id);
      const imageUrl = await uploadRestaurantMenuFoodImage(input.companyId, dataUrl, photoName, size.id);
      const { error } = await supabase.rpc("restaurant_variant_image_save", {
        p_variant_id: size.id,
        p_image_url: imageUrl,
      });
      if (error) throw new Error(error.message);
      saved = true;
    }
  }
  return saved;
}

export async function loadRestaurantMenuExtras(
  companyId: string,
): Promise<Record<string, Array<{ id: string; name: string; price: number }>>> {
  const groups = await supabase
    .from("restaurant_modifier_groups")
    .select("id, product_id")
    .eq("company_id", companyId);
  if (groups.error) throw new Error(groups.error.message);
  const groupRows = (groups.data ?? []) as Array<{ id: string; product_id: string }>;
  if (groupRows.length === 0) return {};
  const modifiers = await supabase
    .from("restaurant_modifiers")
    .select("id, group_id, name, price, sort_order")
    .eq("company_id", companyId)
    .in("group_id", groupRows.map((group) => group.id))
    .order("sort_order", { ascending: true });
  if (modifiers.error) throw new Error(modifiers.error.message);
  const productByGroup = new Map(groupRows.map((group) => [group.id, group.product_id]));
  const byItem: Record<string, Array<{ id: string; name: string; price: number }>> = {};
  for (const row of (modifiers.data ?? []) as Array<{ id: string; group_id: string; name: string; price: number | string }>) {
    const productId = productByGroup.get(row.group_id);
    if (!productId) continue;
    const list = byItem[productId] ?? [];
    list.push({ id: row.id, name: row.name, price: Number(row.price ?? 0) });
    byItem[productId] = list;
  }
  return byItem;
}

export function RestaurantMenuExtras({
  extras,
  currency,
}: {
  extras: Array<{ id: string; name: string; price: number }>;
  currency: string;
}) {
  if (extras.length === 0) return null;
  return (
    <ul className="grid gap-1">
      {extras.map((extra) => (
        <li key={extra.id} className="flex items-baseline justify-between gap-2">
          <span className="min-w-0 truncate text-xs text-muted-foreground">{extra.name}</span>
          <span className="shrink-0 text-xs font-medium tabular-nums text-muted-foreground" dir="ltr">
            +{extra.price.toFixed(2)} {currency}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function RestaurantMenuSizeCarousel({
  companyId,
  productId = "",
  itemName,
  category,
  uploadedSrc,
  cleared,
  enabled,
  sizes,
  basePrice,
  currency,
}: {
  companyId: string;
  productId?: string;
  itemName: string;
  category: string;
  uploadedSrc?: string | null;
  cleared?: boolean;
  enabled: boolean;
  sizes: RestaurantMenuSizeSlide[];
  basePrice?: number;
  currency?: string;
}) {
  const slides = sizes.length > 0
    ? sizes.map((size) => ({
        id: size.id,
        label: basePrice == null
          ? size.name
          : `${size.name} · ${restaurantMenuSizePrice(basePrice, size.priceDelta).toFixed(2)}${currency ? ` ${currency}` : ""}`,
        name: `${itemName} ${size.name}`.trim(),
        uploadedSrc: resolveRestaurantMenuStoredImageUrl(size.imageUrl),
        fallbackSrc: resolveRestaurantMenuStoredImageUrl(uploadedSrc),
      }))
    : [{ id: "item", label: itemName, name: itemName, uploadedSrc: resolveRestaurantMenuStoredImageUrl(uploadedSrc), fallbackSrc: null }];
  const [index, setIndex] = useState(0);
  const current = slides[index % slides.length] ?? slides[0];

  useEffect(() => {
    setIndex(0);
  }, [itemName, sizes.length]);

  useEffect(() => {
    if (slides.length < 2) return;
    const timer = window.setInterval(() => {
      setIndex((currentIndex) => (currentIndex + 1) % slides.length);
    }, 2600);
    return () => window.clearInterval(timer);
  }, [slides.length]);

  if (!current) return null;

  return (
    <>
      <div key={current.id} className="absolute inset-0 animate-in fade-in duration-500">
        <RestaurantMenuFoodImage
          companyId={companyId}
          name={current.name}
          category={category}
          productId={current.id === "item" || sizes.length === 0 ? productId : ""}
          uploadedSrc={current.uploadedSrc}
          fallbackSrc={current.fallbackSrc}
          cleared={cleared && !current.uploadedSrc && !current.fallbackSrc}
          enabled={enabled}
        />
      </div>
      {slides.length > 1 ? (
        <span className="absolute bottom-2 start-2 rounded-full bg-background/90 px-2 py-0.5 text-[11px] font-medium shadow-sm">
          {current.label}
        </span>
      ) : null}
    </>
  );
}
