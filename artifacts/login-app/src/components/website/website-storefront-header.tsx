import { Calendar, ShoppingBag, UtensilsCrossed } from "lucide-react";
import { useTranslation } from "react-i18next";
import { WEBSITE_HEADER_NAV, type PublicWebsite, type WebsiteHeaderStyle } from "@/lib/website/website-model";
import { websiteHomeHref, websiteStorefrontHref } from "@/lib/website/website-storefront";

function safeAccent(color: string | null | undefined): string | undefined {
  if (!color || !/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(color)) return undefined;
  return color;
}

function headerShell(style: WebsiteHeaderStyle): string {
  if (style === "classic") return "sticky top-0 z-30 bg-primary text-white";
  if (style === "minimal" || style === "modern" || style === "pill" || style === "overlay" || style === "transparent") return "sticky top-0 z-30";
  return "sticky top-0 z-30 border-b border-border/70 bg-background/95 backdrop-blur";
}

function headerInner(style: WebsiteHeaderStyle): string {
  if (style === "pill") return "mx-auto mt-3 mb-1 flex min-h-12 max-w-3xl flex-wrap items-center gap-2 rounded-full border bg-background/95 px-3 text-foreground shadow-lg backdrop-blur";
  if (style === "modern") return "mx-auto mt-3 mb-1 flex min-h-14 max-w-6xl flex-wrap items-center gap-3 rounded-2xl border bg-background/95 px-4 text-foreground shadow-md backdrop-blur";
  if (style === "center") return "mx-auto flex max-w-6xl flex-col items-center gap-2 px-4 py-3";
  if (style === "overlay") return "mx-auto mt-3 flex min-h-14 max-w-6xl flex-wrap items-center gap-3 rounded-2xl bg-slate-950/55 px-4 py-2 text-white shadow-lg backdrop-blur";
  if (style === "transparent") return "mx-auto flex min-h-16 max-w-6xl flex-wrap items-center gap-3 rounded-2xl bg-slate-950/55 px-4 py-2 text-white backdrop-blur";
  if (style === "minimal") return "mx-auto flex min-h-12 max-w-6xl flex-wrap items-center gap-4 px-4 py-2";
  return "mx-auto flex min-h-16 max-w-6xl flex-wrap items-center gap-3 px-4 py-2";
}

