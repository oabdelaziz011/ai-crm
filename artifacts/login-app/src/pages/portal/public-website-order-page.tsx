import { useEffect, useState } from "react";
import { useRoute } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { WebsiteRestaurantSection } from "@/components/website/website-restaurant-section";
import { supabase } from "@/lib/supabase";
import { dedupeWebsiteCatalogItems, websiteCatalogImages, websiteRestaurantOrderOpen } from "@/lib/website/website-model";
import { loadPreviewProductCategories, loadPreviewRestaurantOptions, preferWebsiteMenuCategories } from "@/lib/website/website-preview-menu";
import { Pencil } from "lucide-react";
import { WebsiteStorefrontHeader } from "@/components/website/website-storefront-header";
import { catalogCustomerOriginalPrice, catalogCustomerUnitPrice } from "@workspace/product-platform";
import { fetchRestaurantWebsiteMenu } from "@/lib/website/restaurant-website-api";
import { parseRestaurantWebsiteMenu, type RestaurantWebsiteMenu } from "@/lib/website/restaurant-website-menu";
import { assertCurrencyMatch, readIsoCurrency } from "@/lib/website/module-currency";
import {
  resolveRestaurantMenuDisplayCurrency,
  restaurantMenuItemDisplayCurrency,
} from "@/lib/restaurants/restaurant-menu-display-currency";
import { loadWebsiteStorefront } from "@/lib/website/website-storefront";
import { websitePageBackground, websiteReadableColor } from "@/lib/website/website-backgrounds";

