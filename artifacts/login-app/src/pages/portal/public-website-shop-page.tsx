import { useEffect, useMemo, useState } from "react";
import { useRoute } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Minus, Pencil, Plus } from "lucide-react";
import { loadPreviewProductCategories } from "@/lib/website/website-preview-menu";
import { ProductPhoto, formatMoney } from "@/components/website/website-product-showcase";
import { OfferPriceText } from "@/components/products/product-offer-fields";
import {
  WebsiteProductVariantPicker,
  websiteProductPhotos,
  websiteProductVariants,
} from "@/components/website/website-product-variants";
import {
  catalogTypeSupportsVariants,
  normalizeProductVariants,
  productVariantLabel,
  productVariantSelectionReady,
  productVariantsAreEmpty,
} from "@workspace/product-platform";
import { WebsiteStorefrontHeader } from "@/components/website/website-storefront-header";
import { supabase } from "@/lib/supabase";
import { parseWebsiteProducts, websiteCatalogImages, websiteShopOpen, type WebsitePreviewProduct } from "@/lib/website/website-model";
import { catalogCustomerOriginalPrice, catalogCustomerUnitPrice } from "@workspace/product-platform";
import { loadWebsiteStorefront, paginateWebsiteItems, WEBSITE_SHOP_CATALOG_LIMIT } from "@/lib/website/website-storefront";
import { websitePageBackground, websiteReadableColor } from "@/lib/website/website-backgrounds";
import { loadPublicPaymentOptions, startPublicCompanyCheckout } from "@/lib/payments/company-payments-api";
import { readIsoCurrency } from "@/lib/website/module-currency";

type CartLine = {
  product: WebsitePreviewProduct;
  quantity: number;
  colorId: string | null;
  sizeId: string | null;
};

function cartLineKey(line: Pick<CartLine, "product" | "colorId" | "sizeId">): string {
  return `${line.product.id}:${line.colorId ?? ""}:${line.sizeId ?? ""}`;
}