export function WebsiteStorefrontHeader({
  site,
  preview,
  cartCount = 0,
  onCart,
  access,
  onBook,
}: {
  site: PublicWebsite;
  preview: boolean;
  cartCount?: number;
  onCart: () => void;
  access?: { restaurants: boolean; products: boolean; bookings: boolean };
  onBook?: () => void;
}) {
  const { t } = useTranslation("common");
  const homeHref = websiteHomeHref(site.slug, preview);
  const accent = safeAccent(site.content.appearance.primary) ?? safeAccent(site.branding.primaryColor);
  const headerStyle = site.content.appearance.headerStyle;
  const headerInk = headerStyle === "classic" || headerStyle === "transparent" || headerStyle === "overlay";
  const iconShape = site.content.appearance.iconShape;
  const iconFill = site.content.appearance.iconFill;
  const initial = (site.name || "?").trim().charAt(0).toUpperCase();
  const shopOn = access?.products !== false && Boolean(site.content.shop?.enabled);
  const restaurantOn = access?.restaurants !== false && (preview || Boolean(
    site.content.restaurant?.orderButton?.enabled
    || site.sections.restaurant
    || site.content.hero.primaryAction === "restaurant"
    || site.content.hero.secondaryAction === "restaurant"
    || site.content.header.items.some((item) => item.action === "restaurant"),
  ));
  const bookingOn = access?.bookings !== false && Boolean(site.sections.booking) && site.content.header.showBooking !== false;
  const commerceClass = `inline-flex shrink-0 items-center gap-2 rounded-full px-4 py-2 text-sm font-medium bg-primary text-primary-foreground`;
  const sectionHref = (key: string) => `${homeHref}#website-${key}`;

  return (
    <header className={headerShell(headerStyle)} style={headerStyle === "classic" && accent ? { background: accent } : undefined}>
      <div className={headerInner(headerStyle)}>
        <a href={homeHref} className="flex min-w-0 items-center gap-2">
          {site.branding.logoUrl ? (
            <img src={site.branding.logoUrl} alt="" className={`size-9 object-cover ${iconShape === "square" ? "rounded-lg" : "rounded-full"} ${iconFill === "outline" ? "bg-transparent ring-2 ring-current" : ""}`} />
          ) : (
            <span className={`flex size-9 items-center justify-center text-sm font-semibold ${iconShape === "square" ? "rounded-lg" : "rounded-full"} ${iconFill === "outline" ? "border bg-transparent" : "bg-primary text-primary-foreground"}`} style={iconFill === "outline" ? { color: accent, borderColor: accent } : accent && !headerInk ? { background: accent } : undefined}>
              {initial}
            </span>
          )}
          <span className="truncate text-sm font-semibold">{site.name}</span>
        </a>
        <nav className={headerStyle === "center" ? "flex flex-wrap items-center justify-center gap-1" : "flex min-w-0 flex-1 flex-wrap items-center justify-center gap-1"}>
          <a href={homeHref} className={`rounded-full px-3 py-1.5 text-sm font-medium ${headerInk ? "text-white" : ""}`}>{t("websiteBuilder.builder.homeTitle")}</a>
          {WEBSITE_HEADER_NAV.filter((key) => site.sections[key] && !(site.content.header.hiddenNav ?? []).includes(key)).map((key) => (
            <a key={key} href={sectionHref(key)} className={`rounded-full px-3 py-1.5 text-sm ${headerInk ? "text-white/80 hover:text-white" : "text-muted-foreground hover:text-foreground"}`}>
              {t(`websiteBuilder.section.${key}`)}
            </a>
          ))}
          {site.content.header.items.map((item) => {
            const href = item.action === "products"
              ? websiteStorefrontHref(site.slug, "shop", preview)
              : item.action === "restaurant"
                ? websiteStorefrontHref(site.slug, "order", preview)
                : item.action === "booking" || item.action === "none" || item.action === "url"
                  ? homeHref
                  : sectionHref(item.action);
            return (
              <a key={item.id} href={href} className={`rounded-full px-3 py-1.5 text-sm ${headerInk ? "text-white/80 hover:text-white" : "text-muted-foreground hover:text-foreground"}`}>
                {item.label}
              </a>
            );
          })}
        </nav>
        <div className="ms-auto flex max-w-full flex-wrap items-center gap-2">
          {shopOn ? (
            <a href={websiteStorefrontHref(site.slug, "shop", preview)} className={site.content.shop.style === "soft" ? "inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-medium" : commerceClass} style={site.content.shop.style !== "soft" && accent ? { background: accent } : undefined}>
              <ShoppingBag className="size-4" aria-hidden />
              {site.content.shop.label || t("websiteShop.button")}
            </a>
          ) : null}
          {restaurantOn ? (
            <a href={websiteStorefrontHref(site.slug, "order", preview)} className={site.content.restaurant.orderButton.style === "soft" ? "inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-medium" : commerceClass} style={site.content.restaurant.orderButton.style !== "soft" && accent ? { background: accent } : undefined}>
              <UtensilsCrossed className="size-4" aria-hidden />
              {site.content.restaurant.orderButton.label || t("websiteOrder.button")}
            </a>
          ) : null}
          {bookingOn ? (
            onBook ? (
              <button type="button" className={commerceClass} style={accent ? { background: accent } : undefined} onClick={onBook}>
                <Calendar className="size-4" aria-hidden />
                {site.content.booking.cta || t("websiteBuilder.visitor.book")}
              </button>
            ) : (
              <a href={site.bookingPath || `/book/${site.slug}`} className={commerceClass} style={accent ? { background: accent } : undefined}>
                <Calendar className="size-4" aria-hidden />
                {site.content.booking.cta || t("websiteBuilder.visitor.book")}
              </a>
            )
          ) : null}
          <button type="button" aria-label={t("websiteRestaurant.cart")} className={`relative inline-flex size-10 items-center justify-center rounded-full ${headerInk ? "border border-white/80 bg-white/15 text-white" : "border bg-background text-foreground"}`} onClick={onCart}>
            <ShoppingBag className="size-4" aria-hidden />
            {cartCount > 0 ? <span className="absolute -end-1 -top-1 flex size-5 items-center justify-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground">{cartCount}</span> : null}
          </button>
        </div>
      </div>
    </header>
  );
}
