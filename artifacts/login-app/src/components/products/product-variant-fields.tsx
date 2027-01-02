import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  emptyProductVariants,
  productVariantId,
  type ProductVariants,
} from "@workspace/product-platform";
import { useTranslation } from "react-i18next";

export function ProductVariantFields({
  value,
  imageUrls,
  disabled,
  onChange,
}: {
  value: ProductVariants;
  imageUrls: readonly string[];
  disabled?: boolean;
  onChange: (next: ProductVariants) => void;
}) {
  const { t } = useTranslation("common");
  const variants = value ?? emptyProductVariants();

  const setColor = (index: number, patch: Partial<ProductVariants["colors"][number]>) => {
    onChange({
      ...variants,
      colors: variants.colors.map((color, colorIndex) => (colorIndex === index ? { ...color, ...patch } : color)),
    });
  };

  return (
    <section className="space-y-3 rounded-xl border border-border/50 bg-muted/10 p-3 sm:col-span-2">
      <div>
        <p className="text-[12px] font-semibold">{t("products.variants.title")}</p>
        <p className="mt-1 text-[11px] text-muted-foreground">{t("products.variants.hint")}</p>
      </div>
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label>{t("products.variants.colors")}</Label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || variants.colors.length >= 12}
            onClick={() =>
              onChange({
                ...variants,
                colors: [
                  ...variants.colors,
                  {
                    id: `color-${variants.colors.length + 1}`,
                    name: "",
                    hex: "#111111",
                    imageUrl: imageUrls[0] ?? null,
                  },
                ],
              })
            }
          >
            {t("products.variants.addColor")}
          </Button>
        </div>
        {variants.colors.map((color, index) => (
          <div key={`${color.id}-${index}`} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_4.5rem_minmax(0,1fr)_auto]">
            <Input
              value={color.name}
              disabled={disabled}
              placeholder={t("products.variants.colorName")}
              onChange={(event) => {
                const name = event.target.value;
                setColor(index, { name, id: productVariantId(name, color.id || `color-${index + 1}`) });
              }}
            />
            <Input
              type="color"
              value={color.hex}
              disabled={disabled}
              aria-label={t("products.variants.colorHex")}
              onChange={(event) => setColor(index, { hex: event.target.value })}
            />
            <select
              className="flex h-9 rounded-md border bg-background px-2 text-sm"
              value={color.imageUrl ?? ""}
              disabled={disabled}
              onChange={(event) => setColor(index, { imageUrl: event.target.value || null })}
            >
              <option value="">{t("products.variants.noColorImage")}</option>
              {imageUrls.map((url) => (
                <option key={url} value={url}>
                  {t("products.variants.colorImage")}
                </option>
              ))}
            </select>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() =>
                onChange({
                  ...variants,
                  colors: variants.colors.filter((_, colorIndex) => colorIndex !== index),
                  combinations: variants.combinations.filter((row) => row.colorId !== color.id),
                })
              }
            >
              {t("products.variants.remove")}
            </Button>
          </div>
        ))}
      </div>
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <Label>{t("products.variants.sizes")}</Label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || variants.sizes.length >= 24}
            onClick={() =>
              onChange({
                ...variants,
                sizes: [...variants.sizes, { id: `size-${variants.sizes.length + 1}`, name: "" }],
              })
            }
          >
            {t("products.variants.addSize")}
          </Button>
        </div>
        <div className="flex flex-wrap gap-2">
          {variants.sizes.map((size, index) => (
            <div key={`${size.id}-${index}`} className="flex items-center gap-1">
              <Input
                value={size.name}
                disabled={disabled}
                className="w-24"
                placeholder={t("products.variants.sizeName")}
                onChange={(event) => {
                  const name = event.target.value;
                  const id = productVariantId(name, size.id || `size-${index + 1}`);
                  onChange({
                    ...variants,
                    sizes: variants.sizes.map((item, sizeIndex) => (sizeIndex === index ? { id, name } : item)),
                    combinations: variants.combinations.map((row) =>
                      row.sizeId === size.id ? { ...row, sizeId: id } : row,
                    ),
                  });
                }}
              />
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled}
                onClick={() =>
                  onChange({
                    ...variants,
                    sizes: variants.sizes.filter((_, sizeIndex) => sizeIndex !== index),
                    combinations: variants.combinations.filter((row) => row.sizeId !== size.id),
                  })
                }
              >
                {t("products.variants.remove")}
              </Button>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
