import { useEffect, useState } from "react";
import { useRoute } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Pencil } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { WebsiteChatBubble } from "@/components/website/website-chat-bubble";
import { WebsiteServiceBooking } from "@/components/website/website-service-booking";
import { usePortalProfile } from "@/lib/customer-portal/hooks";
import { orderedPreviewHours, WebsiteVisitorBody } from "@/components/website/website-visitor-body";
import { supabase } from "@/lib/supabase";
import { dedupeWebsiteCatalogItems, parseWebsiteProducts, websiteCatalogImages, type WebsitePreviewProduct } from "@/lib/website/website-model";
import { catalogCustomerOriginalPrice, catalogCustomerUnitPrice, catalogTypeSupportsVariants, normalizeProductVariants } from "@workspace/product-platform";
import { loadWebsiteStorefront } from "@/lib/website/website-storefront";
import { loadPreviewRestaurantOptions } from "@/lib/website/website-preview-menu";
import {
  resolveRestaurantMenuDisplayCurrency,
  restaurantMenuItemDisplayCurrency,
} from "@/lib/restaurants/restaurant-menu-display-currency";
import { readIsoCurrency } from "@/lib/website/module-currency";
import { fetchRestaurantWebsiteMenu } from "@/lib/website/restaurant-website-api";
import { parseRestaurantWebsiteMenu } from "@/lib/website/restaurant-website-menu";
import { loadWebsiteBookingCatalog } from "@/lib/website/website-booking-catalog";

