import React from "react";
import { useTranslation } from "react-i18next";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { catalogOfferDiscountPercent } from "@workspace/product-platform";

export type ProductOfferDraft = {
  enabled: boolean;
  originalPrice: string;
  offerPrice: string;
};

export function emptyProductOfferDraft(basePrice = ""): ProductOfferDraft {
  return { enabled: false, originalPrice: basePrice, offerPrice: "" };
}

export function productOfferDraftFromProduct(product: {
  basePrice: number;
  offerEnabled?: boolean;
  offerOriginalPrice?: number | null;
  offerPrice?: number | null;
}): ProductOfferDraft {
  return {
    enabled: product.offerEnabled === true,
    originalPrice: product.offerOriginalPrice == null ? String(product.basePrice) : String(product.offerOriginalPrice),
    offerPrice: product.offerPrice == null ? "" : String(product.offerPrice),
  };
}

export function readProductOfferDraft(draft: ProductOfferDraft, basePrice: number): {
  offerEnabled: boolean;
  offerOriginalPrice: number | null;
  offerPrice: number | null;
} | null {
  const original = draft.originalPrice.trim() === "" ? basePrice : Number(draft.originalPrice);
  const offer = draft.offerPrice.trim() === "" ? null : Number(draft.offerPrice);
  if (!draft.enabled) {
    return {
      offerEnabled: false,
      offerOriginalPrice: Number.isFinite(original) ? original : null,
      offerPrice: offer != null && Number.isFinite(offer) ? offer : null,
    };
  }
  if (!Number.isFinite(original) || offer == null || !Number.isFinite(offer) || original < 0 || offer < 0 || offer >= original) {
    return null;
  }
  return { offerEnabled: true, offerOriginalPrice: original, offerPrice: offer };
}

export function ProductOfferFields({
  draft,
  basePrice,
  currency,
  disabled,
  onChange,
}: {
  draft: ProductOfferDraft;
  basePrice: number;
  currency?: string;
  disabled?: boolean;
  onChange: (next: ProductOfferDraft) => void;
}) {
  const { t } = useTranslation("common");
  const original = draft.originalPrice.trim() === "" ? basePrice : Number(draft.originalPrice);
  const offer = draft.offerPrice.trim() === "" ? null : Number(draft.offerPrice);
  const percent = catalogOfferDiscountPercent({
    basePrice,
    offerEnabled: draft.enabled,
    offerOriginalPrice: Number.isFinite(original) ? original : null,
    offerPrice: offer,
  });

  return (
    <div className="grid gap-3 rounded-xl border border-border/60 p-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">{t("products.offer.title")}</p>
          <p className="text-xs text-muted-foreground">{t("products.offer.hint")}</p>
        </div>
        <Switch
          checked={draft.enabled}
          disabled={disabled}
          aria-label={t("products.offer.title")}
          onCheckedChange={(enabled) => onChange({
            ...draft,
            enabled,
            originalPrice: draft.originalPrice.trim() || String(basePrice || ""),
          })}
        />
      </div>
      {draft.enabled ? (
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <Label htmlFor="offer-original">{t("products.offer.originalPrice")}{currency ? ` (${currency})` : ""}</Label>
            <Input
              id="offer-original"
              className="mt-1.5"
              inputMode="decimal"
              disabled={disabled}
              value={draft.originalPrice}
              onChange={(event) => onChange({ ...draft, originalPrice: event.target.value })}
            />
          </div>
          <div>
            <Label htmlFor="offer-price">{t("products.offer.offerPrice")}{currency ? ` (${currency})` : ""}</Label>
            <Input
              id="offer-price"
              className="mt-1.5"
              inputMode="decimal"
              disabled={disabled}
              value={draft.offerPrice}
              onChange={(event) => onChange({ ...draft, offerPrice: event.target.value })}
            />
          </div>
          <div>
            <Label>{t("products.offer.discount")}</Label>
            <p className="mt-2 text-sm font-semibold tabular-nums">{percent == null ? "—" : `${percent}%`}</p>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function OfferPriceText({
  price,
  originalPrice,
  offerEnabled,
  format,
  tone = "default",
}: {
  price: number;
  originalPrice?: number | null;
  offerEnabled?: boolean;
  format: (amount: number) => string;
  tone?: "default" | "light";
}) {
  const { t } = useTranslation("common");
  if (!offerEnabled || originalPrice == null || originalPrice <= price) {
    return <>{format(price)}</>;
  }
  const percent = catalogOfferDiscountPercent({
    basePrice: originalPrice,
    offerEnabled: true,
    offerOriginalPrice: originalPrice,
    offerPrice: price,
  });
  const light = tone === "light";
  return (
    <span className="inline-flex min-w-0 flex-col items-start gap-0.5" dir="ltr">
      <span className={light ? "font-semibold tabular-nums text-white" : "font-semibold tabular-nums text-foreground"}>{format(price)}</span>
      <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className={light ? "text-sm font-medium tabular-nums text-white/70 line-through" : "text-sm font-medium tabular-nums text-muted-foreground line-through"}>{format(originalPrice)}</span>
        <span className={light ? "rounded-full bg-white/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white" : "rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary"}>
          {t("products.offer.badge")}
        </span>
        {percent == null ? null : (
          <span className={light ? "text-[11px] font-semibold tabular-nums text-white" : "text-[11px] font-semibold tabular-nums text-primary"}>{percent}%</span>
        )}
      </span>
    </span>
  );
}
