import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import {
  isGeneratedMenuPlaceholderUrl,
  loadRestaurantMenuFoodImage,
  peekRestaurantMenuFoodImage,
} from "@/lib/restaurants/restaurant-menu-auto-image";
import { MenuCardImage } from "./restaurant-menu-card";

export function RestaurantMenuFoodImage({
  companyId,
  name,
  category,
  uploadedSrc,
  fallbackSrc,
  cleared = false,
  enabled = true,
}: {
  companyId: string;
  name: string;
  category: string;
  uploadedSrc?: string | null;
  fallbackSrc?: string | null;
  cleared?: boolean;
  enabled?: boolean;
}) {
  const { t } = useTranslation("common");
  const keepUploaded = Boolean(uploadedSrc) && !isGeneratedMenuPlaceholderUrl(uploadedSrc, name);
  const [generatedSrc, setGeneratedSrc] = useState<string | null>(() => (
    companyId && name ? peekRestaurantMenuFoodImage(companyId, name, category) : null
  ));
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (cleared || keepUploaded || !enabled || !companyId || !name.trim()) {
      setGeneratedSrc(null);
      setLoading(false);
      return;
    }
    const cached = peekRestaurantMenuFoodImage(companyId, name, category);
    if (cached) {
      setGeneratedSrc(cached);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    void loadRestaurantMenuFoodImage(companyId, name, category)
      .then((src) => {
        if (!active) return;
        setGeneratedSrc(src);
        setLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setGeneratedSrc(null);
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [category, cleared, companyId, enabled, keepUploaded, name, uploadedSrc]);

  const src = cleared ? null : keepUploaded ? uploadedSrc : generatedSrc || uploadedSrc || fallbackSrc;

  return (
    <>
      <MenuCardImage src={src} alt={name} />
      {loading && !src ? (
        <div className="absolute inset-0 z-[1] flex flex-col items-center justify-center gap-2 bg-background/70 text-xs text-muted-foreground">
          <Loader2 className="size-6 animate-spin text-primary" aria-hidden />
          <span>{t("restaurantMenu.imageGenerating")}</span>
        </div>
      ) : null}
    </>
  );
}