export function PublicCompanyWebsitePage() {
  const [, params] = useRoute("/site/:slug");
  const slug = params?.slug ?? "";
  const { t, i18n } = useTranslation("common");
  const profile = usePortalProfile(slug);
  const apiBaseUrl = String(import.meta.env?.VITE_API_SERVER_URL ?? "").trim();
  const [bookingOpen, setBookingOpen] = useState(false);
  const [bookingServiceId, setBookingServiceId] = useState<string | null>(null);
  const [restaurantBranchId, setRestaurantBranchId] = useState<string | null>(null);
  const [contactPrefill, setContactPrefill] = useState<{ text: string; nonce: number } | null>(null);
  const query = useQuery({
    queryKey: ["public-website", slug],
    enabled: Boolean(slug),
    queryFn: () => loadWebsiteStorefront(slug),
  });
  const site = query.data?.site ?? null;
  const preview = Boolean(query.data?.preview);
  const companyId = query.data?.companyId ?? profile.data?.companyId ?? null;
  const catalog = useQuery({
    queryKey: ["website-booking-catalog", companyId],
    enabled: Boolean(companyId),
    queryFn: () => loadWebsiteBookingCatalog(companyId!),
  });
  const productsQuery = useQuery({
    queryKey: ["public-website-products", slug],
    enabled: Boolean(slug && site && (site.sections.products || site.content.shop.enabled)),
    queryFn: async () => {
      if (preview && companyId) {
        const { data, error } = await supabase
          .from("catalog_products")
          .select("id, name, description, base_price, offer_enabled, offer_original_price, offer_price, currency, image_urls, price_tax_mode, tax_percent, metadata, product_type")
          .eq("company_id", companyId)
          .eq("is_active", true)
          .is("deleted_at", null)
          .or("product_type.is.null,product_type.neq.restaurant_menu")
          .order("name")
          .limit(48);
        if (error) throw new Error(error.message);
        return (data ?? []).map((row) => {
          const imageUrls = websiteCatalogImages(row.image_urls);
          return {
            id: String(row.id),
            name: String(row.name ?? ""),
            description: String(row.description ?? ""),
            price: catalogCustomerUnitPrice({
              basePrice: Number(row.base_price) || 0,
              offerEnabled: row.offer_enabled === true,
              offerOriginalPrice: row.offer_original_price == null ? null : Number(row.offer_original_price),
              offerPrice: row.offer_price == null ? null : Number(row.offer_price),
              priceTaxMode: row.price_tax_mode,
              taxPercent: Number(row.tax_percent) || 0,
            }),
            originalPrice: catalogCustomerOriginalPrice({
              basePrice: Number(row.base_price) || 0,
              offerEnabled: row.offer_enabled === true,
              offerOriginalPrice: row.offer_original_price == null ? null : Number(row.offer_original_price),
              offerPrice: row.offer_price == null ? null : Number(row.offer_price),
              priceTaxMode: row.price_tax_mode,
              taxPercent: Number(row.tax_percent) || 0,
            }),
            offerEnabled: row.offer_enabled === true,
            currency: String(row.currency || "").trim().toUpperCase(),
            imageUrl: imageUrls[0] ?? null,
            imageUrls,
            variants: catalogTypeSupportsVariants(row.product_type)
              ? normalizeProductVariants(
                  row.metadata && typeof row.metadata === "object" ? (row.metadata as { variants?: unknown }).variants : null,
                )
              : undefined,
          };
        }).filter((product) => /^[A-Z]{3}$/.test(product.currency));
      }
      const { data, error } = await supabase.rpc("website_public_products", { p_slug: slug });
      if (error) throw new Error(error.message);
      return parseWebsiteProducts(data);
    },
  });
  const restaurantMenuQuery = useQuery({
    queryKey: ["public-website-restaurant-menu", slug, i18n.language, preview, companyId, restaurantBranchId],
    enabled: Boolean(slug && site && (preview || site.sections.restaurant || site.content.restaurant.orderButton.enabled)),
    queryFn: async () => {
      if (preview && companyId) {
        const { data, error } = await supabase
          .from("catalog_products")
          .select("id, name, description, base_price, offer_enabled, offer_original_price, offer_price, currency, image_urls, price_tax_mode, tax_percent, category_id")
          .eq("company_id", companyId)
          .eq("is_active", true)
          .eq("product_type", "restaurant_menu")
          .is("deleted_at", null)
          .order("name")
          .limit(600);
        if (error) throw new Error(error.message);
        const options = await loadPreviewRestaurantOptions(companyId);
        const items = dedupeWebsiteCatalogItems((data ?? []).map((row) => {
          const imageUrls = websiteCatalogImages(row.image_urls);
          const id = String(row.id);
          return {
            id,
            categoryId: typeof row.category_id === "string" ? row.category_id : null,
            name: String(row.name ?? ""),
            description: String(row.description ?? ""),
            price: catalogCustomerUnitPrice({
              basePrice: Number(row.base_price) || 0,
              offerEnabled: row.offer_enabled === true,
              offerOriginalPrice: row.offer_original_price == null ? null : Number(row.offer_original_price),
              offerPrice: row.offer_price == null ? null : Number(row.offer_price),
              priceTaxMode: row.price_tax_mode,
              taxPercent: Number(row.tax_percent) || 0,
            }),
            originalPrice: catalogCustomerOriginalPrice({
              basePrice: Number(row.base_price) || 0,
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
          };
        }), site?.content.restaurant.homepageIds ?? []);
        const { data: branchSettings } = await supabase
          .from("restaurant_branch_settings")
          .select("branch_id, currency, accepting_orders")
          .eq("company_id", companyId);
        const selected = (branchSettings ?? []).find((row) => String(row.branch_id) === restaurantBranchId);
        const previewCurrency = resolveRestaurantMenuDisplayCurrency({
          selectedBranchCurrency: selected?.currency,
          branchCurrencies: (branchSettings ?? []).map((row) => row.currency),
          itemCurrencies: items.map((item) => item.currency),
        });
        const previewBranches = (branchSettings ?? []).map((row) => row.currency);
        if (!previewCurrency && items.some((item) => !readIsoCurrency(item.currency))) {
          throw new Error("currency_unavailable");
        }
        return {
          companyName: site?.name || "",
          currency: previewCurrency || readIsoCurrency(items[0]?.currency) || "",
          branches: [],
          categories: [],
          items: items.map((item) => ({
            ...item,
            currency: restaurantMenuItemDisplayCurrency(item.currency, previewCurrency, previewBranches),
          })),
        };
      }
      const lang = (i18n.language || "en").slice(0, 2);
      if (apiBaseUrl) {
        const result = await fetchRestaurantWebsiteMenu({
          apiBaseUrl,
          slug,
          lang,
          branchId: restaurantBranchId,
        });
        if (!result.ok) throw new Error(result.error);
        const menu = parseRestaurantWebsiteMenu(result.value);
        if (!menu) throw new Error("currency_mismatch");
        return { ...menu, items: dedupeWebsiteCatalogItems(menu.items, site?.content.restaurant.homepageIds ?? []) };
      }
      const { data, error } = await supabase.rpc("website_public_restaurant_menu", {
        p_slug: slug,
        p_language: lang,
        p_branch_id: restaurantBranchId,
      });
      if (error) throw new Error(error.message);
      const menu = parseRestaurantWebsiteMenu(data);
      if (!menu) throw new Error("currency_mismatch");
      return { ...menu, items: dedupeWebsiteCatalogItems(menu.items, site?.content.restaurant.homepageIds ?? []) };
    },
  });

  useEffect(() => {
    if (restaurantBranchId || !restaurantMenuQuery.data?.branches.length) return;
    const next = restaurantMenuQuery.data.branches.find((branch) => branch.acceptingOrders) ?? restaurantMenuQuery.data.branches[0];
    if (next?.id) setRestaurantBranchId(next.id);
  }, [restaurantBranchId, restaurantMenuQuery.data]);

  useEffect(() => {
    const hash = window.location.hash.replace(/^#/, "");
    if (!hash.startsWith("website-") || query.isLoading || !site) return;
    const timer = window.setTimeout(() => document.getElementById(hash)?.scrollIntoView({ behavior: "smooth", block: "start" }), 80);
    return () => window.clearTimeout(timer);
  }, [query.isLoading, site]);

  if (query.isLoading) {
    return <div className="flex min-h-screen items-center justify-center text-sm">{t("common.loading")}</div>;
  }
  if (!site) {
    return (
      <div className="flex min-h-screen items-center justify-center p-6 text-center text-sm">
        {t("websiteBuilder.visitor.notFound")}
      </div>
    );
  }

  const restaurantState = restaurantMenuQuery.isError ? "error" : restaurantMenuQuery.isLoading ? "loading" : "ready";

  return (
    <div className="min-h-screen bg-background text-foreground">
      {preview ? (
        <a href="/dashboard/website" title={t("websiteBuilder.builder.previewEdit")} aria-label={t("websiteBuilder.builder.previewEdit")} className="fixed right-4 top-24 z-40 inline-flex size-11 items-center justify-center rounded-full border bg-background text-foreground shadow-lg">
          <Pencil className="size-4" aria-hidden />
        </a>
      ) : null}
      <WebsiteVisitorBody
        mode={preview ? "preview" : "published"}
        model={{
          companyName: site.name,
          logoUrl: site.branding.logoUrl,
          coverImageUrl: site.branding.coverImageUrl || site.coverImageUrl,
          primaryColor: site.branding.primaryColor,
          headline: site.headline,
          description: site.description,
          sections: site.sections,
          services: site.services.map((service) => ({
            id: service.id,
            name: service.name,
            description: service.description,
            durationMinutes: service.durationMinutes,
            priceCents: service.priceCents,
            currency: service.currency,
          })),
          locationLine: [site.location.address, site.location.city].filter(Boolean).join(" · ") || null,
          branchLines: (catalog.data?.branches ?? []).map((branch) => branch.line).filter(Boolean),
          products: productsQuery.data ?? [],
          restaurantMenu: restaurantMenuQuery.data ?? null,
          restaurantState,
          restaurantSlug: site.slug,
          restaurantCommerce: preview && query.data?.access.restaurants !== false,
          commerceAccess: query.data?.access,
          apiBaseUrl,
          restaurantBranchId,
          hours: orderedPreviewHours(site.workingHours),
          gallery: site.gallery,
          content: site.content,
        }}
        onBook={(serviceId) => { setBookingServiceId(serviceId); setBookingOpen(true); }}
        productsState={productsQuery.isError ? "error" : productsQuery.isLoading ? "loading" : "ready"}
        onRestaurantRetry={() => { void restaurantMenuQuery.refetch(); }}
        onRestaurantBranch={(next) => setRestaurantBranchId(next || null)}
        onProductContact={(product: WebsitePreviewProduct) =>
          setContactPrefill((current) => ({
            text: t("websiteBuilder.visitor.productInquiry", { name: product.name }),
            nonce: (current?.nonce ?? 0) + 1,
          }))}
        contact={<ContactForm slug={site.slug} prefill={contactPrefill} />}
      />
      <WebsiteServiceBooking
        companyId={profile.data?.companyId ?? null}
        serviceId={bookingServiceId}
        serviceName={site.services.find((service) => service.id === bookingServiceId)?.name ?? ""}
        services={site.services.map((service) => ({ id: service.id, name: service.name }))}
        open={bookingOpen}
        onOpenChange={(open) => { setBookingOpen(open); if (!open) setBookingServiceId(null); }}
        onServiceChange={setBookingServiceId}
      />
      {site.chat && apiBaseUrl ? (
        <WebsiteChatBubble
          apiBaseUrl={apiBaseUrl}
          publicKey={site.chat.publicKey}
          greeting={site.chat.greeting}
          assistant={site.chat.assistant}
          anchor={site.content.chat.anchor}
          side={site.content.chat.side}
        />
      ) : null}
      {site.chat && !apiBaseUrl ? (
        <div className="fixed bottom-4 inset-inline-end-4 z-40 max-w-sm rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-950 shadow-sm dark:text-amber-100">
          {t("websiteBuilder.visitor.chatApiMissing")}
        </div>
      ) : null}
    </div>
  );
}

function ContactForm({ slug, prefill }: { slug: string; prefill?: { text: string; nonce: number } | null }) {
  const { t } = useTranslation("common");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [message, setMessage] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [errorKey, setErrorKey] = useState("invalid");

  // A product question replaces the text the visitor has not typed yet and never discards typed text.
  useEffect(() => {
    if (!prefill) return;
    setMessage((current) => {
      if (!current.trim()) return prefill.text;
      return current.includes(prefill.text) ? current : `${current.trimEnd()}\n${prefill.text}`;
    });
    setState((current) => (current === "sent" ? "idle" : current));
  }, [prefill]);

  const submit = async () => {
    setState("sending");
    const { error } = await supabase.rpc("website_public_submit_contact", {
      p_slug: slug,
      p_name: name,
      p_email: email,
      p_phone: phone,
      p_message: message,
    });
    if (error) {
      const text = error.message;
      setErrorKey(text.includes("rate_limited") ? "rate_limited" : text.includes("unavailable") ? "unavailable" : "invalid");
      setState("error");
      return;
    }
    setState("sent");
  };

  if (state === "sent") {
    return <p className="text-sm">{t("websiteBuilder.visitor.contactSent")}</p>;
  }

  return (
    <section className="max-w-lg space-y-3">
      <div className="space-y-2">
        <Label htmlFor="site-name">{t("websiteBuilder.visitor.name")}</Label>
        <Input id="site-name" value={name} onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="site-email">{t("websiteBuilder.visitor.email")}</Label>
        <Input id="site-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="site-phone">{t("websiteBuilder.visitor.phone")}</Label>
        <Input id="site-phone" value={phone} onChange={(event) => setPhone(event.target.value)} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="site-message">{t("websiteBuilder.visitor.message")}</Label>
        <Textarea id="site-message" value={message} onChange={(event) => setMessage(event.target.value)} />
      </div>
      {state === "error" ? <p className="text-sm text-destructive">{t(`websiteBuilder.visitor.${errorKey}`)}</p> : null}
      <Button type="button" disabled={state === "sending"} onClick={() => void submit()}>
        {t("websiteBuilder.visitor.sendContact")}
      </Button>
    </section>
  );
}
