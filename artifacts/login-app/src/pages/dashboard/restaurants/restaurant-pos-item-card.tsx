import { Minus, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { formatRestaurantAmount } from "@/lib/restaurants/restaurant-phase7";
import { OfferPriceText } from "@/components/products/product-offer-fields";
import { RestaurantMenuFoodImage } from "./restaurant-menu-food-image";

export type PosCardOption = {
  id: string;
  name: string;
  price: number;
  imageUrl?: string | null;
};

export type PosCardGroup = {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  options: PosCardOption[];
};

export type PosCardItem = {
  id: string;
  name: string;
  description: string;
  basePrice: number;
  originalPrice?: number | null;
  offerEnabled?: boolean;
  currency: string;
  imageUrls: string[];
  variants: PosCardGroup[];
  modifiers: PosCardGroup[];
};

export function posItemSizes(item: PosCardItem): PosCardOption[] {
  return item.variants.flatMap((group) => group.options);
}

export function posSelectedSize(item: PosCardItem, variantId: string): PosCardOption | null {
  const sizes = posItemSizes(item);
  return sizes.find((size) => size.id === variantId) ?? sizes[0] ?? null;
}

export function posSellingPrice(item: PosCardItem, variantId: string): number {
  const size = posSelectedSize(item, variantId);
  return item.basePrice + (size?.price ?? 0);
}

export function RestaurantPosItemCard({
  companyId,
  category,
  item,
  variantId,
  modifierQty,
  quantity,
  disabled,
  onVariant,
  onExtraQuantity,
  onIncrease,
  onDecrease,
}: {
  companyId: string;
  category: string;
  item: PosCardItem;
  variantId: string;
  modifierQty: Record<string, number>;
  quantity: number;
  disabled: boolean;
  onVariant: (variantId: string) => void;
  onExtraQuantity: (modifierId: string, quantity: number) => void;
  onIncrease: () => void;
  onDecrease: () => void;
}) {
  const { t } = useTranslation("common");
  const sizes = posItemSizes(item);
  const selected = posSelectedSize(item, variantId);
  const photo = selected?.imageUrl || item.imageUrls[0] || null;
  const fallbackPhoto = selected?.imageUrl && item.imageUrls[0] && selected.imageUrl !== item.imageUrls[0]
    ? item.imageUrls[0]
    : null;
  const price = posSellingPrice(item, selected?.id ?? "");

  return (
    <article className="grid w-full min-w-0 content-start overflow-hidden rounded-xl border border-border/60 bg-background shadow-sm">
      <div className="relative aspect-[4/3] w-full min-w-0 max-w-full overflow-hidden bg-muted">
        <RestaurantMenuFoodImage
          companyId={companyId}
          name={item.name}
          category={category}
          productId={item.id}
          uploadedSrc={photo}
          fallbackSrc={fallbackPhoto}
        />
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-[1] h-16 bg-gradient-to-t from-black/60 to-transparent" />
        {quantity > 0 ? (
          <span className="absolute start-2 top-2 z-[2] rounded-full bg-primary px-2 py-0.5 text-xs font-semibold text-primary-foreground">
            {quantity}
          </span>
        ) : null}
        <div className="absolute inset-x-2 bottom-2 z-[3] flex items-center justify-between gap-2">
          <Button
            type="button"
            size="icon"
            variant="secondary"
            className="size-11 shrink-0 rounded-full border-2 border-white bg-white text-foreground shadow-md hover:bg-white"
            disabled={disabled || quantity < 1}
            aria-label={t("restaurantPos.decrease")}
            onClick={onDecrease}
          >
            <Minus className="size-5" />
          </Button>
          <Button
            type="button"
            size="icon"
            className="size-11 shrink-0 rounded-full border-2 border-white bg-primary text-primary-foreground shadow-md"
            disabled={disabled || quantity >= 99}
            aria-label={t("restaurantPos.increase")}
            data-pos-plus=""
            onClick={onIncrease}
          >
            <Plus className="size-5" />
          </Button>
        </div>
      </div>
      <div className="grid gap-2 p-3">
        <div className="grid gap-1">
          <h3 className="font-medium leading-snug">{item.name}</h3>
          <p className="text-sm font-semibold text-primary">
            <OfferPriceText
              price={price}
              originalPrice={item.originalPrice == null ? null : item.originalPrice + (selected?.price ?? 0)}
              offerEnabled={item.offerEnabled}
              format={(amount) => formatRestaurantAmount(amount, item.currency)}
            />
          </p>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              size="icon"
              variant="outline"
              className="size-9"
              disabled={disabled || quantity < 1}
              aria-label={t("restaurantPos.decrease")}
              onClick={onDecrease}
            >
              <Minus className="size-4" />
            </Button>
            <span className="min-w-6 text-center text-sm font-semibold">{quantity}</span>
            <Button
              type="button"
              size="icon"
              className="size-9"
              disabled={disabled || quantity >= 99}
              aria-label={t("restaurantPos.increase")}
              onClick={onIncrease}
            >
              <Plus className="size-4" />
            </Button>
          </div>
        </div>
        {sizes.length > 0 ? (
          <div className="grid gap-1.5" role="group" aria-label={t("restaurantPos.chooseSize")}>
            <p className="text-xs font-semibold">{t("restaurantPos.chooseSize")}</p>
            <div className="flex flex-wrap gap-1.5">
              {sizes.map((size) => {
                const active = (selected?.id ?? "") === size.id;
                return (
                  <button
                    key={size.id}
                    type="button"
                    disabled={disabled || sizes.length === 1}
                    className={`rounded-full border px-3 py-1.5 text-sm ${active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background"}`}
                    onClick={() => onVariant(size.id)}
                  >
                    {size.name} · {formatRestaurantAmount(item.basePrice + size.price, item.currency)}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}
        {item.modifiers.map((group) => {
          const selectedCount = group.options.filter((row) => (modifierQty[row.id] ?? 0) > 0).length;
          return (
            <div key={group.id} className="grid gap-1.5">
              <p className="text-xs font-semibold">{group.name || t("restaurantPos.extras")}</p>
              <div className="grid gap-1.5">
                {group.options.map((option) => {
                  const extraQty = modifierQty[option.id] ?? 0;
                  const canAddType = extraQty > 0 || selectedCount < group.maxSelect;
                  return (
                    <div key={option.id} className="flex items-center justify-between gap-2 rounded-xl border border-border/70 px-2 py-1.5">
                      <span className="text-sm">
                        {option.name}
                        {option.price ? ` · ${formatRestaurantAmount(option.price, item.currency)}` : ""}
                      </span>
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          size="icon"
                          variant="outline"
                          className="size-8"
                          disabled={disabled || extraQty < 1}
                          aria-label={t("restaurantPos.decreaseExtra", { name: option.name })}
                          onClick={() => onExtraQuantity(option.id, extraQty - 1)}
                        >
                          <Minus className="size-4" />
                        </Button>
                        <span className="min-w-5 text-center text-sm font-semibold">{extraQty}</span>
                        <Button
                          type="button"
                          size="icon"
                          className="size-8"
                          disabled={disabled || extraQty >= 99 || !canAddType}
                          aria-label={t("restaurantPos.increaseExtra", { name: option.name })}
                          onClick={() => onExtraQuantity(option.id, extraQty + 1)}
                        >
                          <Plus className="size-4" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </article>
  );
}
