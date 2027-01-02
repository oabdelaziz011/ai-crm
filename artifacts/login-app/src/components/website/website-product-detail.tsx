import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Calendar, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ProductPhoto, formatMoney } from "@/components/website/website-product-showcase";
import { OfferPriceText } from "@/components/products/product-offer-fields";
import {
  WebsiteProductVariantPicker,
  websiteProductPhotos,
  websiteProductVariants,
} from "@/components/website/website-product-variants";
import { productVariantSelectionReady } from "@workspace/product-platform";
import type { WebsitePreviewProduct } from "@/lib/website/website-model";

/**
 * Public in-page product detail. Shows the published name, full description, photos and price.
 * Color selection changes the photo and reveals the sizes sold in that color.
 */
export function WebsiteProductDetail({
  product,
  showPrice,
  accent,
  language,
  bookingOn,
  bookLabel,
  contactOn,
  onClose,
  onBook,
  onContact,
}: {
  product: WebsitePreviewProduct | null;
  showPrice: boolean;
  accent?: string;
  language: string;
  bookingOn: boolean;
  bookLabel: string;
  contactOn: boolean;
  onClose: () => void;
  onBook?: () => void;
  onContact?: (product: WebsitePreviewProduct) => void;
}) {
  const { t } = useTranslation("common");
  const [colorId, setColorId] = useState<string | null>(null);
  const [sizeId, setSizeId] = useState<string | null>(null);
  useEffect(() => {
    setColorId(null);
    setSizeId(null);
  }, [product?.id]);
  const variants = product ? websiteProductVariants(product) : null;
  const ready = variants ? productVariantSelectionReady(variants, colorId, sizeId) : false;

  return (
    <Dialog open={Boolean(product)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent
        className="max-w-2xl gap-5 p-0"
        data-testid="website-product-detail"
        {...(product?.description ? {} : { "aria-describedby": undefined })}
      >
        {product ? (
          <>
            <ProductPhoto
              name={product.name}
              images={websiteProductPhotos(product, colorId)}
              accent={accent}
              className="aspect-[4/3] w-full shrink-0 bg-muted sm:rounded-t-lg"
            />
            <div className="space-y-4 px-6 pb-6">
              <DialogHeader className="space-y-2 text-start">
                <DialogTitle className="break-words text-2xl font-semibold">{product.name}</DialogTitle>
                {showPrice && product.price > 0 ? (
                  <p className="text-lg font-semibold tabular-nums" style={{ color: accent }} aria-label={t("websiteBuilder.visitor.productDetailPrice")}>
                    <OfferPriceText
                      price={product.price}
                      originalPrice={product.originalPrice}
                      offerEnabled={product.offerEnabled}
                      format={(amount) => formatMoney(amount, product.currency, language)}
                    />
                  </p>
                ) : null}
              </DialogHeader>
              <WebsiteProductVariantPicker
                product={product}
                colorId={colorId}
                sizeId={sizeId}
                language={language}
                onColor={(next) => {
                  setColorId(next);
                  setSizeId(null);
                }}
                onSize={setSizeId}
              />
              {variants && (variants.colors.length > 0 || variants.sizes.length > 0) && !ready ? (
                <p className="text-xs text-muted-foreground">{t("websiteShop.chooseVariant")}</p>
              ) : null}
              {product.description ? (
                <DialogDescription className="whitespace-pre-line break-words text-start text-sm leading-7 text-muted-foreground">
                  {product.description}
                </DialogDescription>
              ) : null}
              {contactOn || (bookingOn && onBook) ? (
                <div className="flex flex-wrap gap-2 pt-2">
                  {contactOn ? (
                    <Button
                      type="button"
                      onClick={() => onContact?.(product)}
                      style={accent ? { background: accent, color: "#fff" } : undefined}
                    >
                      <MessageSquare className="size-4" aria-hidden />
                      {t("websiteBuilder.visitor.productContact")}
                    </Button>
                  ) : null}
                  {bookingOn && onBook ? (
                    <Button type="button" variant="outline" onClick={onBook} style={accent ? { borderColor: accent, color: accent } : undefined}>
                      <Calendar className="size-4" aria-hidden />
                      {bookLabel}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