export function PublicWebsiteShopPage() {
  const [, params] = useRoute("/site/:slug/shop");
  const slug = params?.slug ?? "";
  const { t, i18n } = useTranslation("common");
  const [category, setCategory] = useState("all");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [checkout, setCheckout] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [zoneId, setZoneId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<"cash" | "online">("cash");
  const [choices, setChoices] = useState<Record<string, { colorId: string | null; sizeId: string | null }>>({});

  const siteQuery = useQuery({ queryKey: ["public-website-storefront", slug], enabled: Boolean(slug), queryFn: () => loadWebsiteStorefront(slug) });
  const site = siteQuery.data?.site ?? null;
  const shopOn = Boolean(site && siteQuery.data?.access.products && websiteShopOpen(site.content, site.sections.products));
  const paymentOptionsQuery = useQuery({
    queryKey: ["public-website-payment-options", slug],
    enabled: Boolean(slug && shopOn),
    queryFn: () => loadPublicPaymentOptions(slug),
  });
  const onlinePaymentEnabled = paymentOptionsQuery.data?.products === true;
  const focusProductId = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("product");
  const productsQuery = useQuery({
    queryKey: ["public-website-shop", slug, siteQuery.data?.preview, siteQuery.data?.companyId],
    enabled: Boolean(slug && shopOn),
    queryFn: async () => {
      if (siteQuery.data?.preview && siteQuery.data.companyId) {
        const { data, error: queryError } = await supabase
          .from("catalog_products")
          .select("id, name, description, base_price, offer_enabled, offer_original_price, offer_price, currency, image_urls, price_tax_mode, tax_percent, category_id, metadata, product_type")
          .eq("company_id", siteQuery.data.companyId)
          .eq("is_active", true)
          .is("deleted_at", null)
          .or("product_type.is.null,product_type.neq.restaurant_menu")
          .order("name")
          .limit(WEBSITE_SHOP_CATALOG_LIMIT);
        if (queryError) throw new Error(queryError.message);
        const categoryNames = await loadPreviewProductCategories(siteQuery.data.companyId);
        return (data ?? []).flatMap((row) => {
          const currency = readIsoCurrency(row.currency);
          if (!currency) return [];
          const imageUrls = websiteCatalogImages(row.image_urls);
          const categoryId = typeof row.category_id === "string" ? row.category_id : null;
          const category = categoryId ? categoryNames.get(categoryId) ?? "" : "";
          const variants = catalogTypeSupportsVariants(row.product_type)
            ? normalizeProductVariants(
                row.metadata && typeof row.metadata === "object" ? (row.metadata as { variants?: unknown }).variants : null,
              )
            : { colors: [], sizes: [], combinations: [] };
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
            currency,
            imageUrl: imageUrls[0] ?? null,
            imageUrls,
            categoryId,
            categoryName: category || null,
            variants: variants.colors.length || variants.sizes.length ? variants : undefined,
          } satisfies WebsitePreviewProduct;
        });
      }
      const { data, error: queryError } = await supabase.rpc("website_public_products", { p_slug: slug });
      if (queryError) throw new Error(queryError.message);
      return parseWebsiteProducts(data, WEBSITE_SHOP_CATALOG_LIMIT);
    },
  });
  const zonesQuery = useQuery({
    queryKey: ["public-website-shop-zones", slug, siteQuery.data?.preview, siteQuery.data?.companyId],
    enabled: Boolean(slug && shopOn),
    queryFn: async () => {
      if (siteQuery.data?.preview && siteQuery.data.companyId) {
        const { data, error: queryError } = await supabase
          .from("company_delivery_zones")
          .select("id, zone_name, governorate, delivery_fee, aliases")
          .eq("company_id", siteQuery.data.companyId)
          .eq("enabled", true)
          .order("governorate");
        if (queryError) throw new Error(queryError.message);
        return (data ?? []).map((row) => ({
          id: String(row.id),
          name: String(row.zone_name ?? ""),
          governorate: String(row.governorate ?? ""),
          fee: Number(row.delivery_fee) || 0,
          aliases: Array.isArray(row.aliases) ? row.aliases.map(String) : [],
        }));
      }
      const { data, error: queryError } = await supabase.rpc("website_public_shop_zones", { p_slug: slug });
      if (queryError) throw new Error(queryError.message);
      return Array.isArray(data) ? data as { id: string; name: string; governorate: string; fee: number; aliases?: string[] }[] : [];
    },
  });

  const products = productsQuery.data ?? [];
  const categories = useMemo(() => {
    const names = new Map<string, string>();
    for (const product of products) {
      if (product.categoryId && product.categoryName) names.set(product.categoryId, product.categoryName);
    }
    return [...names.entries()];
  }, [products]);
  const needle = query.trim().toLowerCase();
  const filtered = products.filter((product) => {
    if (category !== "all" && product.categoryId !== category) return false;
    if (!needle) return true;
    return `${product.name} ${product.description} ${product.categoryName ?? ""}`.toLowerCase().includes(needle);
  });
  const paged = paginateWebsiteItems(filtered, page);
  useEffect(() => { setPage(1); }, [category, query]);
  useEffect(() => {
    if (!focusProductId || productsQuery.isLoading) return;
    const index = filtered.findIndex((product) => product.id === focusProductId);
    if (index >= 0) setPage(Math.floor(index / 12) + 1);
  }, [focusProductId, productsQuery.isLoading, filtered]);
  const count = cart.reduce((sum, line) => sum + line.quantity, 0);
  const subtotal = cart.reduce((sum, line) => sum + line.product.price * line.quantity, 0);
  const zone = (zonesQuery.data ?? []).find((item) => item.id === zoneId);
  const currency = cart[0]?.product.currency || products[0]?.currency || "";

  const choiceFor = (productId: string) => choices[productId] ?? { colorId: null, sizeId: null };
  const add = (product: WebsitePreviewProduct, colorId: string | null = null, sizeId: string | null = null) => {
    const variants = websiteProductVariants(product);
    if (!productVariantsAreEmpty(variants) && !productVariantSelectionReady(variants, colorId, sizeId)) {
      setError(t("websiteShop.chooseVariant"));
      return;
    }
    if (cart.some((line) => line.product.currency !== product.currency)) {
      setError(t("websiteShop.mixedCurrency"));
      return;
    }
    setError(null);
    const next = { product, colorId, sizeId };
    setCart((current) => {
      const existing = current.find((line) => cartLineKey(line) === cartLineKey(next));
      if (existing) {
        return current.map((line) => cartLineKey(line) === cartLineKey(next) ? { ...line, quantity: Math.min(99, line.quantity + 1) } : line);
      }
      return [...current, { ...next, quantity: 1 }];
    });
  };
  const removeOne = (lineKey: string) => {
    setCart((current) => current.flatMap((line) => cartLineKey(line) === lineKey ? (line.quantity > 1 ? [{ ...line, quantity: line.quantity - 1 }] : []) : [line]));
  };

  const addressInZone = (value: string, selected: { name: string; governorate: string; aliases?: string[] }) => {
    const haystack = value.trim().toLowerCase();
    return [selected.name, selected.governorate, ...(selected.aliases ?? [])]
      .map((part) => part.trim().toLowerCase())
      .filter(Boolean)
      .some((part) => haystack.includes(part));
  };

  const submit = async () => {
    if (!name.trim() || phone.trim().length < 6) {
      setError(t("websiteShop.invalid"));
      return;
    }
    if (!address.trim()) {
      setError(t("websiteShop.addressRequired"));
      return;
    }
    if ((zonesQuery.data ?? []).length > 0 && !zoneId) {
      setError(t("websiteShop.zoneRequired"));
      return;
    }
    if (zone && !addressInZone(address, zone)) {
      setError(t("websiteShop.outsideZone"));
      return;
    }
    setBusy(true);
    setError(null);
    const payOnline = onlinePaymentEnabled && paymentMethod === "online";
    const { data, error: submitError } = await supabase.rpc("website_public_shop_checkout", {
      p_slug: slug,
      p_customer_name: name,
      p_customer_phone: phone,
      p_customer_email: email,
      p_address: address,
      p_zone_id: zoneId || null,
      p_items: cart.map((line) => ({
        product_id: line.product.id,
        quantity: line.quantity,
        color_id: line.colorId,
        size_id: line.sizeId,
      })),
      p_fingerprint: crypto.randomUUID(),
      p_payment_method: payOnline ? "online" : "cash_on_delivery",
    });
    if (submitError) {
      setBusy(false);
      const message = submitError.message;
      setError(message.includes("rate_limited") ? t("websiteShop.rateLimited") : message.includes("stock") ? t("websiteShop.stock") : message.includes("variant") ? t("websiteShop.chooseVariant") : message.includes("currency") ? t("websiteShop.currencyMismatch") : message.includes("payment_unavailable") ? t("websiteShop.onlineUnavailable") : t("websiteShop.failed"));
      return;
    }
    const orderNumber = data && typeof data === "object" && "orderNumber" in data ? String((data as { orderNumber: unknown }).orderNumber ?? "") : "";
    const orderId = data && typeof data === "object" && "orderId" in data ? String((data as { orderId: unknown }).orderId ?? "") : "";
    if (payOnline && orderId) {
      try {
        const checkoutUrl = await startPublicCompanyCheckout({ path: "shop-checkout", slug, targetId: orderId, phone });
        window.location.assign(checkoutUrl);
        return;
      } catch (paymentError) {
        setBusy(false);
        setError(
          paymentError instanceof Error && paymentError.message === "currency_unsupported"
            ? t("websiteShop.currencyUnsupported")
            : t("websiteShop.onlineUnavailable"),
        );
        setDone(orderNumber);
        setCart([]);
        setCheckout(false);
        return;
      }
    }
    setBusy(false);
    setDone(orderNumber);
    setCart([]);
    setCheckout(false);
  };

  if (siteQuery.isLoading) return <div className="flex min-h-screen items-center justify-center text-sm">{t("common.loading")}</div>;
  if (!site || !shopOn) {
    return <div className="flex min-h-screen items-center justify-center p-6 text-sm">{t("websiteShop.unavailable")}</div>;
  }

  const accent = site.content.appearance.primary || site.branding.primaryColor || "#0f766e";
  const preview = Boolean(siteQuery.data?.preview);

  return (
    <div className="min-h-screen overflow-x-hidden text-foreground" dir={i18n.dir()} style={{ ...websitePageBackground(site.content.appearance), color: websiteReadableColor(site.content.appearance.text, site.content.appearance.backgroundId) }}>
      {preview ? (
        <a href="/dashboard/website" title={t("websiteBuilder.builder.previewEdit")} aria-label={t("websiteBuilder.builder.previewEdit")} className="fixed right-4 top-24 z-40 inline-flex size-11 items-center justify-center rounded-full border bg-background text-foreground shadow-lg">
          <Pencil className="size-4" aria-hidden />
        </a>
      ) : null}
      <WebsiteStorefrontHeader
        site={site}
        preview={preview}
        cartCount={count}
        access={siteQuery.data?.access}
        onCart={() => setCheckout(true)}
      />
      <main className="w-full px-3 py-6 sm:px-5 lg:px-6">
        <div className="mb-5">
          <h1 className="text-2xl font-semibold tracking-tight">{site.content.shop.label || t("websiteShop.title")}</h1>
          <p className="mt-1 text-sm opacity-80">{t("websiteShop.subtitle")}</p>
        </div>
        {done ? <p className="mb-6 rounded-2xl border bg-background/90 px-4 py-3 text-sm text-foreground">{t("websiteShop.placed", { number: done })}</p> : null}
        <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("websiteShop.search")} className="h-11 max-w-xl bg-background text-foreground" />
          <p className="text-sm opacity-80">{t("websiteShop.results", { count: filtered.length })}</p>
        </div>
        <div className="mb-6 flex flex-wrap gap-2">
          <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${category === "all" ? "bg-foreground text-background" : "bg-background/80 text-foreground"}`} onClick={() => setCategory("all")}>{t("websiteShop.all")}</button>
          {categories.map(([id, label]) => (
            <button key={id} type="button" className={`rounded-full px-3 py-1.5 text-sm ${category === id ? "bg-foreground text-background" : "bg-background/80 text-foreground"}`} onClick={() => setCategory(id)}>{label}</button>
          ))}
        </div>
        {productsQuery.isLoading ? <p className="text-sm text-muted-foreground">{t("websiteBuilder.visitor.productsLoading")}</p> : null}
        {productsQuery.isSuccess && filtered.length === 0 ? <p className="rounded-3xl border bg-background/80 px-5 py-10 text-center text-sm text-muted-foreground">{t("websiteShop.empty")}</p> : null}
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
          {paged.rows.map((product) => {
            const choice = choiceFor(product.id);
            const variants = websiteProductVariants(product);
            const hasVariants = !productVariantsAreEmpty(variants);
            const quantity = cart
              .filter((line) => line.product.id === product.id && (!hasVariants || (line.colorId === choice.colorId && line.sizeId === choice.sizeId)))
              .reduce((sum, line) => sum + line.quantity, 0);
            const lineKey = cartLineKey({ product, colorId: hasVariants ? choice.colorId : null, sizeId: hasVariants ? choice.sizeId : null });
            return (
            <li key={product.id} id={`shop-product-${product.id}`} className={`grid content-start overflow-hidden rounded-xl border bg-background text-foreground shadow-sm ${focusProductId === product.id ? "border-primary ring-2 ring-primary/40" : "border-border/60"}`}>
              <div className="relative aspect-[4/3] overflow-hidden bg-muted">
                <ProductPhoto name={product.name} images={websiteProductPhotos(product, choice.colorId)} accent={accent} className="h-full w-full object-cover" />
                {quantity > 0 ? <span className="absolute start-2 top-2 rounded-full bg-primary px-2 py-0.5 text-xs font-semibold text-primary-foreground">{quantity}</span> : null}
              </div>
              <div className="grid gap-2 p-3">
                <p className="text-xs font-medium uppercase tracking-[0.16em] text-muted-foreground">{product.categoryName || t("websiteShop.uncategorized")}</p>
                <h2 className="font-medium leading-snug">{product.name}</h2>
                {product.description ? <p className="line-clamp-2 text-sm text-muted-foreground">{product.description}</p> : null}
                <p className="text-sm font-semibold tabular-nums">
                  {product.price > 0 ? (
                    <OfferPriceText
                      price={product.price}
                      originalPrice={product.originalPrice}
                      offerEnabled={product.offerEnabled}
                      format={(amount) => formatMoney(amount, product.currency, i18n.language)}
                    />
                  ) : null}
                </p>
                {hasVariants ? (
                  <WebsiteProductVariantPicker
                    product={product}
                    colorId={choice.colorId}
                    sizeId={choice.sizeId}
                    language={i18n.language}
                    onColor={(colorId) => setChoices((current) => ({ ...current, [product.id]: { colorId, sizeId: null } }))}
                    onSize={(sizeId) => setChoices((current) => ({ ...current, [product.id]: { colorId: choice.colorId, sizeId } }))}
                  />
                ) : null}
                <div className="flex items-center gap-2">
                  <Button type="button" size="icon" variant="outline" className="size-9" disabled={quantity < 1} aria-label={t("restaurantPos.decrease")} onClick={() => removeOne(lineKey)}>
                    <Minus className="size-4" />
                  </Button>
                  <span className="min-w-6 text-center text-sm font-semibold">{quantity}</span>
                  <Button
                    type="button"
                    size="icon"
                    className="size-9"
                    disabled={quantity >= 99 || (hasVariants && !productVariantSelectionReady(variants, choice.colorId, choice.sizeId))}
                    aria-label={t("restaurantPos.increase")}
                    style={{ background: accent }}
                    onClick={() => add(product, hasVariants ? choice.colorId : null, hasVariants ? choice.sizeId : null)}
                  >
                    <Plus className="size-4" />
                  </Button>
                </div>
              </div>
            </li>
            );
          })}
        </ul>
        {paged.pages > 1 ? (
          <div className="mt-8 flex items-center justify-center gap-3">
            <Button type="button" variant="outline" disabled={paged.page <= 1} onClick={() => setPage(paged.page - 1)}>{t("websiteShop.previous")}</Button>
            <span className="text-sm text-muted-foreground">{t("websiteShop.page", { page: paged.page, pages: paged.pages })}</span>
            <Button type="button" variant="outline" disabled={paged.page >= paged.pages} onClick={() => setPage(paged.page + 1)}>{t("websiteShop.next")}</Button>
          </div>
        ) : null}
      </main>
      <Dialog open={checkout} onOpenChange={setCheckout}>
        <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto text-foreground">
          <DialogHeader>
            <div className="flex items-center gap-3">
              {site.branding.logoUrl ? (
                <img src={site.branding.logoUrl} alt="" className="size-12 rounded-full object-cover" />
              ) : (
                <span className="flex size-12 items-center justify-center rounded-full text-base font-semibold text-white" style={{ background: accent }}>
                  {(site.name || "?").trim().charAt(0).toUpperCase()}
                </span>
              )}
              <div>
                <DialogTitle>{t("websiteShop.cart")}</DialogTitle>
                <DialogDescription>{site.name}</DialogDescription>
              </div>
            </div>
          </DialogHeader>
            <ul className="mt-2 max-h-56 space-y-3 overflow-y-auto">
              {cart.length === 0 ? <li className="text-sm text-muted-foreground">{t("websiteShop.emptyCart")}</li> : null}
              {cart.map((line) => {
                const label = productVariantLabel(websiteProductVariants(line.product), line.colorId, line.sizeId);
                const photo = websiteProductPhotos(line.product, line.colorId)[0];
                return (
                <li key={cartLineKey(line)} className="flex items-center justify-between gap-3 rounded-2xl border px-3 py-2 text-sm">
                  <span className="flex min-w-0 items-center gap-3">
                    {photo ? <img src={photo} alt="" className="size-12 rounded-xl object-cover" /> : null}
                    <span className="min-w-0">
                      <span className="block truncate">{line.product.name}</span>
                      {label ? <span className="block truncate text-xs text-muted-foreground">{label}</span> : null}
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    <button type="button" onClick={() => removeOne(cartLineKey(line))}>−</button>
                    <span>{line.quantity}</span>
                    <button type="button" onClick={() => add(line.product, line.colorId, line.sizeId)}>+</button>
                    <OfferPriceText
                      price={line.product.price * line.quantity}
                      originalPrice={line.product.originalPrice == null ? null : line.product.originalPrice * line.quantity}
                      offerEnabled={line.product.offerEnabled}
                      format={(amount) => formatMoney(amount, line.product.currency, i18n.language)}
                    />
                  </span>
                </li>
                );
              })}
            </ul>
            <div className="space-y-3 border-t pt-4">
              <p className="flex justify-between text-sm"><span>{t("websiteShop.subtotal")}</span><span>{formatMoney(subtotal, currency, i18n.language)}</span></p>
              <p className="flex justify-between text-sm"><span>{t("websiteShop.deliveryFee")}</span><span>{formatMoney(Number(zone?.fee) || 0, currency, i18n.language)}</span></p>
              <p className="flex justify-between text-sm font-semibold"><span>{t("websiteShop.total")}</span><span>{formatMoney(subtotal + (Number(zone?.fee) || 0), currency, i18n.language)}</span></p>
              {(zonesQuery.data ?? []).length > 0 ? (
                <label className="block space-y-2 text-sm">
                  <span>{t("websiteShop.zone")}</span>
                  <select className="flex h-9 w-full rounded-md border px-3" value={zoneId} onChange={(event) => setZoneId(event.target.value)}>
                    <option value="">{t("websiteShop.chooseZone")}</option>
                    {(zonesQuery.data ?? []).map((item) => <option key={item.id} value={item.id}>{[item.governorate, item.name].filter(Boolean).join(" · ")}</option>)}
                  </select>
                </label>
              ) : null}
              <div className="space-y-2">
                <Label htmlFor="shop-address">{t("websiteShop.address")}</Label>
                <Input id="shop-address" value={address} onChange={(event) => setAddress(event.target.value)} />
                <p className="text-sm text-muted-foreground">{t("websiteShop.addressHint")}</p>
              </div>
              <div className="space-y-2">
                <Label htmlFor="shop-name">{t("websiteBuilder.visitor.name")}</Label>
                <Input id="shop-name" value={name} onChange={(event) => setName(event.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="shop-phone">{t("websiteBuilder.visitor.phone")}</Label>
                <Input id="shop-phone" value={phone} onChange={(event) => setPhone(event.target.value)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="shop-email">{t("websiteBuilder.visitor.email")}</Label>
                <Input id="shop-email" value={email} onChange={(event) => setEmail(event.target.value)} />
              </div>
              {onlinePaymentEnabled ? (
                <fieldset className="space-y-2 text-sm">
                  <legend className="font-medium">{t("websiteShop.paymentMethod")}</legend>
                  <label className="flex items-center gap-2">
                    <input type="radio" name="shop-payment" checked={paymentMethod === "cash"} onChange={() => setPaymentMethod("cash")} />
                    {t("websiteShop.cash")}
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="radio" name="shop-payment" checked={paymentMethod === "online"} onChange={() => setPaymentMethod("online")} />
                    {t("websiteShop.online")}
                  </label>
                </fieldset>
              ) : null}
              {error ? <p className="text-sm text-destructive">{error}</p> : null}
              <Button type="button" className="w-full" disabled={busy || cart.length === 0} onClick={() => void submit()}>{t("websiteShop.placeOrder")}</Button>
            </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