export function PublicWebsiteOrderPage() {
  const [, params] = useRoute("/site/:slug/order");
  const slug = params?.slug ?? "";
  const { t, i18n } = useTranslation("common");
  const apiBaseUrl = String(import.meta.env?.VITE_API_SERVER_URL ?? "").trim();
  const [cartOpen, setCartOpen] = useState(false);
  const [cartCount, setCartCount] = useState(0);
  const [branchId, setBranchId] = useState<string | null>(null);
  const siteQuery = useQuery({ queryKey: ["public-website-storefront", slug], enabled: Boolean(slug), queryFn: () => loadWebsiteStorefront(slug) });
  const site = siteQuery.data?.site ?? null;
  const orderOn = Boolean(site && siteQuery.data?.access.restaurants && (websiteRestaurantOrderOpen(site.content, site.sections.restaurant) || siteQuery.data?.preview));
  const focusItemId = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("item");
  const preview = Boolean(siteQuery.data?.preview);
  const menuQuery = useQuery({
    queryKey: ["public-website-restaurant-menu", slug, i18n.language, preview, siteQuery.data?.companyId, focusItemId, branchId],
    enabled: Boolean(slug && orderOn),
    queryFn: async () => {
      if (preview && siteQuery.data?.companyId) {
        const { data, error } = await supabase
          .from("catalog_products")
          .select("id, name, description, base_price, offer_enabled, offer_original_price, offer_price, currency, image_urls, price_tax_mode, tax_percent, category_id")
          .eq("company_id", siteQuery.data.companyId)
          .eq("is_active", true)
          .eq("product_type", "restaurant_menu")
          .is("deleted_at", null)
          .order("name")
          .limit(600);
        if (error) throw new Error(error.message);
        const [options, categoryNames, taxResult] = await Promise.all([
          loadPreviewRestaurantOptions(siteQuery.data.companyId),
          loadPreviewProductCategories(siteQuery.data.companyId),
          supabase.from("restaurant_settings").select("tax_enabled, tax_mode, tax_percent").eq("company_id", siteQuery.data.companyId).maybeSingle(),
        ]);
        if (taxResult.error) throw new Error(taxResult.error.message);
        const taxEnabled = taxResult.data?.tax_enabled === true;
        const taxMode = taxResult.data?.tax_mode === "exclusive" || taxResult.data?.tax_mode === "inclusive" ? taxResult.data.tax_mode : null;
        const taxPercent = taxEnabled ? Number(taxResult.data?.tax_percent) || 0 : 0;
        const [{ data: branchRows }, { data: settingRows }, { data: zoneRows }] = await Promise.all([
          supabase.from("branches").select("id, name, address_line1, city, country").eq("company_id", siteQuery.data.companyId).eq("status", "active").is("deleted_at", null),
          supabase.from("restaurant_branch_settings").select("branch_id, pickup_enabled, delivery_enabled, accepting_orders, online_payment_enabled, currency").eq("company_id", siteQuery.data.companyId),
          supabase.from("restaurant_delivery_zones").select("id, branch_id, name, delivery_fee, coverage_kind, coverage, is_active, sort_order").eq("company_id", siteQuery.data.companyId).eq("is_active", true).order("sort_order"),
        ]);
        const settings = new Map((settingRows ?? []).map((row) => [String(row.branch_id), row]));
        const branches = (branchRows ?? []).map((row) => {
          const setting = settings.get(String(row.id));
          const deliveryEnabled = setting?.delivery_enabled === true;
          return {
            id: String(row.id),
            name: String(row.name ?? ""),
            address: [row.address_line1, row.city, row.country].filter(Boolean).join(", ") || null,
            latitude: null,
            longitude: null,
            pickupEnabled: setting?.pickup_enabled === true,
            deliveryEnabled,
            acceptingOrders: setting?.accepting_orders === true,
            onlinePaymentEnabled: setting?.online_payment_enabled === true,
            currency: readIsoCurrency(setting?.currency),
            deliveryZones: deliveryEnabled ? (zoneRows ?? []).flatMap((zone) => zone.branch_id === row.id ? [{
              id: String(zone.id),
              name: String(zone.name ?? ""),
              fee: Number(zone.delivery_fee) || 0,
              coverageKind: typeof zone.coverage_kind === "string" ? zone.coverage_kind : null,
              coverage: zone.coverage ?? null,
            }] : []) : [],
          };
        });
        const selectedCurrency = readIsoCurrency(settings.get(branchId ?? "")?.currency);
        const overrideRows = branchId
          ? (await supabase.from("restaurant_branch_item_overrides").select("product_id, price_override, is_available, is_listed").eq("company_id", siteQuery.data.companyId).eq("branch_id", branchId)).data ?? []
          : [];
        const overrides = new Map(overrideRows.map((row) => [String(row.product_id), row]));
        const items = dedupeWebsiteCatalogItems(preferWebsiteMenuCategories((data ?? []).flatMap((row) => {
          const imageUrls = websiteCatalogImages(row.image_urls);
          const id = String(row.id);
          const override = overrides.get(id);
          if (override && (override.is_available === false || override.is_listed === false)) return [];
          const categoryId = typeof row.category_id === "string" ? row.category_id : null;
          const base = override?.price_override != null ? Number(override.price_override) : Number(row.base_price) || 0;
          return [{
            id,
            categoryId,
            name: String(row.name ?? ""),
            description: String(row.description ?? ""),
            price: catalogCustomerUnitPrice({
              basePrice: Number(row.base_price) || 0,
              regularPrice: base,
              offerEnabled: row.offer_enabled === true,
              offerOriginalPrice: row.offer_original_price == null ? null : Number(row.offer_original_price),
              offerPrice: row.offer_price == null ? null : Number(row.offer_price),
              priceTaxMode: row.price_tax_mode,
              taxPercent: Number(row.tax_percent) || 0,
            }),
            originalPrice: catalogCustomerOriginalPrice({
              basePrice: Number(row.base_price) || 0,
              regularPrice: base,
              offerEnabled: row.offer_enabled === true,
              offerOriginalPrice: row.offer_original_price == null ? null : Number(row.offer_original_price),
              offerPrice: row.offer_price == null ? null : Number(row.offer_price),
              priceTaxMode: row.price_tax_mode,
              taxPercent: Number(row.tax_percent) || 0,
            }),
            offerEnabled: row.offer_enabled === true,
            currency: readIsoCurrency(row.currency) ?? "",
            imageUrls,
            availableAtBranch: true,
            variants: options.get(id)?.variants ?? [],
            modifiers: options.get(id)?.modifiers ?? [],
          }];
        })), focusItemId ? [focusItemId] : []);
        const previewBranches = [...settings.values()].map((row) => row.currency);
        const previewCurrency = resolveRestaurantMenuDisplayCurrency({
          selectedBranchCurrency: selectedCurrency,
          branchCurrencies: previewBranches,
          itemCurrencies: items.map((item) => item.currency),
        });
        if (!previewCurrency && items.some((item) => !readIsoCurrency(item.currency))) {
          throw new Error("currency_unavailable");
        }
        const pricedItems = items.map((item) => ({
          ...item,
          currency: restaurantMenuItemDisplayCurrency(item.currency, previewCurrency, previewBranches),
        }));
        const used = new Set(pricedItems.flatMap((item) => item.categoryId ? [item.categoryId] : []));
        return {
          companyName: site?.name || "",
          currency: previewCurrency || readIsoCurrency(pricedItems[0]?.currency) || "",
          branches,
          categories: [...categoryNames.entries()].flatMap(([id, name], index) => used.has(id) ? [{ id, name, description: "", sortOrder: index }] : []),
          items: pricedItems,
          taxMode: taxPercent > 0 ? taxMode : null,
          taxPercent,
        } satisfies RestaurantWebsiteMenu & { taxMode: "inclusive" | "exclusive" | null; taxPercent: number };
      }
      const lang = (i18n.language || "en").slice(0, 2);
      const loaded = apiBaseUrl
        ? await fetchRestaurantWebsiteMenu({ apiBaseUrl, slug, lang, branchId }).then((result) => {
          if (!result.ok) throw new Error(result.error);
          return parseRestaurantWebsiteMenu(result.value);
        })
        : await supabase.rpc("website_public_restaurant_menu", { p_slug: slug, p_language: lang, p_branch_id: branchId }).then(({ data, error }) => {
          if (error) throw new Error(error.message);
          return parseRestaurantWebsiteMenu(data);
        });
      if (!loaded) throw new Error("currency_mismatch");
      if (branchId) {
        const branchCurrency = loaded.branches.find((branch) => branch.id === branchId)?.currency;
        if (branchCurrency) assertCurrencyMatch(loaded.currency, branchCurrency);
      }
      return { ...loaded, items: dedupeWebsiteCatalogItems(loaded.items, focusItemId ? [focusItemId] : []) };
    },
  });

  useEffect(() => {
    if (branchId || !menuQuery.data?.branches.length) return;
    const next = menuQuery.data.branches.find((branch) => branch.acceptingOrders) ?? menuQuery.data.branches[0];
    if (next?.id) setBranchId(next.id);
  }, [branchId, menuQuery.data]);

  if (siteQuery.isLoading) return <div className="flex min-h-screen items-center justify-center text-sm">{t("common.loading")}</div>;
  if (!site || !orderOn) {
    return <div className="flex min-h-screen items-center justify-center p-6 text-sm">{t("websiteOrder.unavailable")}</div>;
  }

  const state = menuQuery.isError ? "error" : menuQuery.isLoading ? "loading" : "ready";

  return (
    <div className="min-h-screen overflow-x-hidden" dir={i18n.dir()} style={{ ...websitePageBackground(site.content.appearance), color: websiteReadableColor(site.content.appearance.text, site.content.appearance.backgroundId) }}>
      {preview ? (
        <a href="/dashboard/website" title={t("websiteBuilder.builder.previewEdit")} aria-label={t("websiteBuilder.builder.previewEdit")} className="fixed right-4 top-24 z-40 inline-flex size-11 items-center justify-center rounded-full border bg-background text-foreground shadow-lg">
          <Pencil className="size-4" aria-hidden />
        </a>
      ) : null}
      <WebsiteStorefrontHeader
        site={site}
        preview={preview}
        cartCount={cartCount}
        access={siteQuery.data?.access}
        onCart={() => setCartOpen(true)}
      />
      <main className="w-full px-3 py-6 sm:px-5 lg:px-6">
        <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{site.content.restaurant.orderButton.label || t("websiteOrder.title")}</h1>
            <p className="mt-1 text-sm opacity-80">{t("websiteOrder.subtitle")}</p>
          </div>
        </div>
        <WebsiteRestaurantSection
          presentation={site.content.restaurant}
          mode="published"
          storefront
          previewCart={preview}
          menu={menuQuery.data ?? null}
          menuState={state}
          slug={site.slug}
          apiBaseUrl={apiBaseUrl}
          branchId={branchId}
          onBranchChange={(next) => { if (!cartCount) setBranchId(next || null); }}
          onRetry={() => { void menuQuery.refetch(); }}
          focusItemId={focusItemId}
          accent={site.content.appearance.primary || site.branding.primaryColor || undefined}
          logoUrl={site.branding.logoUrl}
          companyName={site.name}
          cartOpen={cartOpen}
          onCartOpenChange={setCartOpen}
          onCartCount={setCartCount}
        />
      </main>
    </div>
  );
}
