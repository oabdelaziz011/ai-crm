import {
  productVariantsAreEmpty,
  sizesForColor,
  type ProductVariants,
} from "@workspace/product-platform";
import type { WebsitePreviewProduct } from "@/lib/website/website-model";

export function websiteProductVariants(product: WebsitePreviewProduct): ProductVariants {
  return product.variants ?? { colors: [], sizes: [], combinations: [] };
}

export function websiteProductPhotos(product: WebsitePreviewProduct, colorId?: string | null): string[] {
  const variants = websiteProductVariants(product);
  const colorImage = variants.colors.find((color) => color.id === colorId)?.imageUrl;
  const photos = product.imageUrls?.length ? product.imageUrls : product.imageUrl ? [product.imageUrl] : [];
  if (!colorImage) return photos;
  return [colorImage, ...photos.filter((url) => url !== colorImage)].slice(0, 5);
}

export function WebsiteProductVariantPicker({
  product,
  colorId,
  sizeId,
  language,
  onColor,
  onSize,
}: {
  product: WebsitePreviewProduct;
  colorId: string | null;
  sizeId: string | null;
  language: string;
  onColor: (colorId: string) => void;
  onSize: (sizeId: string) => void;
}) {
  const variants = websiteProductVariants(product);
  if (productVariantsAreEmpty(variants)) return null;
  const lang = language.slice(0, 2);
  const colorLabel = lang === "ar" ? "اللون" : lang === "de" ? "Farbe" : "Color";
  const sizeLabel = lang === "ar" ? "المقاس" : lang === "de" ? "Größe" : "Size";
  const sizes = variants.colors.length > 0 && !colorId ? [] : sizesForColor(variants, colorId);

  return (
    <div className="space-y-3" data-testid="website-product-variants">
      {variants.colors.length > 0 ? (
        <div>
          <p className="mb-1.5 text-xs font-semibold text-muted-foreground">{colorLabel}</p>
          <div className="flex flex-wrap gap-2">
            {variants.colors.map((color) => (
              <button
                key={color.id}
                type="button"
                aria-pressed={colorId === color.id}
                aria-label={color.name}
                title={color.name}
                className={`inline-flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs ${
                  colorId === color.id ? "border-foreground bg-foreground text-background" : "border-border bg-background"
                }`}
                onClick={() => onColor(color.id)}
              >
                <span className="size-3.5 rounded-full border border-black/10" style={{ background: color.hex }} />
                {color.name}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {variants.sizes.length > 0 ? (
        <div>
          <p className="mb-1.5 text-xs font-semibold text-muted-foreground">{sizeLabel}</p>
          {variants.colors.length > 0 && !colorId ? (
            <p className="text-xs text-muted-foreground">
              {lang === "ar" ? "اختر اللون لعرض المقاسات." : lang === "de" ? "Wählen Sie eine Farbe, um die Größen zu sehen." : "Choose a color to see sizes."}
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {sizes.map((size) => (
                <button
                  key={size.id}
                  type="button"
                  aria-pressed={sizeId === size.id}
                  className={`rounded-full border px-2.5 py-1 text-xs ${
                    sizeId === size.id ? "border-foreground bg-foreground text-background" : "border-border bg-background"
                  }`}
                  onClick={() => onSize(size.id)}
                >
                  {size.name}
                </button>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
