import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import {
  confirmRestaurantWebsiteCheckout,
  createRestaurantWebsiteCart,
  createRestaurantWebsiteSession,
  mutateRestaurantWebsiteCart,
  priceRestaurantWebsiteCart,
  setRestaurantWebsiteFulfillment,
  trackRestaurantWebsiteOrder,
  type RestaurantWebsiteResult,
  type RestaurantWebsiteSession,
} from "@/lib/website/restaurant-website-api";
import {
  parseRestaurantWebsiteCart,
  parseRestaurantWebsiteOrder,
  parseRestaurantWebsitePricing,
  type RestaurantWebsiteCart,
  type RestaurantWebsiteMenu,
  type RestaurantWebsiteMenuItem,
  type RestaurantWebsiteOptionGroup,
  type RestaurantWebsiteOrder,
  type RestaurantWebsitePricing,
} from "@/lib/website/restaurant-website-menu";
import type { WebsiteRestaurantContent } from "@/lib/website/website-model";
import { RestaurantMap } from "@/components/restaurants/restaurant-map";
import {
  searchRestaurantPlaces,
  type RestaurantLatLng,
} from "@/lib/restaurants/restaurant-geo";

const fieldClass = "flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm";

type Failure = { ok: false; error: string; status: number };

function isFailure(value: unknown): value is Failure {
  return Boolean(value && typeof value === "object" && "ok" in value && (value as { ok: unknown }).ok === false);
}

function sessionExpired(result: Failure): boolean {
  return result.status === 401 || result.error === "session_expired" || result.error === "session_required";
}

function formatServerAmount(amount: number | null, currency: string, language: string): string {
  if (amount == null || !Number.isFinite(amount)) return "";
  const code = /^[A-Z]{3}$/i.test(currency) ? currency.toUpperCase() : "USD";
  try {
    return new Intl.NumberFormat(language, { style: "currency", currency: code }).format(amount);
  } catch {
    return `${amount} ${code}`;
  }
}

function selectionProblem(item: RestaurantWebsiteMenuItem, variantId: string | null, modifierIds: string[]): string | null {
  for (const group of item.variants) {
    const chosenHere = group.options.some((option) => option.id === variantId);
    if ((group.required || group.minSelect > 0) && !chosenHere) return "variant_required";
    if (chosenHere && (1 < group.minSelect || 1 > group.maxSelect)) return "variant_selection_invalid";
  }
  for (const group of item.modifiers) {
    const count = group.options.filter((option) => modifierIds.includes(option.id)).length;
    if (count < group.minSelect || count > group.maxSelect) return "modifier_selection_invalid";
  }
  return null;
}

function toggleModifier(group: RestaurantWebsiteOptionGroup, optionId: string, current: string[]): string[] {
  const inGroup = new Set(group.options.map((option) => option.id));
  const selected = current.filter((id) => inGroup.has(id));
  if (selected.includes(optionId)) return current.filter((id) => id !== optionId);
  if (group.maxSelect <= 1) return [...current.filter((id) => !inGroup.has(id)), optionId];
  if (selected.length >= group.maxSelect) return current;
  return [...current, optionId];
}

