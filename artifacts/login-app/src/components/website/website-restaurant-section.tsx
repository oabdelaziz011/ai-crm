import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Minus, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ProductImageStage } from "@/components/products/product-image-stage";
import { ProductPhoto, WebsiteProductShowcase, formatMoney } from "@/components/website/website-product-showcase";
import { OfferPriceText } from "@/components/products/product-offer-fields";
import { paginateWebsiteItems } from "@/lib/website/website-storefront";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { priceRestaurantCart } from "@/lib/restaurants/restaurant-ordering-money";
import {
  readRestaurantCoverage,
  restaurantCoverageContains,
  searchRestaurantPlaces,
  type RestaurantLatLng,
} from "@/lib/restaurants/restaurant-geo";
import type { RestaurantWebsiteZone } from "@/lib/website/restaurant-website-menu";

const fieldClass = "flex h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground";

type Failure = { ok: false; error: string; status: number };

function isFailure(value: unknown): value is Failure {
  return Boolean(value && typeof value === "object" && "ok" in value && (value as { ok: unknown }).ok === false);
}

function sessionExpired(result: Failure): boolean {
  return result.status === 401 || result.error === "session_expired" || result.error === "session_required";
}

function formatServerAmount(amount: number | null, currency: string, language: string): string {
  if (amount == null || !Number.isFinite(amount)) return "";
  const code = /^[A-Z]{3}$/i.test(currency) ? currency.toUpperCase() : "";
  if (!code) return "";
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
    const chosen = new Set(modifierIds);
    const count = group.options.filter((option) => chosen.has(option.id)).length;
    if (count < group.minSelect || count > group.maxSelect) return "modifier_selection_invalid";
  }
  return null;
}

function sameModifierIds(left: string[], right: string[]): boolean {
  return [...left].sort().join(",") === [...right].sort().join(",");
}

function expandModifierCounts(counts: Record<string, number>): string[] {
  return Object.entries(counts).flatMap(([id, quantity]) => Array.from({ length: Math.max(0, quantity) }, () => id));
}

function previewLineAmount(item: RestaurantWebsiteMenuItem | undefined, variantId: string | null, modifierIds: string[], quantity: number): number | null {
  if (!item || item.price == null) return null;
  const variant = item.variants.flatMap((group) => group.options).find((option) => option.id === variantId);
  const extras = modifierIds.reduce((sum, id) => {
    const option = item.modifiers.flatMap((group) => group.options).find((row) => row.id === id);
    return sum + (option?.price ?? 0);
  }, 0);
  return (item.price + (variant?.priceDelta ?? 0) + extras) * quantity;
}

