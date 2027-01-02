import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import {
  isGeneratedMenuPlaceholderUrl,
  loadRestaurantMenuFoodImage,
  peekRestaurantMenuFoodImage,
} from "@/lib/restaurants/restaurant-menu-auto-image";
import { persistGeneratedRestaurantMenuImage, resolveRestaurantMenuStoredImageUrl } from "@/lib/restaurants/restaurant-menu-save-food-images";
import { MenuCardImage } from "./restaurant-menu-card";

export function RestaurantMenuFoodImage({
  companyId,
  name,
  category,
  productId = "",
  uploadedSrc,
  fallbackSrc,
  cleared = false,
  enabled = true,
  compact = false,
}: {
  companyId: string;
  name: string;
  category: string;
  productId?: string;
  uploadedSrc?: string | null;
  fallbackSrc?: string | null;
  cleared?: boolean;
  enabled?: boolean;
  compact?: boolean;
}) {
  const { t } = useTranslation("common");
  const [uploadedFailed, setUploadedFailed] = useState(false);
  const [fallbackFailed, setFallbackFailed] = useState(false);
  const resolvedUploaded = resolveRestaurantMenuStoredImageUrl(uploadedSrc);
  const resolvedFallback = resolveRestaurantMenuStoredImageUrl(fallbackSrc);
  const keepUploaded = Boolean(resolvedUploaded) && !uploadedFailed && !isGeneratedMenuPlaceholderUrl(resolvedUploaded, name, productId);
  const keepFallback = !keepUploaded
    && Boolean(resolvedFallback)
    && resolvedFallback !== resolvedUploaded
    && !fallbackFailed
    && !isGeneratedMenuPlaceholderUrl(resolvedFallback, name, productId);
  const [generatedSrc, setGeneratedSrc] = useState<string | null>(() => (
    companyId && name ? peekRestaurantMenuFoodImage(companyId, name, category, productId) : null
  ));
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setUploadedFailed(false);
    if (!resolvedUploaded || isGeneratedMenuPlaceholderUrl(resolvedUploaded, name, productId)) return;
    let active = true;
    const probe = new Image();
    probe.onload = () => {
      if (active) setUploadedFailed(false);
    };
    probe.onerror = () => {
      if (active) setUploadedFailed(true);
    };
    probe.src = resolvedUploaded;
    return () => {
      active = false;
    };
  }, [name, productId, resolvedUploaded]);

  useEffect(() => {
    setFallbackFailed(false);
    if (keepUploaded || !resolvedFallback || resolvedFallback === resolvedUploaded || isGeneratedMenuPlaceholderUrl(resolvedFallback, name, productId)) return;
    let active = true;
    const probe = new Image();
    probe.onload = () => {
      if (active) setFallbackFailed(false);
    };
    probe.onerror = () => {
      if (active) setFallbackFailed(true);
    };
    probe.src = resolvedFallback;
    return () => {
      active = false;
    };
  }, [keepUploaded, name, productId, resolvedFallback, resolvedUploaded]);

  useEffect(() => {
    if (cleared || keepUploaded || keepFallback || !enabled || !companyId || !name.trim()) {
      setGeneratedSrc(null);
      setLoading(false);
      return;
    }
    const cached = peekRestaurantMenuFoodImage(companyId, name, category, productId);
    if (cached) {
      setGeneratedSrc(cached);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    void loadRestaurantMenuFoodImage(companyId, name, category, productId)
      .then((src) => {
        if (!active) return;
        setGeneratedSrc(src);
        setLoading(false);
        if (productId) {
          void persistGeneratedRestaurantMenuImage({ companyId, productId, name, dataUrl: src });
        }
      })
      .catch(() => {
        if (!active) return;
        setGeneratedSrc(null);
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [category, cleared, companyId, enabled, keepFallback, keepUploaded, name, productId, resolvedUploaded]);

  const src = cleared ? null : keepUploaded ? resolvedUploaded : keepFallback ? resolvedFallback : generatedSrc || resolvedFallback || null;

  return (
    <>
      <MenuCardImage
        src={src}
        alt={name}
        onError={() => {
          if (keepUploaded) setUploadedFailed(true);
          else if (keepFallback) setFallbackFailed(true);
        }}
      />
      {loading && !generatedSrc ? (
        <div className="absolute inset-0 z-[1] flex flex-col items-center justify-center gap-2 bg-background/70 text-xs text-muted-foreground">
          <Loader2 className={compact ? "size-4 animate-spin text-primary" : "size-6 animate-spin text-primary"} aria-hidden />
          {compact ? null : <span>{t("restaurantMenu.imageGenerating")}</span>}
        </div>
      ) : null}
    </>
  );
}