function ServerTotals({
  currency,
  subtotal,
  deliveryFee,
  taxAmount,
  total,
  language,
  labels,
}: {
  currency: string;
  subtotal: number | null;
  deliveryFee: number | null;
  taxAmount: number | null;
  total: number | null;
  language: string;
  labels: { subtotal: string; deliveryFee: string; tax: string; total: string };
}) {
  const rows = [
    [labels.subtotal, subtotal],
    [labels.deliveryFee, deliveryFee],
    [labels.tax, taxAmount],
    [labels.total, total],
  ] as const;
  return (
    <dl className="space-y-1 text-sm">
      {rows.map(([label, amount]) => (
        <div key={label} className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className={label === labels.total ? "font-semibold" : ""}>{formatServerAmount(amount, currency, language) || "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

export function WebsiteRestaurantSection({
  presentation,
  mode,
  menu,
  menuState,
  slug,
  apiBaseUrl,
  branchId: _branchId,
  onBranchChange: _onBranchChange,
  onRetry,
  accent,
}: {
  presentation: WebsiteRestaurantContent;
  mode: "preview" | "published";
  menu: RestaurantWebsiteMenu | null;
  menuState: "loading" | "error" | "ready";
  slug: string;
  apiBaseUrl: string;
  branchId: string | null;
  onBranchChange?: (branchId: string) => void;
  onRetry?: () => void;
  accent?: string;
}) {
  const { t, i18n } = useTranslation("common");
  const language = i18n.language || "en";
  const [cartOpen, setCartOpen] = useState(false);
  const [activeItem, setActiveItem] = useState<RestaurantWebsiteMenuItem | null>(null);
  const [variantId, setVariantId] = useState<string | null>(null);
  const [modifierIds, setModifierIds] = useState<string[]>([]);
  const [instructions, setInstructions] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [cart, setCart] = useState<RestaurantWebsiteCart | null>(null);
  const [pricing, setPricing] = useState<RestaurantWebsitePricing | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [sessionExpiredFlag, setSessionExpiredFlag] = useState(false);
  const [method, setMethod] = useState<"pickup" | "delivery">("pickup");
  const [paymentMethod, setPaymentMethod] = useState<"cash" | "online">("cash");
  const [zoneId, setZoneId] = useState("");
  const [line1, setLine1] = useState("");
  const [city, setCity] = useState("");
  const [customerPoint, setCustomerPoint] = useState<RestaurantLatLng | null>(null);
  const [routedBranch, setRoutedBranch] = useState(false);
  const [coverageMessage, setCoverageMessage] = useState<string | null>(null);
  const [placeSearch, setPlaceSearch] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [confirmation, setConfirmation] = useState<{ order: RestaurantWebsiteOrder | null; trackingToken: string | null; paymentLinkUnavailable: boolean } | null>(null);
  const [trackRef, setTrackRef] = useState("");
  const [trackToken, setTrackToken] = useState("");
  const [tracked, setTracked] = useState<RestaurantWebsiteOrder | null>(null);
  const [trackError, setTrackError] = useState<string | null>(null);
  const sessionRef = useRef<RestaurantWebsiteSession | null>(null);
  const cartRef = useRef<RestaurantWebsiteCart | null>(null);
  const idempotencyRef = useRef(crypto.randomUUID());
  const branches = menu?.branches ?? [];
  const pickupEnabled = branches.some((item) => item.acceptingOrders && item.pickupEnabled);
  const deliveryEnabled = branches.some((item) => item.acceptingOrders && item.deliveryEnabled);
  const mapCenter = branches.find((item) => item.latitude != null && item.longitude != null);
  const branch = branches.find((item) => item.id === cart?.branchId) ?? null;
  const branchKey = `${pickupEnabled}:${deliveryEnabled}`;

  useEffect(() => {
    if (pickupEnabled) setMethod("pickup");
    else if (deliveryEnabled) setMethod("delivery");
    setZoneId("");
  }, [branchKey, pickupEnabled, deliveryEnabled]);

  useEffect(() => {
    if (mode !== "published" || !slug || !apiBaseUrl) return;
    const params = new URLSearchParams(window.location.search);
    const orderRef = params.get("order") || params.get("orderRef") || "";
    const token = params.get("token") || "";
    if (!orderRef || !token) return;
    setTrackRef(orderRef);
    setTrackToken(token);
    const cleaned = new URL(window.location.href);
    cleaned.searchParams.delete("token");
    window.history.replaceState(null, "", cleaned.toString());
    void lookup(orderRef, token);
    // The public link is the only input. lookup reads the latest slug and API base.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, slug, apiBaseUrl]);

  const rememberCart = (next: RestaurantWebsiteCart | null) => {
    if (next?.id !== cartRef.current?.id) idempotencyRef.current = crypto.randomUUID();
    cartRef.current = next;
    setCart(next);
  };

  const markExpired = () => {
    sessionRef.current = null;
    rememberCart(null);
    setPricing(null);
    setRoutedBranch(false);
    setSessionExpiredFlag(true);
    setErrorCode("session_expired");
  };

  const fail = (error: unknown) => {
    if (isFailure(error)) {
      if (sessionExpired(error)) markExpired();
      else setErrorCode(error.error || "unavailable");
      return;
    }
    setErrorCode("unavailable");
  };

  async function unwrap<T>(result: RestaurantWebsiteResult<T>): Promise<T> {
    if (!result.ok) {
      if (sessionExpired(result)) markExpired();
      throw result;
    }
    return result.value;
  }

  async function ensureSession(): Promise<RestaurantWebsiteSession> {
    if (!apiBaseUrl) throw { ok: false, error: "api_missing", status: 503 } satisfies Failure;
    if (sessionRef.current) return sessionRef.current;
    const created = await unwrap(await createRestaurantWebsiteSession({ apiBaseUrl, slug }));
    sessionRef.current = created;
    setSessionExpiredFlag(false);
    return created;
  }

  async function ensureCart(): Promise<RestaurantWebsiteCart> {
    const current = cartRef.current;
    if (current) return current;
    const sess = await ensureSession();
    const created = await unwrap(await createRestaurantWebsiteCart({
      apiBaseUrl,
      slug,
      csrfToken: sess.csrfToken,
    }));
    const parsed = parseRestaurantWebsiteCart(created);
    if (!parsed) throw { ok: false, error: "unavailable", status: 503 } satisfies Failure;
    rememberCart(parsed);
    return parsed;
  }

  async function reprice(csrfToken: string) {
    const priced = await unwrap(await priceRestaurantWebsiteCart({ apiBaseUrl, slug, csrfToken }));
    const next = parseRestaurantWebsitePricing(priced);
    setPricing(next);
    return next;
  }

  async function refreshCart(value: unknown, csrfToken: string) {
    const parsed = parseRestaurantWebsiteCart(value);
    if (parsed) rememberCart(parsed);
    if (parsed && parsed.items.length > 0) await reprice(csrfToken);
    else setPricing(null);
  }

  function openItem(item: RestaurantWebsiteMenuItem) {
    setActiveItem(item);
    setVariantId(null);
    setModifierIds([]);
    setInstructions("");
    setQuantity(1);
    setErrorCode(null);
  }

  async function addActiveItem() {
    if (!activeItem) return;
    if (!pickupEnabled && !deliveryEnabled) {
      setErrorCode("not_accepting");
      return;
    }
    const problem = selectionProblem(activeItem, variantId, modifierIds);
    if (problem) {
      setErrorCode(problem);
      return;
    }
    setBusy(true);
    setErrorCode(null);
    try {
      await ensureCart();
      const sess = await ensureSession();
      const next = await unwrap(await mutateRestaurantWebsiteCart({
        apiBaseUrl,
        slug,
        csrfToken: sess.csrfToken,
        action: "add",
        productId: activeItem.id,
        quantity,
        variantId,
        modifierIds,
        specialInstructions: instructions.trim() || null,
      }));
      await refreshCart(next, sess.csrfToken);
      setActiveItem(null);
      setCartOpen(true);
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  }

  async function changeItem(itemId: string, nextQuantity: number, specialInstructions: string | null, variant: string | null, modifiers: string[]) {
    setBusy(true);
    setErrorCode(null);
    try {
      const sess = await ensureSession();
      const action = nextQuantity < 1 ? "remove" : "update";
      const next = await unwrap(await mutateRestaurantWebsiteCart({
        apiBaseUrl,
        slug,
        csrfToken: sess.csrfToken,
        action,
        itemId,
        quantity: action === "remove" ? undefined : nextQuantity,
        variantId: variant,
        modifierIds: modifiers,
        specialInstructions,
      }));
      await refreshCart(next, sess.csrfToken);
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  }

  async function applyWebsitePoint(point: RestaurantLatLng) {
    setCustomerPoint(point);
    setCoverageMessage(null);
    await syncFulfillment(method, zoneId, line1, city, point);
  }

  async function syncFulfillment(nextMethod: "pickup" | "delivery", _nextZone: string, addressLine: string, addressCity: string, point: RestaurantLatLng | null = customerPoint) {
    if (!cartRef.current) return;
    if (!point) return;
    setBusy(true);
    setErrorCode(null);
    try {
      const sess = await ensureSession();
      const next = await unwrap(await setRestaurantWebsiteFulfillment({
        apiBaseUrl,
        slug,
        csrfToken: sess.csrfToken,
        method: nextMethod,
        deliveryZoneId: null,
        deliveryAddress: {
          line1: addressLine.trim(),
          city: addressCity.trim(),
          latitude: point.lat,
          longitude: point.lng,
        },
      }));
      const parsed = parseRestaurantWebsiteCart(next);
      if (parsed) rememberCart(parsed);
      setRoutedBranch(true);
      await reprice(sess.csrfToken);
    } catch (error) {
      setRoutedBranch(false);
      fail(error);
    } finally {
      setBusy(false);
    }
  }

  async function placeOrder() {
    if (!cartRef.current || cartRef.current.items.length === 0) return;
    if (!name.trim() || !phone.trim()) {
      setErrorCode("invalid_guest_contact");
      return;
    }
    if (email.trim() && !/^[^@\s]+@[^@\s]+$/.test(email.trim())) {
      setErrorCode("invalid_guest_contact");
      return;
    }
    if (!customerPoint) {
      setErrorCode("delivery_location_required");
      return;
    }
    if (method === "delivery" && !line1.trim()) {
      setErrorCode("delivery_zone_required");
      return;
    }
    setBusy(true);
    setErrorCode(null);
    try {
      const sess = await ensureSession();
      const fulfillment = {
        method,
        deliveryZoneId: null,
        deliveryAddress: {
          line1: line1.trim(),
          city: city.trim(),
          latitude: customerPoint.lat,
          longitude: customerPoint.lng,
        },
      };
      await unwrap(await setRestaurantWebsiteFulfillment({
        apiBaseUrl,
        slug,
        csrfToken: sess.csrfToken,
        ...fulfillment,
      }));
      await reprice(sess.csrfToken);
      const confirmed = await unwrap(await confirmRestaurantWebsiteCheckout({
        apiBaseUrl,
        slug,
        csrfToken: sess.csrfToken,
        idempotencyKey: idempotencyRef.current,
        guestContact: { name: name.trim(), phone: phone.trim(), email: email.trim() || null },
        fulfillment,
        paymentMethod,
        returnUrl: window.location.href,
      }));
      const order = parseRestaurantWebsiteOrder(confirmed.order);
      setConfirmation({
        order,
        trackingToken: confirmed.trackingToken,
        paymentLinkUnavailable: paymentMethod === "online" && !confirmed.checkoutUrl,
      });
      if (order?.orderNumber) setTrackRef(order.orderNumber);
      if (confirmed.trackingToken) setTrackToken(confirmed.trackingToken);
      if (paymentMethod === "online" && confirmed.checkoutUrl) {
        window.location.assign(confirmed.checkoutUrl);
        return;
      }
      rememberCart(null);
      setPricing(null);
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  }

  async function lookup(orderRef: string, token: string) {
    if (!apiBaseUrl) {
      setTrackError("api_missing");
      return;
    }
    setBusy(true);
    setTrackError(null);
    try {
      const result = await trackRestaurantWebsiteOrder({ apiBaseUrl, slug, orderRef, token });
      if (!result.ok) {
        setTracked(null);
        setTrackError(result.error || "order_not_found");
        return;
      }
      setTracked(parseRestaurantWebsiteOrder(result.value));
    } catch {
      setTrackError("unavailable");
    } finally {
      setBusy(false);
    }
  }

  const errorText = (code: string | null) => code
    ? t(`websiteRestaurant.error.${code}`, { defaultValue: t("websiteRestaurant.error.unavailable") })
    : null;
  const statusText = (code: string | null) => code
    ? t(`websiteRestaurant.status.${code}`, { defaultValue: code })
    : "";

  if (mode === "preview") {
    return (
      <div dir={i18n.dir()}>
        <h2 className="text-xl font-semibold">{t("websiteBuilder.section.restaurant")}</h2>
        <p className="mt-3 text-sm text-muted-foreground">{t("websiteRestaurant.previewEmpty")}</p>
      </div>
    );
  }

  const categories = [...(menu?.categories ?? [])].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
  const items = menu?.items ?? [];
  const uncategorized = items.filter((item) => !item.categoryId || !categories.some((category) => category.id === item.categoryId));
  const groups = [
    ...categories.map((category) => ({ category, items: items.filter((item) => item.categoryId === category.id) })),
    ...(uncategorized.length ? [{ category: null, items: uncategorized }] : []),
  ].filter((group) => group.items.length > 0);
  const currency = menu?.currency || "USD";
  const count = cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;

  return (
    <div dir={i18n.dir()} className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold">{t("websiteBuilder.section.restaurant")}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{t("websiteRestaurant.codOnly")}</p>
        </div>
        <Button type="button" variant="outline" onClick={() => setCartOpen(true)}>
          {t("websiteRestaurant.cart")}{count > 0 ? ` (${count})` : ""}
        </Button>
      </div>

      {sessionExpiredFlag ? (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          <p>{t("websiteRestaurant.sessionExpired")}</p>
          <Button type="button" size="sm" className="mt-2" variant="outline" onClick={() => { sessionRef.current = null; setSessionExpiredFlag(false); setErrorCode(null); }}>
            {t("websiteRestaurant.startAgain")}
          </Button>
        </div>
      ) : null}
      {errorCode ? <p className="text-sm text-destructive" role="alert">{errorText(errorCode)}</p> : null}

      {routedBranch && branch?.name ? <p className="text-sm text-muted-foreground">{branch.name}</p> : null}

      {menuState === "loading" ? <p className="text-sm text-muted-foreground">{t("websiteRestaurant.loading")}</p> : null}
      {menuState === "error" ? (
        <div className="space-y-2">
          <p className="text-sm text-destructive">{t("websiteRestaurant.loadError")}</p>
          {onRetry ? <Button type="button" size="sm" variant="outline" onClick={onRetry}>{t("websiteRestaurant.retry")}</Button> : null}
        </div>
      ) : null}
      {menuState === "ready" && items.length === 0 ? <p className="text-sm text-muted-foreground">{t("websiteRestaurant.empty")}</p> : null}

      {groups.map((group) => (
        <section key={group.category?.id ?? "menu"} className="space-y-3">
          <h3 className="text-lg font-medium">{group.category?.name ?? t("websiteRestaurant.uncategorized")}</h3>
          {group.category?.description ? <p className="text-sm text-muted-foreground">{group.category.description}</p> : null}
          <ul className={presentation.layout === "list" ? "space-y-3" : "grid gap-3 sm:grid-cols-2"}>
            {group.items.map((item) => {
              const image = item.imageUrls[0];
              const listed = presentation.showPrices ? formatServerAmount(item.price, item.currency || currency, language) : "";
              const unavailable = item.availableAtBranch === false;
              return (
                <li key={item.id} className="overflow-hidden rounded-2xl border border-border bg-card">
                  {presentation.showImages && image ? <img src={image} alt="" className="aspect-[4/3] w-full object-cover" /> : null}
                  <div className="space-y-2 p-4">
                    <div className="font-medium">{item.name}</div>
                    {item.description ? <p className="line-clamp-3 text-sm text-muted-foreground">{item.description}</p> : null}
                    {listed ? <p className="text-sm font-semibold" style={accent ? { color: accent } : undefined}>{listed}</p> : null}
                    {unavailable ? <p className="text-xs text-muted-foreground">{t("websiteRestaurant.unavailable")}</p> : null}
                    <Button type="button" size="sm" disabled={unavailable || busy} onClick={() => openItem(item)} style={accent ? { background: accent } : undefined}>
                      {t("websiteRestaurant.choose")}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      <TrackPanel
        orderRef={trackRef}
        token={trackToken}
        tracked={tracked}
        error={errorText(trackError)}
        busy={busy}
        language={language}
        statusText={statusText}
        onOrderRef={setTrackRef}
        onToken={setTrackToken}
        onLookup={() => void lookup(trackRef.trim(), trackToken.trim())}
      />

      <Dialog open={Boolean(activeItem)} onOpenChange={(open) => { if (!open) setActiveItem(null); }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto">
          {activeItem ? (
            <>
              <DialogHeader>
                <DialogTitle>{activeItem.name}</DialogTitle>
                <DialogDescription>{activeItem.description || t("websiteRestaurant.chooseOptions")}</DialogDescription>
              </DialogHeader>
              <div className="space-y-4">
                {activeItem.variants.map((group) => (
                  <fieldset key={group.id} className="space-y-2">
                    <legend className="text-sm font-medium">{group.name}{group.required || group.minSelect > 0 ? ` · ${t("websiteRestaurant.required")}` : ""}</legend>
                    {group.options.map((option) => {
                      const listed = formatServerAmount(option.priceDelta, activeItem.currency || currency, language);
                      return (
                        <label key={option.id} className="flex items-center justify-between gap-3 text-sm">
                          <span className="flex items-center gap-2">
                            <input type="radio" name={`variant-${activeItem.id}`} checked={variantId === option.id} onChange={() => setVariantId(option.id)} />
                            {option.name}
                          </span>
                          {presentation.showPrices && listed ? <span className="text-muted-foreground">{option.priceDelta != null && option.priceDelta > 0 ? `+${listed}` : listed}</span> : null}
                        </label>
                      );
                    })}
                  </fieldset>
                ))}
                {activeItem.modifiers.map((group) => (
                  <fieldset key={group.id} className="space-y-2">
                    <legend className="text-sm font-medium">{group.name}</legend>
                    {group.options.map((option) => {
                      const listed = formatServerAmount(option.price, activeItem.currency || currency, language);
                      return (
                        <label key={option.id} className="flex items-center justify-between gap-3 text-sm">
                          <span className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={modifierIds.includes(option.id)}
                              onChange={() => setModifierIds((current) => toggleModifier(group, option.id, current))}
                            />
                            {option.name}
                          </span>
                          {presentation.showPrices && listed ? <span className="text-muted-foreground">{listed}</span> : null}
                        </label>
                      );
                    })}
                  </fieldset>
                ))}
                <label className="block space-y-1 text-sm">
                  <span>{t("websiteRestaurant.quantity")}</span>
                  <Input type="number" min={1} max={99} value={quantity} onChange={(event) => setQuantity(Math.min(99, Math.max(1, Number(event.target.value) || 1)))} />
                </label>
                <label className="block space-y-1 text-sm">
                  <span>{t("websiteRestaurant.specialInstructions")}</span>
                  <Textarea maxLength={500} value={instructions} onChange={(event) => setInstructions(event.target.value)} />
                </label>
                <Button type="button" disabled={busy} onClick={() => void addActiveItem()} style={accent ? { background: accent } : undefined}>
                  {t("websiteRestaurant.add")}
                </Button>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      <Sheet open={cartOpen} onOpenChange={setCartOpen}>
        <SheetContent className="w-full overflow-y-auto sm:max-w-md">
          <SheetHeader>
            <SheetTitle>{confirmation ? t("websiteRestaurant.confirmed") : t("websiteRestaurant.cart")}</SheetTitle>
            <SheetDescription>{t("websiteRestaurant.codOnly")}</SheetDescription>
          </SheetHeader>
          {confirmation ? (
            <div className="mt-4 space-y-3 text-sm">
              <p className="font-medium">{t("websiteRestaurant.orderRef", { ref: confirmation.order?.orderNumber ?? "" })}</p>
              {confirmation.paymentLinkUnavailable ? <p>{t("websiteRestaurant.onlinePaymentUnavailable")}</p> : null}
              {confirmation.order ? (
                <ServerTotals
                  currency={confirmation.order.currency || currency}
                  subtotal={confirmation.order.subtotal}
                  deliveryFee={confirmation.order.deliveryFee}
                  taxAmount={confirmation.order.taxAmount}
                  total={confirmation.order.total}
                  language={language}
                  labels={{
                    subtotal: t("websiteRestaurant.subtotal"),
                    deliveryFee: t("websiteRestaurant.deliveryFee"),
                    tax: t("websiteRestaurant.tax"),
                    total: t("websiteRestaurant.total"),
                  }}
                />
              ) : null}
              {confirmation.order?.orderNumber && confirmation.trackingToken ? (
                <a className="text-primary underline" href={trackingHref(confirmation.order.orderNumber, confirmation.trackingToken)}>
                  {t("websiteRestaurant.trackLink")}
                </a>
              ) : (
                <p className="text-muted-foreground">{t("websiteRestaurant.trackLater")}</p>
              )}
            </div>
          ) : (
            <div className="mt-4 space-y-4">
              {cart?.items.length ? cart.items.map((item) => {
                const line = pricing?.items.find((entry) => entry.cartItemId === item.id);
                const menuItem = items.find((entry) => entry.id === item.productId);
                const lineAmount = formatServerAmount(line?.lineSubtotal ?? null, line?.currency || pricing?.currency || currency, language);
                return (
                  <div key={item.id} className="space-y-2 rounded-xl border p-3 text-sm">
                    <div className="flex items-start justify-between gap-3">
                      <p className="font-medium">{line?.name || menuItem?.name || t("websiteRestaurant.item")}</p>
                      <p>{lineAmount || t("websiteRestaurant.pendingTotal")}</p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void changeItem(item.id, item.quantity - 1, item.specialInstructions, item.variantId, item.modifierIds)}>-</Button>
                      <span>{item.quantity}</span>
                      <Button type="button" size="sm" variant="outline" disabled={busy || item.quantity >= 99} onClick={() => void changeItem(item.id, item.quantity + 1, item.specialInstructions, item.variantId, item.modifierIds)}>+</Button>
                      <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => void changeItem(item.id, 0, null, item.variantId, item.modifierIds)}>{t("websiteRestaurant.remove")}</Button>
                    </div>
                    <Input
                      defaultValue={item.specialInstructions ?? ""}
                      maxLength={500}
                      placeholder={t("websiteRestaurant.specialInstructions")}
                      onBlur={(event) => {
                        const next = event.target.value.trim();
                        if (next === (item.specialInstructions ?? "")) return;
                        void changeItem(item.id, item.quantity, next || null, item.variantId, item.modifierIds);
                      }}
                    />
                  </div>
                );
              }) : <p className="text-sm text-muted-foreground">{t("websiteRestaurant.emptyCart")}</p>}

              {pricing ? (
                <ServerTotals
                  currency={pricing.currency || currency}
                  subtotal={pricing.subtotal}
                  deliveryFee={pricing.deliveryFee}
                  taxAmount={pricing.taxAmount}
                  total={pricing.total}
                  language={language}
                  labels={{
                    subtotal: t("websiteRestaurant.subtotal"),
                    deliveryFee: t("websiteRestaurant.deliveryFee"),
                    tax: t("websiteRestaurant.tax"),
                    total: t("websiteRestaurant.total"),
                  }}
                />
              ) : cart?.items.length ? <p className="text-sm text-muted-foreground">{t("websiteRestaurant.pendingTotal")}</p> : null}

              <fieldset className="space-y-2 text-sm">
                <legend className="font-medium">{t("websiteRestaurant.fulfillment")}</legend>
                {pickupEnabled ? (
                  <label className="flex items-center gap-2">
                    <input type="radio" name="fulfillment" checked={method === "pickup"} onChange={() => { setMethod("pickup"); void syncFulfillment("pickup", zoneId, line1, city); }} />
                    {t("websiteRestaurant.pickup")}
                  </label>
                ) : null}
                {deliveryEnabled ? (
                  <label className="flex items-center gap-2">
                    <input type="radio" name="fulfillment" checked={method === "delivery"} onChange={() => setMethod("delivery")} />
                    {t("websiteRestaurant.delivery")}
                  </label>
                ) : null}
              </fieldset>
              <div className="space-y-2">
                <p className="text-sm font-medium">{t("websiteRestaurant.pinLocation")}</p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <Input value={placeSearch} onChange={(event) => setPlaceSearch(event.target.value)} />
                  <Button type="button" variant="outline" onClick={() => {
                    void searchRestaurantPlaces(placeSearch, language.split("-")[0] ?? "en").then((hits) => {
                      const hit = hits[0];
                      if (hit) void applyWebsitePoint({ lat: hit.lat, lng: hit.lng });
                    }).catch(() => setErrorCode("unavailable"));
                  }}>{t("restaurantBranch.search")}</Button>
                </div>
                <RestaurantMap
                  center={customerPoint ?? { lat: Number(mapCenter?.latitude ?? 20), lng: Number(mapCenter?.longitude ?? 0) }}
                  marker={customerPoint}
                  heightClass="h-72"
                  onPick={(point) => { void applyWebsitePoint(point); }}
                />
                {coverageMessage ? <p className="text-sm text-destructive">{coverageMessage}</p> : null}
                {!customerPoint ? <p className="text-sm text-muted-foreground">{t("websiteRestaurant.locationRequired")}</p> : null}
              </div>
              {method === "delivery" ? (
                <div className="space-y-2">
                  <label className="block space-y-1 text-sm">
                    <span>{t("websiteRestaurant.address")}</span>
                    <Input value={line1} onChange={(event) => setLine1(event.target.value)} onBlur={() => void syncFulfillment("delivery", zoneId, line1, city)} />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>{t("websiteRestaurant.city")}</span>
                    <Input value={city} onChange={(event) => setCity(event.target.value)} onBlur={() => void syncFulfillment("delivery", zoneId, line1, city)} />
                  </label>
                </div>
              ) : null}
              <fieldset className="space-y-2 text-sm">
                <legend className="font-medium">{t("websiteRestaurant.paymentMethod")}</legend>
                <label className="flex items-center gap-2">
                  <input type="radio" name="payment" checked={paymentMethod === "cash"} onChange={() => setPaymentMethod("cash")} />
                  {t("websiteRestaurant.payCash")}
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" name="payment" checked={paymentMethod === "online"} onChange={() => setPaymentMethod("online")} />
                  {t("websiteRestaurant.payOnline")}
                </label>
                <p className="text-muted-foreground">{t("websiteRestaurant.onlinePaymentPendingNote")}</p>
              </fieldset>
              <label className="block space-y-1 text-sm">
                <span>{t("websiteRestaurant.name")}</span>
                <Input value={name} onChange={(event) => setName(event.target.value)} />
              </label>
              <label className="block space-y-1 text-sm">
                <span>{t("websiteRestaurant.phone")}</span>
                <Input value={phone} onChange={(event) => setPhone(event.target.value)} />
              </label>
              <label className="block space-y-1 text-sm">
                <span>{t("websiteRestaurant.emailOptional")}</span>
                <Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
              </label>
              <Button type="button" disabled={busy || !cart?.items.length} onClick={() => void placeOrder()} style={accent ? { background: accent } : undefined}>
                {busy ? t("websiteRestaurant.working") : t("websiteRestaurant.placeOrder")}
              </Button>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function trackingHref(orderNumber: string, token: string): string {
  const url = new URL(window.location.href);
  url.searchParams.set("order", orderNumber);
  url.searchParams.set("token", token);
  return url.toString();
}

function TrackPanel({
  orderRef,
  token,
  tracked,
  error,
  busy,
  language,
  statusText,
  onOrderRef,
  onToken,
  onLookup,
}: {
  orderRef: string;
  token: string;
  tracked: RestaurantWebsiteOrder | null;
  error: string | null;
  busy: boolean;
  language: string;
  statusText: (code: string | null) => string;
  onOrderRef: (value: string) => void;
  onToken: (value: string) => void;
  onLookup: () => void;
}) {
  const { t } = useTranslation("common");
  return (
    <form
      className="max-w-lg space-y-3 rounded-2xl border border-border bg-card p-4"
      onSubmit={(event) => {
        event.preventDefault();
        onLookup();
      }}
    >
      <h3 className="text-base font-medium">{t("websiteRestaurant.track")}</h3>
      <label className="block space-y-1 text-sm">
        <span>{t("websiteRestaurant.orderNumber")}</span>
        <Input value={orderRef} onChange={(event) => onOrderRef(event.target.value)} />
      </label>
      <label className="block space-y-1 text-sm">
        <span>{t("websiteRestaurant.token")}</span>
        <Input value={token} onChange={(event) => onToken(event.target.value)} />
      </label>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="outline" disabled={busy || !orderRef.trim() || !token.trim()}>{t("websiteRestaurant.lookup")}</Button>
        {tracked ? (
          <Button type="button" variant="ghost" disabled={busy || !orderRef.trim() || !token.trim()} onClick={onLookup}>
            {t("websiteRestaurant.refresh")}
          </Button>
        ) : null}
      </div>
      {tracked ? (
        <div className="space-y-2 text-sm">
          <p>{t("websiteRestaurant.orderRef", { ref: tracked.orderNumber ?? orderRef })}</p>
          <p>{t("websiteRestaurant.orderStatus")}: {statusText(tracked.status)}</p>
          {tracked.fulfillmentStatus ? <p>{t("websiteRestaurant.fulfillmentStatus")}: {statusText(tracked.fulfillmentStatus)}</p> : null}
          {tracked.kitchenProgress ? <p>{t("websiteRestaurant.kitchenProgress")}: {statusText(tracked.kitchenProgress)}</p> : null}
          {tracked.deliveryProgress ? <p>{t("websiteRestaurant.deliveryProgress")}: {statusText(tracked.deliveryProgress)}</p> : null}
          {tracked.paymentStatus ? <p>{t("websiteRestaurant.paymentStatus")}: {statusText(tracked.paymentStatus)}</p> : null}
          {tracked.receiptAvailable ? <p>{t("websiteRestaurant.receiptAvailable")}</p> : <p>{t("websiteRestaurant.receiptPending")}</p>}
          {tracked.restaurantName ? <p>{tracked.restaurantName}</p> : null}
          {tracked.branchName ? <p>{tracked.branchName}</p> : null}
          {tracked.displayNumber != null ? <p>{t("websiteRestaurant.displayNumber", { number: tracked.displayNumber })}</p> : null}
          {tracked.orderType ? <p>{t("websiteRestaurant.orderType")}: {statusText(tracked.orderType)}</p> : null}
          {tracked.paymentMethod ? <p>{t("websiteRestaurant.receiptPaymentMethod")}: {statusText(tracked.paymentMethod)}</p> : null}
          {tracked.transactionRef ? <p>{t("websiteRestaurant.transactionRef")}: {tracked.transactionRef}</p> : null}
          <ul className="space-y-1">
            {tracked.items.map((item) => (
              <li key={`${item.name}-${item.quantity}-${item.variant ?? ""}`}>
                {item.quantity ?? ""} {item.name}
                {item.variant ? ` · ${item.variant}` : ""}
                {item.modifiers.length ? ` · ${item.modifiers.join(", ")}` : ""}
                {item.specialInstructions ? ` · ${item.specialInstructions}` : ""}
              </li>
            ))}
          </ul>
          <ServerTotals
            currency={tracked.currency || "USD"}
            subtotal={tracked.subtotal}
            deliveryFee={tracked.deliveryFee}
            taxAmount={tracked.taxAmount}
            total={tracked.total}
            language={language}
            labels={{
              subtotal: t("websiteRestaurant.subtotal"),
              deliveryFee: t("websiteRestaurant.deliveryFee"),
              tax: t("websiteRestaurant.tax"),
              total: t("websiteRestaurant.total"),
            }}
          />
        </div>
      ) : null}
    </form>
  );
}