function previewLineOriginal(item: RestaurantWebsiteMenuItem | undefined, variantId: string | null, modifierIds: string[], quantity: number): number | null {
  if (!item?.offerEnabled || item.originalPrice == null || item.price == null || item.originalPrice <= item.price) return null;
  return previewLineAmount({ ...item, price: item.originalPrice }, variantId, modifierIds, quantity);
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
  browseOnly = false,
  storefront = false,
  previewCart = false,
  menu,
  menuState,
  slug,
  apiBaseUrl,
  branchId,
  onBranchChange,
  onRetry,
  onBrowseItem,
  focusItemId = null,
  accent,
  cartOpen: cartOpenProp,
  onCartOpenChange,
  onCartCount,
  logoUrl = null,
  companyName = "",
}: {
  presentation: WebsiteRestaurantContent;
  mode: "preview" | "published";
  browseOnly?: boolean;
  storefront?: boolean;
  previewCart?: boolean;
  menu: RestaurantWebsiteMenu | null;
  menuState: "loading" | "error" | "ready";
  slug: string;
  apiBaseUrl: string;
  branchId: string | null;
  onBranchChange?: (branchId: string) => void;
  onRetry?: () => void;
  onBrowseItem?: (id: string) => void;
  focusItemId?: string | null;
  accent?: string;
  cartOpen?: boolean;
  onCartOpenChange?: (open: boolean) => void;
  onCartCount?: (count: number) => void;
  logoUrl?: string | null;
  companyName?: string;
}) {
  const { t, i18n } = useTranslation("common");
  const language = i18n.language || "en";
  const [cartOpenState, setCartOpenState] = useState(false);
  const cartOpen = cartOpenProp ?? cartOpenState;
  const setCartOpen = (open: boolean) => {
    setCartOpenState(open);
    onCartOpenChange?.(open);
  };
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
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [confirmation, setConfirmation] = useState<{ order: RestaurantWebsiteOrder | null; trackingToken: string | null; paymentLinkUnavailable: boolean; paymentError: string | null } | null>(null);
  const [trackRef, setTrackRef] = useState("");
  const [trackToken, setTrackToken] = useState("");
  const [tracked, setTracked] = useState<RestaurantWebsiteOrder | null>(null);
  const [trackError, setTrackError] = useState<string | null>(null);
  const sessionRef = useRef<RestaurantWebsiteSession | null>(null);
  const focusedItemRef = useRef<string | null>(null);
  const [menuQuery, setMenuQuery] = useState("");
  const [menuCategory, setMenuCategory] = useState("all");
  const [menuPage, setMenuPage] = useState(1);
  const cartRef = useRef<RestaurantWebsiteCart | null>(null);
  const idempotencyRef = useRef(crypto.randomUUID());
  const branches = menu?.branches ?? [];
  const pickupEnabled = branches.some((item) => item.acceptingOrders && item.pickupEnabled);
  const deliveryEnabled = branches.some((item) => item.acceptingOrders && item.deliveryEnabled);
  const onlinePaymentEnabled = branches.some((item) => item.acceptingOrders && item.onlinePaymentEnabled === true);
  const paymentNote = onlinePaymentEnabled ? t("websiteRestaurant.onlinePaymentAvailable") : t("websiteRestaurant.codOnly");
  const zones = branches.flatMap((item) => (
    item.acceptingOrders && item.deliveryEnabled
      ? item.deliveryZones.map((zone) => ({ ...zone, branchId: item.id, branchName: item.name }))
      : []
  ));
  const selectedZone = zones.find((zone) => zone.id === zoneId) ?? null;
  const previewTax = menu as (RestaurantWebsiteMenu & { taxMode?: "inclusive" | "exclusive" | null; taxPercent?: number }) | null;
  const previewSubtotal = cart?.items.reduce((sum, item) => sum + (previewLineAmount(menu?.items.find((entry) => entry.id === item.productId), item.variantId, item.modifierIds, item.quantity) ?? 0), 0) ?? 0;
  const previewDelivery = method === "delivery" ? selectedZone?.fee ?? 0 : 0;
  const previewPriced = priceRestaurantCart({
    lines: [{ basePriceMinor: Math.round(previewSubtotal * 100), quantity: 1 }],
    deliveryFeeMinor: Math.round(previewDelivery * 100),
    taxMode: previewTax?.taxMode ?? null,
    taxPercent: previewTax?.taxPercent ?? 0,
  });
  const previewTotals = {
    subtotal: previewPriced.subtotalMinor / 100,
    deliveryFee: previewPriced.deliveryFeeMinor / 100,
    taxAmount: previewPriced.taxMinor / 100,
    total: previewPriced.totalMinor / 100,
  };
  const branchKey = `${pickupEnabled}:${deliveryEnabled}`;

  useEffect(() => {
    if (pickupEnabled) setMethod("pickup");
    else if (deliveryEnabled) setMethod("delivery");
    setZoneId("");
  }, [branchKey, pickupEnabled, deliveryEnabled]);

  useEffect(() => {
    if (!focusItemId || browseOnly || !menu || focusedItemRef.current === focusItemId) return;
    const item = menu.items.find((row) => row.id === focusItemId);
    if (!item) return;
    focusedItemRef.current = focusItemId;
    if (storefront) {
      window.setTimeout(() => document.getElementById(`order-item-${item.id}`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 80);
      return;
    }
    openItem(item);
  }, [browseOnly, focusItemId, menu, storefront]);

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
      branchId,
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
    if (!previewCart && !pickupEnabled && !deliveryEnabled) {
      setErrorCode("not_accepting");
      return;
    }
    const problem = selectionProblem(activeItem, variantId, modifierIds);
    if (problem) {
      setErrorCode(problem);
      return;
    }
    if (previewCart) {
      setCart((current) => {
        const items = current?.items ?? [];
        const existing = items.find((item) => item.productId === activeItem.id && item.variantId === variantId && sameModifierIds(item.modifierIds, modifierIds));
        const nextItems = existing
          ? items.map((item) => item.id === existing.id ? { ...item, quantity: Math.min(99, item.quantity + quantity) } : item)
          : [...items, { id: crypto.randomUUID(), productId: activeItem.id, quantity, variantId, modifierIds, specialInstructions: instructions.trim() || null }];
        const next = { id: current?.id ?? "preview", branchId: current?.branchId ?? null, currency: activeItem.currency, fulfillmentMethod: current?.fulfillmentMethod ?? "pickup", deliveryZoneId: null, items: nextItems };
        cartRef.current = next;
        return next;
      });
      setActiveItem(null);
      setCartOpen(true);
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

  async function changeConfiguredItem(item: RestaurantWebsiteMenuItem, variantId: string | null, modifierIds: string[], delta: 1 | -1) {
    if (!previewCart && !pickupEnabled && !deliveryEnabled) {
      setErrorCode("not_accepting");
      return;
    }
    const problem = selectionProblem(item, variantId, modifierIds);
    if (problem) {
      setErrorCode(problem);
      return;
    }
    const existing = (cartRef.current?.items ?? []).find((line) => line.productId === item.id && line.variantId === variantId && sameModifierIds(line.modifierIds, modifierIds));
    if (delta < 0) {
      if (!existing) return;
      await changeItem(existing.id, existing.quantity - 1, existing.specialInstructions, existing.variantId, existing.modifierIds);
      return;
    }
    if (existing) {
      await changeItem(existing.id, Math.min(99, existing.quantity + 1), existing.specialInstructions, existing.variantId, existing.modifierIds);
      return;
    }
    if (previewCart) {
      setCart((current) => {
        const items = current?.items ?? [];
        const nextItems = [...items, { id: crypto.randomUUID(), productId: item.id, quantity: 1, variantId, modifierIds, specialInstructions: null }];
        const next = { id: current?.id ?? "preview", branchId: current?.branchId ?? null, currency: item.currency, fulfillmentMethod: current?.fulfillmentMethod ?? "pickup", deliveryZoneId: null, items: nextItems };
        cartRef.current = next;
        return next;
      });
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
        productId: item.id,
        quantity: 1,
        variantId,
        modifierIds,
        specialInstructions: null,
      }));
      await refreshCart(next, sess.csrfToken);
    } catch (error) {
      fail(error);
    } finally {
      setBusy(false);
    }
  }

  async function changeItem(itemId: string, nextQuantity: number, specialInstructions: string | null, variant: string | null, modifiers: string[]) {
    if (previewCart) {
      setCart((current) => {
        if (!current) return current;
        const items = nextQuantity < 1
          ? current.items.filter((item) => item.id !== itemId)
          : current.items.map((item) => item.id === itemId ? { ...item, quantity: nextQuantity, specialInstructions, variantId: variant, modifierIds: modifiers } : item);
        const next = { ...current, items };
        cartRef.current = next;
        return next;
      });
      return;
    }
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

  async function resolveDeliveryAddress(zone: RestaurantWebsiteZone, addressLine: string, addressCity: string): Promise<RestaurantLatLng | null | false> {
    const line = addressLine.trim();
    if (!line) {
      setErrorCode("delivery_zone_required");
      return false;
    }
    const coverage = readRestaurantCoverage(zone.coverageKind, zone.coverage);
    if (!coverage) {
      setErrorCode("delivery_area_uncovered");
      setCoverageMessage(t("websiteRestaurant.uncovered"));
      return false;
    }
    try {
      const hits = await searchRestaurantPlaces(`${line}, ${addressCity}`.trim(), language.split("-")[0] ?? "en");
      const hit = hits[0];
      if (!hit) {
        setErrorCode("address_lookup_failed");
        return false;
      }
      const point = { lat: hit.lat, lng: hit.lng };
      if (!restaurantCoverageContains(coverage, point)) {
        setErrorCode("delivery_area_uncovered");
        setCoverageMessage(t("websiteRestaurant.uncovered"));
        return false;
      }
      setCustomerPoint(point);
      setCoverageMessage(null);
      return point;
    } catch {
      setErrorCode("address_lookup_failed");
      return false;
    }
  }

  async function resolvePickupAddress(addressLine: string, addressCity: string): Promise<RestaurantLatLng | false> {
    const line = addressLine.trim();
    if (!line) {
      setErrorCode("delivery_location_required");
      return false;
    }
    try {
      const hits = await searchRestaurantPlaces(`${line}, ${addressCity}`.trim(), language.split("-")[0] ?? "en");
      const hit = hits[0];
      if (!hit) {
        setErrorCode("address_lookup_failed");
        return false;
      }
      const point = { lat: hit.lat, lng: hit.lng };
      setCustomerPoint(point);
      setCoverageMessage(null);
      return point;
    } catch {
      setErrorCode("address_lookup_failed");
      return false;
    }
  }

  async function syncFulfillment(nextMethod: "pickup" | "delivery", nextZone: string, addressLine: string, addressCity: string) {
    if (!cartRef.current || previewCart) return;
    setBusy(true);
    setErrorCode(null);
    try {
      let point: RestaurantLatLng | null = null;
      if (nextMethod === "pickup") {
        const resolved = await resolvePickupAddress(addressLine, addressCity);
        if (resolved === false) return;
        point = resolved;
      }
      if (nextMethod === "delivery") {
        const zone = zones.find((item) => item.id === nextZone);
        if (!zone) {
          setErrorCode("delivery_zone_required");
          return;
        }
        const resolved = await resolveDeliveryAddress(zone, addressLine, addressCity);
        if (resolved === false) return;
        point = resolved;
      }
      const sess = await ensureSession();
      const next = await unwrap(await setRestaurantWebsiteFulfillment({
        apiBaseUrl,
        slug,
        csrfToken: sess.csrfToken,
        method: nextMethod,
        deliveryZoneId: nextMethod === "delivery" ? nextZone : null,
        deliveryAddress: {
          line1: addressLine.trim(),
          city: addressCity.trim(),
          ...(point ? { latitude: point.lat, longitude: point.lng } : {}),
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
    if (method === "delivery" && !zoneId) {
      setErrorCode("delivery_zone_required");
      return;
    }
    if (!line1.trim()) {
      setErrorCode(method === "delivery" ? "delivery_zone_required" : "delivery_location_required");
      return;
    }
    setBusy(true);
    setErrorCode(null);
    try {
      let point: RestaurantLatLng | null = null;
      if (method === "pickup") {
        const resolved = await resolvePickupAddress(line1, city);
        if (resolved === false) {
          setBusy(false);
          return;
        }
        point = resolved;
      }
      if (method === "delivery") {
        const zone = zones.find((item) => item.id === zoneId);
        if (!zone) {
          setErrorCode("delivery_zone_required");
          setBusy(false);
          return;
        }
        const resolved = await resolveDeliveryAddress(zone, line1, city);
        if (resolved === false) {
          setBusy(false);
          return;
        }
        point = resolved;
      }
      const sess = await ensureSession();
      const fulfillment = {
        method,
        deliveryZoneId: method === "delivery" ? zoneId : null,
        deliveryAddress: {
          line1: line1.trim(),
          city: city.trim(),
          ...(point ? { latitude: point.lat, longitude: point.lng } : {}),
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
        paymentMethod: onlinePaymentEnabled ? paymentMethod : "cash",
        returnUrl: window.location.href,
      }));
      const order = parseRestaurantWebsiteOrder(confirmed.order);
      setConfirmation({
        order,
        trackingToken: confirmed.trackingToken,
        paymentLinkUnavailable: paymentMethod === "online" && !confirmed.checkoutUrl,
        paymentError: confirmed.paymentError,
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

  if (browseOnly || mode === "preview") {
    const items = menu?.items ?? [];
    return (
      <div dir={i18n.dir()} className="space-y-4">
        {menuState === "loading" ? <p className="text-sm text-muted-foreground">{t("websiteRestaurant.loading")}</p> : null}
        {menuState === "error" ? <p className="text-sm text-destructive">{t("websiteRestaurant.loadError")}</p> : null}
        <WebsiteProductShowcase
          products={items.map((item) => ({
            id: item.id,
            name: item.name,
            description: item.description ?? "",
            price: presentation.showPrices && item.price != null ? item.price : 0,
            currency: item.currency || menu?.currency || "",
            imageUrl: presentation.showImages ? item.imageUrls[0] ?? null : null,
            imageUrls: presentation.showImages ? item.imageUrls : [],
            sizes: item.variants.flatMap((group) => group.options.map((option) => {
              const amount = (item.price ?? 0) + (option.priceDelta ?? 0);
              return {
                name: option.name,
                priceLabel: presentation.showPrices && amount > 0
                  ? formatMoney(amount, item.currency || menu?.currency || "", language)
                  : undefined,
              };
            })),
            extras: item.modifiers.flatMap((group) => group.options.map((option) => {
              const amount = option.price ?? 0;
              return {
                name: option.name,
                priceLabel: presentation.showPrices && amount > 0
                  ? `+${formatMoney(amount, item.currency || menu?.currency || "", language)}`
                  : undefined,
              };
            })),
          }))}
          frame={presentation.homepageFrame ?? "shelf"}
          showPrice={presentation.showPrices}
          accent={accent}
          language={language}
          title={presentation.menuTitle?.trim() || t("websiteBuilder.section.restaurant")}
          empty={menuState === "ready" ? t("websiteRestaurant.previewEmpty") : ""}
          selectedId={null}
          onSelect={onBrowseItem}
        />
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
  const currency = menu?.currency || "";
  const count = cart?.items.reduce((sum, item) => sum + item.quantity, 0) ?? 0;
  useEffect(() => { onCartCount?.(count); }, [count, onCartCount]);

  return (
    <div dir={i18n.dir()} className="space-y-6">
      {storefront ? (
        <p className="text-sm opacity-80">{paymentNote}</p>
      ) : (
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-xl font-semibold">{t("websiteBuilder.section.restaurant")}</h2>
            <p className="mt-1 text-sm text-muted-foreground">{paymentNote}</p>
          </div>
          <Button type="button" variant="outline" onClick={() => setCartOpen(true)}>
            {t("websiteRestaurant.cart")}{count > 0 ? ` (${count})` : ""}
          </Button>
        </div>
      )}

      {sessionExpiredFlag ? (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
          <p>{t("websiteRestaurant.sessionExpired")}</p>
          <Button type="button" size="sm" className="mt-2" variant="outline" onClick={() => { sessionRef.current = null; setSessionExpiredFlag(false); setErrorCode(null); }}>
            {t("websiteRestaurant.startAgain")}
          </Button>
        </div>
      ) : null}
      {errorCode ? <p className="text-sm text-destructive" role="alert">{errorText(errorCode)}</p> : null}

      {branches.length > 1 && onBranchChange ? (
        <label className="block text-sm">
          <span className="mb-1 block text-muted-foreground">{t("websiteOrder.branch")}</span>
          <select className={fieldClass} value={branchId ?? ""} disabled={Boolean(cart?.items.length)} onChange={(event) => onBranchChange(event.target.value)}>
            <option value="">{t("websiteOrder.anyBranch")}</option>
            {branches.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
      ) : null}

      {menuState === "loading" ? <p className="text-sm text-muted-foreground">{t("websiteRestaurant.loading")}</p> : null}
      {menuState === "error" ? (
        <div className="space-y-2">
          <p className="text-sm text-destructive">{t("websiteRestaurant.loadError")}</p>
          {onRetry ? <Button type="button" size="sm" variant="outline" onClick={onRetry}>{t("websiteRestaurant.retry")}</Button> : null}
        </div>
      ) : null}
      {menuState === "ready" && items.length === 0 ? <p className="text-sm text-muted-foreground">{t("websiteRestaurant.empty")}</p> : null}

      {storefront ? (
        <RestaurantStorefrontMenu
          items={items}
          categories={categories}
          query={menuQuery}
          category={menuCategory}
          page={menuPage}
          currency={currency}
          language={language}
          accent={accent}
          showPrices={presentation.showPrices}
          showImages={presentation.showImages}
          busy={busy}
          cartItems={cart?.items ?? []}
          onQuery={(value) => { setMenuQuery(value); setMenuPage(1); }}
          onCategory={(value) => { setMenuCategory(value); setMenuPage(1); }}
          focusItemId={focusItemId}
          onPage={setMenuPage}
          onChangeQuantity={(item, variantId, modifierIds, delta) => { void changeConfiguredItem(item, variantId, modifierIds, delta); }}
        />
      ) : groups.map((group) => (
        <section key={group.category?.id ?? "menu"} className="space-y-3">
          <h3 className="text-lg font-medium">{group.category?.name ?? t("websiteRestaurant.uncategorized")}</h3>
          {group.category?.description ? <p className="text-sm text-muted-foreground">{group.category.description}</p> : null}
          <ul className={presentation.layout === "list" ? "space-y-3" : "grid gap-3 sm:grid-cols-2"}>
            {group.items.map((item) => {
              const image = item.imageUrls[0];
              const listed = presentation.showPrices ? formatServerAmount(item.price, item.currency || currency, language) : "";
              const originalListed = presentation.showPrices && item.offerEnabled && item.originalPrice != null && item.price != null && item.originalPrice > item.price
                ? formatServerAmount(item.originalPrice, item.currency || currency, language)
                : "";
              const unavailable = item.availableAtBranch === false;
              return (
                <li key={item.id} className="group overflow-hidden rounded-2xl border border-border bg-card transition duration-300 hover:-translate-y-0.5 hover:shadow-md">
                  {presentation.showImages && image ? (
                    <div className="relative overflow-hidden">
                      <ProductImageStage images={item.imageUrls} alt={item.name} className="aspect-[4/3] w-full object-cover transition duration-500 group-hover:scale-105" />
                      {listed && item.price != null ? <span className="absolute bottom-3 start-3 rounded-full bg-background/95 px-3 py-1 text-sm font-semibold shadow-sm"><OfferPriceText price={item.price} originalPrice={item.originalPrice} offerEnabled={Boolean(originalListed)} format={(amount) => formatServerAmount(amount, item.currency || currency, language)} /></span> : null}
                    </div>
                  ) : null}
                  <div className="space-y-2 p-4">
                    <div className="font-medium">{item.name}</div>
                    {item.description ? <p className="line-clamp-3 text-sm text-muted-foreground">{item.description}</p> : null}
                    {listed && item.price != null ? <p className="text-sm font-semibold" style={accent ? { color: accent } : undefined}><OfferPriceText price={item.price} originalPrice={item.originalPrice} offerEnabled={Boolean(originalListed)} format={(amount) => formatServerAmount(amount, item.currency || currency, language)} /></p> : null}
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

      {storefront ? null : <TrackPanel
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
      />}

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

      <Dialog open={cartOpen} onOpenChange={setCartOpen}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto text-foreground">
          <DialogHeader>
            <div className="flex items-center gap-3">
              {logoUrl ? (
                <img src={logoUrl} alt="" className="size-12 rounded-full object-cover" />
              ) : (
                <span className="flex size-12 items-center justify-center rounded-full bg-primary text-base font-semibold text-primary-foreground" style={accent ? { background: accent } : undefined}>
                  {(companyName || menu?.companyName || "?").trim().charAt(0).toUpperCase()}
                </span>
              )}
              <div>
                <DialogTitle>{confirmation ? t("websiteRestaurant.confirmed") : t("websiteRestaurant.cart")}</DialogTitle>
                <DialogDescription>{companyName || menu?.companyName || paymentNote}</DialogDescription>
              </div>
            </div>
          </DialogHeader>
          {confirmation ? (
            <div className="mt-4 space-y-3 text-sm">
              <p className="font-medium">{t("websiteRestaurant.orderRef", { ref: confirmation.order?.orderNumber ?? "" })}</p>
              {confirmation.paymentError === "currency_unsupported"
                ? <p>{t("websiteRestaurant.currencyUnsupported")}</p>
                : confirmation.paymentLinkUnavailable
                  ? <p>{t("websiteRestaurant.onlinePaymentUnavailable")}</p>
                  : null}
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
                const previewAmount = previewCart ? previewLineAmount(menuItem, item.variantId, item.modifierIds, item.quantity) : null;
                const lineAmount = formatServerAmount(line?.lineSubtotal ?? previewAmount, line?.currency || pricing?.currency || menuItem?.currency || currency, language);
                const variantName = menuItem?.variants.flatMap((group) => group.options).find((option) => option.id === item.variantId)?.name;
                const extraNames = [...new Set(item.modifierIds)].map((id) => {
                  const option = menuItem?.modifiers.flatMap((group) => group.options).find((row) => row.id === id);
                  const qty = item.modifierIds.filter((modifierId) => modifierId === id).length;
                  return option ? `${option.name}${qty > 1 ? ` × ${qty}` : ""}` : "";
                }).filter(Boolean);
                return (
                  <div key={item.id} className="space-y-2 rounded-xl border p-3 text-sm">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-start gap-3">
                        {menuItem?.imageUrls.length ? <ProductImageStage images={menuItem.imageUrls} alt="" className="size-14 shrink-0 rounded-xl" /> : null}
                        <div>
                          <p className="font-medium">{line?.name || menuItem?.name || t("websiteRestaurant.item")}</p>
                          {variantName ? <p className="text-muted-foreground">{variantName}</p> : null}
                          {extraNames.length ? <p className="text-muted-foreground">{extraNames.join("، ")}</p> : null}
                        </div>
                      </div>
                      <p>
                        {menuItem?.offerEnabled && menuItem.originalPrice != null && menuItem.price != null && menuItem.originalPrice > menuItem.price && (line?.lineSubtotal ?? previewAmount) != null ? (
                          <OfferPriceText
                            price={Number(line?.lineSubtotal ?? previewAmount)}
                            originalPrice={Number(line?.lineSubtotal ?? previewAmount) + (menuItem.originalPrice - menuItem.price) * item.quantity}
                            offerEnabled
                            format={(amount) => formatServerAmount(amount, line?.currency || pricing?.currency || menuItem.currency || currency, language)}
                          />
                        ) : (lineAmount || t("websiteRestaurant.pendingTotal"))}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button type="button" size="icon" variant="outline" className="size-9" disabled={busy} aria-label={t("restaurantPos.decrease")} onClick={() => void changeItem(item.id, item.quantity - 1, item.specialInstructions, item.variantId, item.modifierIds)}><Minus className="size-4" /></Button>
                      <span className="min-w-6 text-center font-semibold">{item.quantity}</span>
                      <Button type="button" size="icon" className="size-9" disabled={busy || item.quantity >= 99} aria-label={t("restaurantPos.increase")} onClick={() => void changeItem(item.id, item.quantity + 1, item.specialInstructions, item.variantId, item.modifierIds)}><Plus className="size-4" /></Button>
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
              ) : previewCart && cart?.items.length ? (
                <ServerTotals
                  currency={currency}
                  subtotal={previewTotals.subtotal}
                  deliveryFee={previewTotals.deliveryFee}
                  taxAmount={previewTotals.taxAmount}
                  total={previewTotals.total}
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
                    <input type="radio" name="fulfillment" checked={method === "pickup"} onChange={() => { setMethod("pickup"); setCoverageMessage(null); }} />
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
              {method === "pickup" ? (
                <div className="space-y-2">
                  <label className="block space-y-1 text-sm">
                    <span>{t("websiteRestaurant.address")}</span>
                    <Input value={line1} onChange={(event) => setLine1(event.target.value)} onBlur={() => void syncFulfillment("pickup", zoneId, line1, city)} />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>{t("websiteRestaurant.city")}</span>
                    <Input value={city} onChange={(event) => setCity(event.target.value)} onBlur={() => void syncFulfillment("pickup", zoneId, line1, city)} />
                  </label>
                  {coverageMessage ? <p className="text-sm text-destructive">{coverageMessage}</p> : null}
                </div>
              ) : null}
              {method === "delivery" ? (
                <div className="space-y-2">
                  <label className="block space-y-1 text-sm">
                    <span>{t("websiteRestaurant.zone")}</span>
                    <select className={fieldClass} value={zoneId} onChange={(event) => {
                      const nextZone = event.target.value;
                      setZoneId(nextZone);
                      setCoverageMessage(null);
                      const zone = zones.find((item) => item.id === nextZone);
                      if (!previewCart || !zone) return;
                      setCart((current) => {
                        if (!current) return current;
                        const next = { ...current, branchId: zone.branchId, fulfillmentMethod: "delivery", deliveryZoneId: zone.id };
                        cartRef.current = next;
                        return next;
                      });
                    }}>
                      <option value="">{t("websiteRestaurant.chooseZone")}</option>
                      {zones.map((zone) => (
                        <option key={zone.id} value={zone.id}>{zone.name}</option>
                      ))}
                    </select>
                  </label>
                  {zones.length === 0 ? <p className="text-sm text-muted-foreground">{t("websiteRestaurant.zonesEmpty")}</p> : null}
                  <label className="block space-y-1 text-sm">
                    <span>{t("websiteRestaurant.address")}</span>
                    <Input value={line1} onChange={(event) => setLine1(event.target.value)} onBlur={() => void syncFulfillment("delivery", zoneId, line1, city)} />
                  </label>
                  <label className="block space-y-1 text-sm">
                    <span>{t("websiteRestaurant.city")}</span>
                    <Input value={city} onChange={(event) => setCity(event.target.value)} onBlur={() => void syncFulfillment("delivery", zoneId, line1, city)} />
                  </label>
                  <p className="text-sm text-muted-foreground">{t("websiteRestaurant.addressHint")}</p>
                  {coverageMessage ? <p className="text-sm text-destructive">{coverageMessage}</p> : null}
                </div>
              ) : null}
              <fieldset className="space-y-2 text-sm">
                <legend className="font-medium">{t("websiteRestaurant.paymentMethod")}</legend>
                <label className="flex items-center gap-2">
                  <input type="radio" name="payment" checked={paymentMethod === "cash"} onChange={() => setPaymentMethod("cash")} />
                  {t("websiteRestaurant.payCash")}
                </label>
                {onlinePaymentEnabled ? (
                  <label className="flex items-center gap-2">
                    <input type="radio" name="payment" checked={paymentMethod === "online"} onChange={() => setPaymentMethod("online")} />
                    {t("websiteRestaurant.payOnline")}
                  </label>
                ) : null}
                <p className="text-muted-foreground">{onlinePaymentEnabled ? t("websiteRestaurant.onlinePaymentPendingNote") : t("websiteRestaurant.codOnly")}</p>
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
        </DialogContent>
      </Dialog>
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
            currency={tracked.currency || ""}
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

function RestaurantStorefrontMenu({
  items,
  categories,
  query,
  category,
  page,
  currency,
  language,
  accent,
  showPrices,
  showImages,
  busy,
  cartItems,
  focusItemId,
  onQuery,
  onCategory,
  onPage,
  onChangeQuantity,
}: {
  items: RestaurantWebsiteMenuItem[];
  categories: RestaurantWebsiteMenu["categories"];
  query: string;
  category: string;
  page: number;
  currency: string;
  language: string;
  accent?: string;
  showPrices: boolean;
  showImages: boolean;
  busy: boolean;
  cartItems: RestaurantWebsiteCart["items"];
  focusItemId: string | null;
  onQuery: (value: string) => void;
  onCategory: (value: string) => void;
  onPage: (page: number) => void;
  onChangeQuantity: (item: RestaurantWebsiteMenuItem, variantId: string | null, modifierIds: string[], delta: 1 | -1) => void;
}) {
  const { t } = useTranslation("common");
  const [picked, setPicked] = useState<Record<string, { variantId: string; extras: Record<string, number> }>>({});
  const needle = query.trim().toLowerCase();
  const filtered = useMemo(() => items.filter((item) => {
    if (category !== "all" && item.categoryId !== category) return false;
    if (!needle) return true;
    return `${item.name} ${item.description}`.toLowerCase().includes(needle);
  }), [items, category, needle]);
  const paged = paginateWebsiteItems(filtered, page);
  useEffect(() => {
    if (!focusItemId) return;
    const index = filtered.findIndex((item) => item.id === focusItemId);
    if (index < 0) return;
    const nextPage = Math.floor(index / 12) + 1;
    if (nextPage !== page) onPage(nextPage);
  }, [filtered, focusItemId, onPage, page]);
  const choice = (item: RestaurantWebsiteMenuItem) => {
    const sizes = item.variants.flatMap((group) => group.options);
    const current = picked[item.id];
    const variantId = current?.variantId || sizes[0]?.id || "";
    return { variantId, extras: current?.extras ?? {}, sizes };
  };
  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <Input value={query} onChange={(event) => onQuery(event.target.value)} placeholder={t("websiteOrder.search")} className="h-11 max-w-xl bg-background text-foreground" />
        <p className="text-sm opacity-80">{t("websiteOrder.results", { count: filtered.length })}</p>
      </div>
      {categories.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={`rounded-full px-3 py-1.5 text-sm ${category === "all" ? "bg-foreground text-background" : "bg-background/80 text-foreground"}`} onClick={() => onCategory("all")}>{t("websiteShop.all")}</button>
          {categories.map((item) => (
            <button key={item.id} type="button" className={`rounded-full px-3 py-1.5 text-sm ${category === item.id ? "bg-foreground text-background" : "bg-background/80 text-foreground"}`} onClick={() => onCategory(item.id)}>{item.name}</button>
          ))}
        </div>
      ) : null}
      {filtered.length === 0 ? <p className="rounded-3xl border bg-background/80 px-5 py-10 text-center text-sm text-muted-foreground">{t("websiteOrder.empty")}</p> : null}
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
        {paged.rows.map((item) => {
          const unavailable = item.availableAtBranch === false;
          const selected = choice(item);
          const modifierIds = expandModifierCounts(selected.extras);
          const price = previewLineAmount(item, selected.variantId || null, modifierIds, 1);
          const quantity = cartItems
            .filter((line) => line.productId === item.id && line.variantId === (selected.variantId || null) && sameModifierIds(line.modifierIds, modifierIds))
            .reduce((sum, line) => sum + line.quantity, 0);
          return (
            <li key={item.id} id={`order-item-${item.id}`} className={`grid content-start overflow-hidden rounded-xl border bg-background text-foreground shadow-sm ${focusItemId === item.id ? "border-primary ring-2 ring-primary/40" : "border-border/60"}`}>
              {showImages ? (
                <div className="relative aspect-[4/3] overflow-hidden bg-muted">
                  <ProductPhoto name={item.name} images={item.imageUrls} accent={accent} className="h-full w-full object-cover" />
                  {quantity > 0 ? <span className="absolute start-2 top-2 rounded-full bg-primary px-2 py-0.5 text-xs font-semibold text-primary-foreground">{quantity}</span> : null}
                </div>
              ) : null}
              <div className="grid gap-2 p-3">
                <h3 className="font-medium leading-snug">{item.name}</h3>
                {item.description ? <p className="line-clamp-2 text-sm text-muted-foreground">{item.description}</p> : null}
                {showPrices && price != null ? <p className="text-sm font-semibold" style={accent ? { color: accent } : undefined}><OfferPriceText price={price} originalPrice={previewLineOriginal(item, selected.variantId || null, modifierIds, 1)} offerEnabled={item.offerEnabled} format={(amount) => formatMoney(amount, item.currency || currency, language)} /></p> : null}
                {unavailable ? <p className="text-xs text-muted-foreground">{t("websiteRestaurant.unavailable")}</p> : null}
                <div className="flex items-center gap-2">
                  <Button type="button" size="icon" variant="outline" className="size-9" disabled={unavailable || busy || quantity < 1} aria-label={t("restaurantPos.decrease")} onClick={() => onChangeQuantity(item, selected.variantId || null, modifierIds, -1)}>
                    <Minus className="size-4" />
                  </Button>
                  <span className="min-w-6 text-center text-sm font-semibold">{quantity}</span>
                  <Button type="button" size="icon" className="size-9" disabled={unavailable || busy || quantity >= 99} aria-label={t("restaurantPos.increase")} style={accent ? { background: accent } : undefined} onClick={() => onChangeQuantity(item, selected.variantId || null, modifierIds, 1)}>
                    <Plus className="size-4" />
                  </Button>
                </div>
                {selected.sizes.length > 0 ? (
                  <div className="grid gap-1.5" role="group" aria-label={t("restaurantPos.chooseSize")}>
                    <p className="text-xs font-semibold">{t("restaurantPos.chooseSize")}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {selected.sizes.map((size) => {
                        const active = selected.variantId === size.id;
                        return (
                          <button
                            key={size.id}
                            type="button"
                            disabled={unavailable || busy || selected.sizes.length === 1}
                            className={`rounded-full border px-3 py-1.5 text-sm ${active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background"}`}
                            onClick={() => setPicked((current) => ({ ...current, [item.id]: { variantId: size.id, extras: current[item.id]?.extras ?? {} } }))}
                          >
                            {size.name}{showPrices ? <> · <OfferPriceText price={(item.price ?? 0) + (size.priceDelta ?? 0)} originalPrice={item.offerEnabled && item.originalPrice != null ? item.originalPrice + (size.priceDelta ?? 0) : null} offerEnabled={item.offerEnabled} format={(amount) => formatMoney(amount, item.currency || currency, language)} /></> : null}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
                {item.modifiers.map((group) => {
                  const selectedCount = group.options.filter((row) => (selected.extras[row.id] ?? 0) > 0).length;
                  return (
                    <div key={group.id} className="grid gap-1.5">
                      <p className="text-xs font-semibold">{group.name || t("restaurantPos.extras")}</p>
                      {group.options.map((option) => {
                        const extraQty = selected.extras[option.id] ?? 0;
                        const canAddType = extraQty > 0 || selectedCount < group.maxSelect;
                        return (
                          <div key={option.id} className="flex items-center justify-between gap-2 rounded-xl border border-border/70 px-2 py-1.5">
                            <span className="text-sm">{option.name}{showPrices && option.price ? ` · ${formatMoney(option.price, item.currency || currency, language)}` : ""}</span>
                            <div className="flex items-center gap-1">
                              <Button type="button" size="icon" variant="outline" className="size-8" disabled={unavailable || busy || extraQty < 1} aria-label={t("restaurantPos.decreaseExtra", { name: option.name })} onClick={() => setPicked((current) => ({ ...current, [item.id]: { variantId: selected.variantId, extras: { ...selected.extras, [option.id]: extraQty - 1 } } }))}>
                                <Minus className="size-4" />
                              </Button>
                              <span className="min-w-5 text-center text-sm font-semibold">{extraQty}</span>
                              <Button type="button" size="icon" className="size-8" disabled={unavailable || busy || extraQty >= 99 || !canAddType} aria-label={t("restaurantPos.increaseExtra", { name: option.name })} onClick={() => setPicked((current) => ({ ...current, [item.id]: { variantId: selected.variantId, extras: { ...selected.extras, [option.id]: extraQty + 1 } } }))}>
                                <Plus className="size-4" />
                              </Button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            </li>
          );
        })}
      </ul>
      {paged.pages > 1 ? (
        <div className="flex items-center justify-center gap-3">
          <Button type="button" variant="outline" disabled={paged.page <= 1} onClick={() => onPage(paged.page - 1)}>{t("websiteShop.previous")}</Button>
          <span className="text-sm text-muted-foreground">{t("websiteShop.page", { page: paged.page, pages: paged.pages })}</span>
          <Button type="button" variant="outline" disabled={paged.page >= paged.pages} onClick={() => onPage(paged.page + 1)}>{t("websiteShop.next")}</Button>
        </div>
      ) : null}
    </div>
  );
}
