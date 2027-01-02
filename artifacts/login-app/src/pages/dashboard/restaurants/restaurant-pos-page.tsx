import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import {
  restaurantRpcRows,
  type RestaurantMenuItem,
} from "@/lib/restaurants/restaurant-menu";
import { repairRestaurantPublishedFoodImages } from "@/lib/restaurants/restaurant-menu-save-food-images";
import {
  parseRestaurantCartPrice,
  restaurantDisplayedPriceChanged,
  restaurantPaymentDisplayKey,
  type RestaurantCartPriceLine,
  type RestaurantCartPriceSnapshot,
  type RestaurantCartRow,
  type RestaurantOrderRow,
} from "@/lib/restaurants/restaurant-ordering";
import { createRestaurantPaymentLink } from "@/lib/restaurants/restaurant-payments-api";
import {
  formatRestaurantAmount,
  RESTAURANT_ORDER_TYPES,
  RESTAURANT_PAYMENT_METHODS,
  RESTAURANT_PAYMENTS_MANAGE,
  RESTAURANT_POS_ADJUST,
  RESTAURANT_POS_MANAGE,
  restaurantDisplayNumber,
  type RestaurantOrderType,
  type RestaurantPaymentMethod,
  type RestaurantDriverRow,
  type RestaurantTableRow,
} from "@/lib/restaurants/restaurant-phase7";
import {
  callRestaurantRpc as callRestaurantRpcRaw,
  RESTAURANT_SELECT_CLASS,
  RestaurantBranchSelect,
  RestaurantPageHeader,
  RestaurantQueryError,
  useRestaurantBranches,
  useRestaurantLiveSession,
  useRestaurantOpsErrors,
  useRestaurantPageAccess,
  useRestaurantPageGate,
} from "./restaurant-ops-shared";
import {
  bumpLocalPosItems,
  emptyPosMenuRefs,
  isRestaurantNetworkError,
  posDraftItemDisplay,
  priceLocalPosCart,
  readPosMenuRefs,
  remapPosSavedItems,
  type PosFeeSettings,
  type PosMenuRefs,
  readPosDrafts,
  readPosMenuCache,
  writePosDrafts,
  withRestaurantPosTimeout,
  writePosMenuCache,
  type PosSavedCartItem,
} from "@/lib/restaurants/restaurant-pos-drafts";

const POS_ITEM_GRID_CLASS =
  "grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,17rem),1fr))] items-start gap-3";
import { OfferPriceText } from "@/components/products/product-offer-fields";
import { RestaurantReceiptPrint } from "./restaurant-receipt-print";
import {
  posSelectedSize,
  RestaurantPosItemCard,
} from "./restaurant-pos-item-card";
import { RestaurantPageFrame, RestaurantSurface } from "./restaurant-ui";
import {
  RestaurantPosBoard,
  type PosBoardDraft,
  type PosBoardItem,
  type PosBoardOrder,
} from "./restaurant-pos-board";
import { RestaurantPosCustomerPanel } from "./restaurant-pos-customer-panel";
import { geocodeRestaurantAddress } from "@/lib/restaurants/restaurant-geo";
import {
  branchCountryIso,
  decidePosDeliveryCoverage,
  driverServesDeliveryZone,
  matchDeliveryZone,
  posDeliveryAddressPayload,
  readPosCustomer,
  type PosDeliveryZoneChoice,
  type PosCustomerRecord,
} from "@/lib/restaurants/restaurant-pos-customer";

const callRestaurantRpc = (name: string, args?: Record<string, unknown>) =>
  withRestaurantPosTimeout(callRestaurantRpcRaw(name, args));

const POS_KEY = "restaurant-pos";

type PriceLine = RestaurantCartPriceLine & {
  product_id?: string;
  cart_item_id?: string;
  variant_snapshot?: { id?: string; name?: string } | null;
  modifiers_snapshot?: Array<{ id?: string; name?: string; quantity?: number }>;
  special_instructions?: string | null;
  item_notes?: string | null;
};

type OptionGroup = {
  id: string;
  name: string;
  minSelect: number;
  maxSelect: number;
  options: Array<{ id: string; name: string; price: number; imageUrl?: string | null }>;
};

type PosCart = { id: string; sessionKey: string; orderType: RestaurantOrderType };

type PosDraftSnapshot = {
  orderType: RestaurantOrderType;
  tableId: string;
  cart: PosCart | null;
  preview: RestaurantCartPriceSnapshot | null;
  priceChanged: boolean;
  lastTotal: number | string | null;
  categoryId: string;
  menuSearch: string;
  productId: string;
  zoneId: string;
  address: string;
  addressGovernorate: string;
  addressArea: string;
  addressNotes: string;
  deliveryApplied: boolean;
  guestName: string;
  guestPhone: string;
  paymentMethod: RestaurantPaymentMethod;
  customerId: string;
  servicePercent: string;
  appendOrder: RestaurantOrderRow | null;
  pendingItems: Array<{
    productId: string;
    quantity: number;
    variantId: string | null;
    modifierIds: string[];
    instructions: string;
  }>;
  appendKey: string;
  discountApplied: boolean;
  taxPercent: string;
  items: PosSavedCartItem[];
  unsynced: boolean;
};

type PosDraftTab = { id: string; n: number };

type PosMenuItem = RestaurantMenuItem & { variants: OptionGroup[]; modifiers: OptionGroup[] };

function readOptionGroups(value: unknown, priceKey: "priceDelta" | "price"): OptionGroup[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((group) => {
    if (!group || typeof group !== "object") return [];
    const row = group as { id?: string; name?: string; minSelect?: number; maxSelect?: number; options?: unknown };
    if (!row.id) return [];
    const options = Array.isArray(row.options) ? row.options.flatMap((option) => {
      if (!option || typeof option !== "object") return [];
      const item = option as { id?: string; name?: string; priceDelta?: number; price?: number; imageUrl?: string | null };
      if (!item.id) return [];
      return [{ id: item.id, name: item.name ?? "", price: Number(item[priceKey] ?? 0), imageUrl: item.imageUrl ?? null }];
    }) : [];
    return [{
      id: row.id,
      name: row.name ?? "",
      minSelect: Number(row.minSelect ?? 0),
      maxSelect: Number(row.maxSelect ?? 0),
      options,
    }];
  });
}

async function loadPublishedMenu(companyId: string, branchId: string, language: string) {
  let menu: { categories?: unknown; items?: unknown; branches?: unknown } | null = null;
  try {
    menu = await callRestaurantRpc("restaurant_pos_menu", {
      p_company_id: companyId,
      p_branch_id: branchId,
      p_language: ["ar", "en", "de"].includes(language) ? language : null,
    }) as { categories?: unknown; items?: unknown; branches?: unknown } | null;
    writePosMenuCache(companyId, branchId, menu);
  } catch (error) {
    const cached = readPosMenuCache(companyId, branchId);
    if (!cached || typeof cached !== "object") throw error;
    menu = cached as { categories?: unknown; items?: unknown; branches?: unknown };
  }
  const zones = (Array.isArray(menu?.branches) ? menu.branches : []).flatMap((branch) => {
    if (!branch || typeof branch !== "object") return [];
    const row = branch as { id?: string; deliveryZones?: unknown };
    if (row.id !== branchId || !Array.isArray(row.deliveryZones)) return [];
    return row.deliveryZones.flatMap((zone) => {
      if (!zone || typeof zone !== "object") return [];
      const item = zone as { id?: string; name?: string; fee?: number | string; coverageKind?: string | null; coverage_kind?: string | null };
      if (!item.id) return [];
      return [{
        id: item.id,
        name: item.name ?? "",
        is_active: true,
        fee: item.fee == null ? null : String(item.fee),
        coverageKind: item.coverageKind ?? item.coverage_kind ?? null,
      }];
    });
  });
  const seenCategories = new Set<string>();
  const categoryAlias = new Map<string, string>();
  const categoryByName = new Map<string, string>();
  const categories = (Array.isArray(menu?.categories) ? menu.categories : []).flatMap((category) => {
    if (!category || typeof category !== "object") return [];
    const row = category as { id?: string; name?: string; description?: string | null; sortOrder?: number };
    if (!row.id || seenCategories.has(row.id)) return [];
    seenCategories.add(row.id);
    const nameKey = (row.name ?? "").trim().toLowerCase();
    const existing = nameKey ? categoryByName.get(nameKey) : undefined;
    if (existing) {
      categoryAlias.set(row.id, existing);
      return [];
    }
    if (nameKey) categoryByName.set(nameKey, row.id);
    return [{ id: row.id, name: row.name ?? "", description: row.description ?? null, sort_order: Number(row.sortOrder ?? 0), is_active: true }];
  });
  const seenItems = new Set<string>();
  const items = (Array.isArray(menu?.items) ? menu.items : []).flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as {
      id?: string;
      categoryId?: string | null;
      name?: string;
      description?: string;
      price?: number;
      originalPrice?: number | null;
      offerEnabled?: boolean;
      currency?: string;
      imageUrls?: string[];
      variants?: unknown;
      modifiers?: unknown;
    };
    if (!row.id || seenItems.has(row.id)) return [];
    const categoryId = row.categoryId ? (categoryAlias.get(row.categoryId) ?? row.categoryId) : null;
    seenItems.add(row.id);
    return [{
      id: row.id,
      categoryId,
      name: row.name ?? "",
      description: row.description ?? "",
      basePrice: Number(row.price ?? 0),
      originalPrice: row.originalPrice == null ? null : Number(row.originalPrice),
      offerEnabled: row.offerEnabled === true,
      offerOriginalPrice: row.originalPrice == null ? null : Number(row.originalPrice),
      offerPrice: row.offerEnabled === true ? Number(row.price ?? 0) : null,
      currency: row.currency ?? "",
      imageUrls: row.imageUrls ?? [],
      sortOrder: 0,
      isPublished: true,
      sourceLanguage: "en" as const,
      variants: readOptionGroups(row.variants, "priceDelta"),
      modifiers: readOptionGroups(row.modifiers, "price"),
    }];
  });
  return { categories, items, zones };
}

export function RestaurantPosPage() {
  const { t, i18n } = useTranslation("common");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { showError } = useRestaurantOpsErrors();
  const access = useRestaurantPageAccess([RESTAURANT_POS_MANAGE]);
  const { companyId } = access;
  const ready = Boolean(companyId) && access.isReady && access.canView;
  const branchState = useRestaurantBranches(companyId, ready);
  const { branchId } = branchState;
  useRestaurantLiveSession(ready && Boolean(branchId));

  const [orderType, setOrderType] = useState<RestaurantOrderType>("takeaway");
  const [tableId, setTableId] = useState("");
  const [cart, setCart] = useState<PosCart | null>(null);
  const [preview, setPreview] = useState<RestaurantCartPriceSnapshot | null>(null);
  const [priceChanged, setPriceChanged] = useState(false);
  const lastTotalRef = useRef<number | string | null>(null);
  // One key per batch of added items: stable across retries, new for the next round.
  const appendKeyRef = useRef("");
  const [categoryId, setCategoryId] = useState("");
  const [menuSearch, setMenuSearch] = useState("");
  const [productId, setProductId] = useState("");
  const [zoneId, setZoneId] = useState("");
  const [coverageFee, setCoverageFee] = useState<string | null>(null);
  const [coverageMessage, setCoverageMessage] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const [addressGovernorate, setAddressGovernorate] = useState("");
  const [addressArea, setAddressArea] = useState("");
  const [addressNotes, setAddressNotes] = useState("");
  const [customerCreating, setCustomerCreating] = useState(false);
  const [customerEditing, setCustomerEditing] = useState(false);
  const [customerDraft, setCustomerDraft] = useState({
    name: "",
    phone: "",
    secondaryPhone: "",
    governorate: "",
    cityArea: "",
    address: "",
    notes: "",
    street: "",
    buildingNumber: "",
    floor: "",
    apartment: "",
    landmark: "",
  });
  const [phoneRegion, setPhoneRegion] = useState<string | null>(null);
  const [selectedAddressId, setSelectedAddressId] = useState("");
  const [addingAddress, setAddingAddress] = useState(false);
  const [addressLatitude, setAddressLatitude] = useState<number | null>(null);
  const [addressLongitude, setAddressLongitude] = useState<number | null>(null);
  const [customerAddresses, setCustomerAddresses] = useState<PosCustomerRecord["addresses"]>([]);
  const [selectedSecondaryPhone, setSelectedSecondaryPhone] = useState("");
  const [deliveryApplied, setDeliveryApplied] = useState(false);
  const [guestName, setGuestName] = useState("");
  const [guestPhone, setGuestPhone] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<RestaurantPaymentMethod>("cash");
  const [confirmed, setConfirmed] = useState<RestaurantOrderRow | null>(null);
  const [appendOrder, setAppendOrder] = useState<RestaurantOrderRow | null>(null);
  const [pendingItems, setPendingItems] = useState<Array<{
    productId: string;
    quantity: number;
    variantId: string | null;
    modifierIds: string[];
    instructions: string;
  }>>([]);
  const [composerOpen, setComposerOpen] = useState(false);
  const [drafts, setDrafts] = useState<PosDraftTab[]>([]);
  const [activeDraftId, setActiveDraftId] = useState("");
  const [selectedVariants, setSelectedVariants] = useState<Record<string, string>>({});
  const [selectedModifiers, setSelectedModifiers] = useState<Record<string, Record<string, number>>>({});
  const [customerSearch, setCustomerSearch] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [discountApplied, setDiscountApplied] = useState(false);
  const [taxPercent, setTaxPercent] = useState("");
  const [servicePercent, setServicePercent] = useState("");
  const [offline, setOffline] = useState(false);
  const [printPrompt, setPrintPrompt] = useState<RestaurantOrderRow | null>(null);
  const [savedItems, setSavedItems] = useState<PosSavedCartItem[]>([]);
  const [unsynced, setUnsynced] = useState(false);
  const offlineRef = useRef(false);
  const unsyncedRef = useRef(false);
  const savedItemsRef = useRef<PosSavedCartItem[]>([]);
  offlineRef.current = offline || navigator.onLine === false;
  unsyncedRef.current = unsynced;
  savedItemsRef.current = savedItems;
  const snapshotsRef = useRef<Record<string, PosDraftSnapshot>>({});
  const draftsBranchRef = useRef("");
  const openingComposerRef = useRef(false);
  const holdComposerRef = useRef(false);
  const holdComposerTimerRef = useRef<number | null>(null);
  const repairedMenuRef = useRef("");
  const [draftsOwner, setDraftsOwner] = useState("");
  const [typeFilter, setTypeFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [boardPage, setBoardPage] = useState(1);

  useEffect(() => {
    if (!companyId || !branchId) return;
    if (draftsBranchRef.current === `${companyId}:${branchId}`) return;
    draftsBranchRef.current = `${companyId}:${branchId}`;
    const saved = readPosDrafts(companyId, branchId);
    setDraftsOwner(`${companyId}:${branchId}`);
    if (saved.length === 0) {
      setDrafts([]);
      setActiveDraftId("");
      restoreSnapshot(emptySnapshot());
      return;
    }
    setDrafts(saved.map((draft) => ({ id: draft.id, n: draft.n })));
    for (const draft of saved) {
      snapshotsRef.current[draft.id] = {
        ...emptySnapshot(),
        orderType: draft.orderType,
        tableId: draft.tableId,
        cart: draft.cart,
        preview: draft.preview,
        guestName: draft.guestName,
        guestPhone: draft.guestPhone,
        paymentMethod: draft.paymentMethod,
        zoneId: draft.zoneId,
        address: draft.address,
        addressGovernorate: draft.addressGovernorate ?? "",
        addressArea: draft.addressArea ?? "",
        addressNotes: draft.addressNotes ?? "",
        deliveryApplied: draft.deliveryApplied,
        discountApplied: draft.discountApplied === true,
        taxPercent: draft.taxPercent ?? "",
        servicePercent: draft.servicePercent ?? "",
        customerId: draft.customerId ?? "",
        items: draft.items ?? [],
        unsynced: Boolean(draft.unsynced),
      };
    }
    const first = saved[0]!;
    setActiveDraftId(first.id);
    restoreSnapshot(snapshotsRef.current[first.id]!);
  }, [branchId, companyId]);

  useEffect(() => {
    setCoverageFee(null);
    setCoverageMessage(null);
    setZoneId("");
    const branch = branchState.branches.find((item) => item.id === branchId);
    setPhoneRegion(branchCountryIso(branch?.country) ?? null);
  }, [branchId, branchState.branches]);

  useEffect(() => {
    if (!companyId || !branchId || drafts.length === 0) return;
    if (draftsOwner !== `${companyId}:${branchId}`) return;
    persistDrafts();
  }, [address, addressArea, addressGovernorate, addressNotes, branchId, cart, companyId, customerId, deliveryApplied, discountApplied, drafts, draftsOwner, guestName, guestPhone, orderType, paymentMethod, preview, savedItems, servicePercent, tableId, taxPercent, unsynced, zoneId]);

  useEffect(() => {
    const goOffline = () => setOffline(true);
    const resume = () => {
      if (!unsynced) {
        setOffline(false);
        return;
      }
      work.mutate(async () => {
        await syncLocalDraft();
      });
    };
    window.addEventListener("offline", goOffline);
    window.addEventListener("online", resume);
    return () => {
      window.removeEventListener("offline", goOffline);
      window.removeEventListener("online", resume);
    };
  }, [unsynced]);

  const tablesQuery = useQuery({
    queryKey: [POS_KEY, companyId, "tables", branchId],
    enabled: ready && Boolean(branchId),
    queryFn: async () =>
      restaurantRpcRows<RestaurantTableRow>(
        await callRestaurantRpc("restaurant_table_list", { p_branch_id: branchId }),
      ),
  });

  const menuQuery = useQuery({
    queryKey: [POS_KEY, companyId, "menu", branchId],
    enabled: ready && Boolean(branchId),
    refetchInterval: 8_000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
    refetchOnMount: "always",
    queryFn: () => loadPublishedMenu(companyId!, branchId, i18n.language.split("-")[0] ?? ""),
  });
  useEffect(() => {
    if (!companyId || !branchId || !menuQuery.data) return;
    const repairKey = `${companyId}:${branchId}:${menuQuery.data.items.map((item) => item.id).join(",")}`;
    if (repairedMenuRef.current === repairKey) return;
    repairedMenuRef.current = repairKey;
    void repairRestaurantPublishedFoodImages({
      companyId,
      items: menuQuery.data.items,
      categories: menuQuery.data.categories,
    }).then((repaired) => {
      if (repaired > 0) {
        void queryClient.invalidateQueries({ queryKey: [POS_KEY, companyId, "menu", branchId] });
        void queryClient.invalidateQueries({ queryKey: [POS_KEY, companyId, "board", branchId] });
      }
    }).catch(() => {
      repairedMenuRef.current = "";
    });
  }, [branchId, companyId, menuQuery.data, queryClient]);
  const draftRefIds = (() => {
    const productIds = new Set<string>();
    const variantIds = new Set<string>();
    const modifierIds = new Set<string>();
    const collect = (rows: Array<{ productId: string; variantId: string | null; modifierIds: string[] }>) => {
      for (const row of rows) {
        if (row.productId) productIds.add(row.productId);
        if (row.variantId) variantIds.add(row.variantId);
        for (const modifierId of row.modifierIds) modifierIds.add(modifierId);
      }
    };
    collect(savedItems);
    collect(pendingItems);
    for (const snapshot of Object.values(snapshotsRef.current)) {
      collect(snapshot.items ?? []);
      collect(snapshot.pendingItems ?? []);
    }
    return {
      productIds: [...productIds].sort(),
      variantIds: [...variantIds].sort(),
      modifierIds: [...modifierIds].sort(),
    };
  })();
  const menuRefsQuery = useQuery({
    queryKey: [POS_KEY, companyId, "menu-refs", draftRefIds.productIds.join(","), draftRefIds.variantIds.join(","), draftRefIds.modifierIds.join(",")],
    enabled: ready && Boolean(companyId) && draftRefIds.productIds.length > 0,
    queryFn: async () => readPosMenuRefs(await callRestaurantRpc("restaurant_pos_resolve_menu_refs", {
      p_company_id: companyId,
      p_product_ids: draftRefIds.productIds,
      p_variant_ids: draftRefIds.variantIds,
      p_modifier_ids: draftRefIds.modifierIds,
    })),
  });
  const menuRefs: PosMenuRefs = menuRefsQuery.data ?? emptyPosMenuRefs();
  const feesQuery = useQuery({
    queryKey: [POS_KEY, companyId, "fees", branchId],
    enabled: ready && Boolean(branchId),
    refetchOnMount: "always",
    queryFn: async () => {
      const data = await callRestaurantRpc("restaurant_pos_fee_settings", { p_branch_id: branchId });
      if (!data || typeof data !== "object") return null;
      const row = data as Record<string, unknown>;
      return {
        currency: typeof row.currency === "string" ? row.currency : "",
        taxEnabled: row.taxEnabled === true,
        taxMode: row.taxMode === "inclusive" || row.taxMode === "exclusive" ? row.taxMode : null,
        taxPercent: Number(row.taxPercent ?? 0) || 0,
        serviceEnabled: row.serviceEnabled === true,
        servicePercent: Number(row.servicePercent ?? 0) || 0,
        discountEnabled: row.discountEnabled === true,
        discountType: row.discountType === "amount" ? "amount" : "percent",
        discountValue: Number(row.discountValue ?? 0) || 0,
        discountPosEnabled: row.discountPosEnabled === true,
      } satisfies PosFeeSettings;
    },
  });
  const fees = feesQuery.data ?? null;
  const boardQuery = useQuery({
    queryKey: [POS_KEY, companyId, "board", branchId],
    enabled: ready && Boolean(branchId),
    refetchInterval: 10_000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
    refetchOnMount: "always",
    queryFn: async () => {
      const data = await callRestaurantRpc("restaurant_pos_order_board", {
        p_branch_id: branchId,
        p_limit: 100,
      });
      return Array.isArray(data) ? data : [];
    },
  });
  const zones = menuQuery.data?.zones ?? [];
  const zoneListQuery = useQuery({
    queryKey: [POS_KEY, companyId, "zones", branchId],
    enabled: ready && Boolean(branchId),
    queryFn: async () => {
      const rows = restaurantRpcRows<{
        id: string;
        name: string;
        delivery_fee: number | string | null;
        is_active: boolean;
        coverage_kind: string | null;
      }>(await callRestaurantRpc("restaurant_delivery_zone_list", { p_branch_id: branchId }));
      return rows.map((zone) => ({
        id: zone.id,
        name: zone.name,
        is_active: zone.is_active !== false,
        fee: zone.delivery_fee == null ? null : String(zone.delivery_fee),
        coverageKind: zone.coverage_kind,
      } satisfies PosDeliveryZoneChoice));
    },
  });
  const deliveryZones = zoneListQuery.data ?? zones;
  const customerLookup = useQuery({
    queryKey: [POS_KEY, companyId, "customers", customerSearch.trim(), phoneRegion],
    enabled: composerOpen && Boolean(companyId) && customerSearch.trim().length >= 2,
    queryFn: async () => {
      const data = await callRestaurantRpc("restaurant_pos_customer_search", {
        p_company_id: companyId,
        p_query: customerSearch.trim(),
        p_country_iso: phoneRegion,
      });
      return Array.isArray(data) ? data.flatMap((row) => {
        const customer = readPosCustomer(row);
        return customer ? [customer] : [];
      }) : [];
    },
  });
  useEffect(() => {
    if (customerId) {
      setCustomerCreating(false);
      return;
    }
    if (!composerOpen || customerSearch.trim().length < 2) return;
    if (!customerLookup.isSuccess || customerLookup.isFetching) return;
    const matches = customerLookup.data ?? [];
    if (matches.length > 0) {
      setCustomerCreating(false);
      return;
    }
    const typed = customerSearch.trim();
    const phoneLike = /^\+?\d[\d\s-]{1,}$/.test(typed);
    setCustomerCreating(true);
    setCustomerDraft((current) => ({
      ...current,
      name: current.name || (phoneLike ? "" : typed),
      phone: phoneLike && (!current.phone || typed.startsWith(current.phone) || current.phone.startsWith(typed))
        ? typed
        : current.phone,
    }));
  }, [composerOpen, customerId, customerLookup.data, customerLookup.isFetching, customerLookup.isSuccess, customerSearch]);
  useEffect(() => {
    if (!composerOpen || !customerId || !companyId || customerAddresses.length > 0) return;
    const phone = guestPhone.trim();
    if (phone.length < 2) return;
    let cancelled = false;
    void callRestaurantRpc("restaurant_pos_customer_search", {
      p_company_id: companyId,
      p_query: phone,
      p_country_iso: phoneRegion,
    }).then((data) => {
      if (cancelled || !Array.isArray(data)) return;
      const customer = data.flatMap((row) => {
        const parsed = readPosCustomer(row);
        return parsed && parsed.id === customerId ? [parsed] : [];
      })[0];
      if (!customer) return;
      const preferred = customer.addresses.find((item) => item.isDefault) ?? customer.addresses[0];
      setCustomerAddresses(customer.addresses);
      setSelectedSecondaryPhone(customer.secondaryPhone);
      setSelectedAddressId(preferred?.id ?? "");
      if (preferred) {
        setCustomerDraft((current) => ({
          ...current,
          street: preferred.street,
          buildingNumber: preferred.buildingNumber,
          floor: preferred.floor,
          apartment: preferred.apartment,
          landmark: preferred.landmark,
          cityArea: preferred.district || preferred.city,
          address: preferred.addressLine || preferred.street,
        }));
      }
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [composerOpen, companyId, customerAddresses.length, customerId, guestPhone, phoneRegion]);
  const resetOrder = () => {
    setCart(null);
    setPreview(null);
    setPriceChanged(false);
    lastTotalRef.current = null;
    setProductId("");
    setTableId("");
    setZoneId("");
    setAddress("");
    setAddressGovernorate("");
    setAddressArea("");
    setAddressNotes("");
    setCustomerCreating(false);
    setCustomerEditing(false);
    setCustomerDraft({ name: "", phone: "", secondaryPhone: "", governorate: "", cityArea: "", address: "", notes: "", street: "", buildingNumber: "", floor: "", apartment: "", landmark: "" });
    setSelectedAddressId("");
    setAddressLatitude(null);
    setAddressLongitude(null);
    setDeliveryApplied(false);
    setGuestName("");
    setGuestPhone("");
    setCustomerSearch("");
    setCustomerId("");
    setCoverageFee(null);
    setCoverageMessage(null);
    setAppendOrder(null);
    setPendingItems([]);
    setDiscountApplied(false);
    setTaxPercent("");
    setServicePercent("");
    setSavedItems([]);
    setUnsynced(false);
    setOffline(false);
  };

  const emptySnapshot = (): PosDraftSnapshot => ({
    orderType: "takeaway",
    tableId: "",
    cart: null,
    preview: null,
    priceChanged: false,
    lastTotal: null,
    categoryId: "",
    menuSearch: "",
    productId: "",
    zoneId: "",
    address: "",
    addressGovernorate: "",
    addressArea: "",
    addressNotes: "",
    deliveryApplied: false,
    guestName: "",
    guestPhone: "",
    paymentMethod: "cash",
    customerId: "",
    servicePercent: "",
    appendOrder: null,
    pendingItems: [],
    appendKey: "",
    discountApplied: false,
    taxPercent: "",
    items: [],
    unsynced: false,
  });

  const captureSnapshot = (): PosDraftSnapshot => ({
    orderType,
    tableId,
    cart,
    preview,
    priceChanged,
    lastTotal: lastTotalRef.current,
    categoryId,
    menuSearch,
    productId,
    zoneId,
    address,
    addressGovernorate,
    addressArea,
    addressNotes,
    deliveryApplied,
    guestName,
    guestPhone,
    paymentMethod,
    customerId,
    servicePercent,
    appendOrder,
    pendingItems,
    appendKey: appendKeyRef.current,
    discountApplied,
    taxPercent,
    items: savedItems,
    unsynced,
  });

  const restoreSnapshot = (snapshot: PosDraftSnapshot) => {
    setOrderType(snapshot.orderType);
    setTableId(snapshot.tableId);
    setCart(snapshot.cart);
    setPreview(snapshot.preview);
    setPriceChanged(snapshot.priceChanged);
    lastTotalRef.current = snapshot.lastTotal;
    setCategoryId(snapshot.categoryId);
    setMenuSearch(snapshot.menuSearch);
    setProductId(snapshot.productId);
    setZoneId(snapshot.zoneId);
    setAddress(snapshot.address);
    setAddressGovernorate(snapshot.addressGovernorate ?? "");
    setAddressArea(snapshot.addressArea ?? "");
    setAddressNotes(snapshot.addressNotes ?? "");
    setCustomerCreating(false);
    setCustomerEditing(false);
    setDeliveryApplied(snapshot.deliveryApplied);
    setGuestName(snapshot.guestName);
    setGuestPhone(snapshot.guestPhone);
    setPaymentMethod(snapshot.paymentMethod);
    setCustomerId(snapshot.customerId ?? "");
    setServicePercent(snapshot.servicePercent ?? "");
    setAppendOrder(snapshot.appendOrder);
    setPendingItems(snapshot.pendingItems);
    appendKeyRef.current = snapshot.appendKey;
    setDiscountApplied(snapshot.discountApplied === true);
    setTaxPercent(snapshot.taxPercent ?? "");
    setServicePercent(snapshot.servicePercent ?? "");
    setCustomerId(snapshot.customerId ?? "");
    setSavedItems(snapshot.items ?? []);
    setUnsynced(Boolean(snapshot.unsynced));
  };

  const persistDrafts = (nextDrafts = drafts) => {
    if (!companyId || !branchId) return;
    const current = captureSnapshot();
    if (activeDraftId) snapshotsRef.current[activeDraftId] = current;
    writePosDrafts(companyId, branchId, nextDrafts.map((draft) => {
      const snapshot = draft.id === activeDraftId ? current : snapshotsRef.current[draft.id] ?? emptySnapshot();
      return {
        id: draft.id,
        n: draft.n,
        orderType: snapshot.orderType,
        tableId: snapshot.tableId,
        cart: snapshot.cart,
        preview: snapshot.preview,
        guestName: snapshot.guestName,
        guestPhone: snapshot.guestPhone,
        paymentMethod: snapshot.paymentMethod,
        zoneId: snapshot.zoneId,
        address: snapshot.address,
        addressGovernorate: snapshot.addressGovernorate,
        addressArea: snapshot.addressArea,
        addressNotes: snapshot.addressNotes,
        deliveryApplied: snapshot.deliveryApplied,
        discountApplied: snapshot.discountApplied,
        taxPercent: snapshot.taxPercent,
        servicePercent: snapshot.servicePercent,
        customerId: snapshot.customerId,
        items: snapshot.items,
        unsynced: snapshot.unsynced,
      };
    }));
  };

  const saveActiveDraft = () => {
    if (!activeDraftId) return;
    snapshotsRef.current[activeDraftId] = captureSnapshot();
    persistDrafts();
  };

  const openComposer = () => {
    if (!branchId || composerOpen || openingComposerRef.current) return;
    openingComposerRef.current = true;
    setConfirmed(null);
    saveActiveDraft();
    const id = crypto.randomUUID();
    const n = drafts.reduce((next, draft) => Math.max(next, draft.n + 1), drafts.length === 0 ? 1 : 0);
    setDrafts((current) => [...current, { id, n }]);
    setActiveDraftId(id);
    snapshotsRef.current[id] = emptySnapshot();
    restoreSnapshot(emptySnapshot());
    setComposerOpen(true);
    work.mutate(async () => {
      await createCart("takeaway", "");
    });
  };

  const addDraft = () => {
    saveActiveDraft();
    const id = crypto.randomUUID();
    const n = drafts.reduce((next, draft) => Math.max(next, draft.n + 1), 1);
    setDrafts((current) => [...current, { id, n }]);
    setActiveDraftId(id);
    snapshotsRef.current[id] = emptySnapshot();
    restoreSnapshot(emptySnapshot());
    if (branchId) startOrder();
  };

  const switchDraft = (id: string) => {
    if (id === activeDraftId) return;
    saveActiveDraft();
    setActiveDraftId(id);
    restoreSnapshot(snapshotsRef.current[id] ?? emptySnapshot());
  };

  /** The server price is the only total shown; it is reloaded after every cart change. */
  const reprice = async (target: PosCart): Promise<boolean> => {
    const view = (await callRestaurantRpc("restaurant_cart_get", {
      p_cart_id: target.id,
      p_session_key: target.sessionKey,
    })) as { items?: Array<{
      product_id?: string;
      quantity?: number;
      variant_id?: string | null;
      modifier_ids?: string[];
    }> } | null;
    setSavedItems((view?.items ?? []).flatMap((item) => item.product_id ? [{
      productId: item.product_id,
      quantity: Number(item.quantity ?? 1),
      variantId: item.variant_id ?? null,
      modifierIds: item.modifier_ids ?? [],
    }] : []));
    setOffline(false);
    setUnsynced(false);
    if (!view?.items?.length) {
      setPreview(null);
      setPriceChanged(false);
      lastTotalRef.current = null;
      return false;
    }
    const next = parseRestaurantCartPrice(
      await callRestaurantRpc("restaurant_cart_price", { p_cart_id: target.id, p_session_key: target.sessionKey }),
    );
    if (!next) throw new Error("invalid_price");
    const changed = restaurantDisplayedPriceChanged(lastTotalRef.current, next.total);
    lastTotalRef.current = next.total;
    setPreview(next);
    return changed;
  };

  const showLocalDraft = (nextItems: PosSavedCartItem[], nextDiscount = discountApplied) => {
    setSavedItems(nextItems);
    setPreview(priceLocalPosCart(nextItems, menuQuery.data?.items ?? [], nextDiscount, preview, orderType, fees));
    setUnsynced(true);
    setOffline(true);
  };

  const syncLocalDraft = async (snapshot?: PosDraftSnapshot) => {
    const type = snapshot?.orderType ?? orderType;
    const table = snapshot?.tableId ?? tableId;
    const draftItems = snapshot?.items ?? savedItems;
    const discount = snapshot?.discountApplied ?? discountApplied;
    if (!branchId) return;
    if (type === "dine_in" && !table) return;
    let target = snapshot?.cart ?? cart;
    if (target) {
      try {
        await callRestaurantRpc("restaurant_cart_get", { p_cart_id: target.id, p_session_key: target.sessionKey });
      } catch (error) {
        if (isRestaurantNetworkError(error)) throw error;
        target = null;
      }
    }
    if (!target) target = await createCart(type, table);
    const view = (await callRestaurantRpc("restaurant_cart_get", {
      p_cart_id: target.id,
      p_session_key: target.sessionKey,
    })) as { items?: Array<{ id?: string }> } | null;
    for (const line of view?.items ?? []) {
      if (!line.id) continue;
      await callRestaurantRpc("restaurant_cart_remove_item", {
        p_cart_id: target.id,
        p_item_id: line.id,
        p_session_key: target.sessionKey,
      });
    }
    for (const item of draftItems) {
      await callRestaurantRpc("restaurant_cart_add_item", {
        p_cart_id: target.id,
        p_product_id: item.productId,
        p_quantity: item.quantity,
        p_variant_id: item.variantId,
        p_modifier_ids: item.modifierIds,
        p_special_instructions: null,
        p_item_notes: null,
        p_session_key: target.sessionKey,
      });
    }
    if (access.can(RESTAURANT_POS_ADJUST)) {
      await callRestaurantRpc("restaurant_pos_cart_set_adjustments", {
        p_cart_id: target.id,
        p_discount_applied: discount,
        p_tax_percent: null,
        p_session_key: target.sessionKey,
      });
    }
    const linkedCustomer = snapshot?.customerId ?? customerId;
    if (linkedCustomer) {
      await callRestaurantRpc("restaurant_pos_cart_set_customer", {
        p_cart_id: target.id,
        p_customer_id: linkedCustomer,
        p_session_key: target.sessionKey,
      });
    }
    await reprice(target);
    setUnsynced(false);
    setOffline(false);
  };

  const work = useMutation({
    mutationFn: (run: () => Promise<void>) => run(),
    onError: (error: Error) => {
      if (isRestaurantNetworkError(error)) setOffline(true);
      showError(t("restaurantPos.failed"), error);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: [POS_KEY, companyId, "tables"] }),
  });

  const dropFailedEmptyDraft = () => {
    if (cart || !activeDraftId) return;
    const draftId = activeDraftId;
    const nextDrafts = drafts.filter((draft) => draft.id !== draftId);
    delete snapshotsRef.current[draftId];
    if (companyId && branchId) {
      writePosDrafts(companyId, branchId, nextDrafts.map((draft) => {
        const saved = snapshotsRef.current[draft.id] ?? emptySnapshot();
        return {
          id: draft.id,
          n: draft.n,
          orderType: saved.orderType,
          tableId: saved.tableId,
          cart: saved.cart,
          preview: saved.preview,
          guestName: saved.guestName,
          guestPhone: saved.guestPhone,
          paymentMethod: saved.paymentMethod,
          zoneId: saved.zoneId,
          address: saved.address,
          addressGovernorate: saved.addressGovernorate,
          addressArea: saved.addressArea,
          addressNotes: saved.addressNotes,
          deliveryApplied: saved.deliveryApplied,
          discountApplied: saved.discountApplied,
          taxPercent: saved.taxPercent,
          servicePercent: saved.servicePercent,
          customerId: saved.customerId,
          items: saved.items,
          unsynced: saved.unsynced,
        };
      }));
    }
    setDrafts(nextDrafts);
    resetOrder();
    openingComposerRef.current = false;
    setComposerOpen(false);
    const next = nextDrafts[0];
    setActiveDraftId(next?.id ?? "");
    restoreSnapshot(next ? snapshotsRef.current[next.id] ?? emptySnapshot() : emptySnapshot());
  };

  const createCart = async (type: RestaurantOrderType, table: string): Promise<PosCart> => {
    const language = i18n.language.split("-")[0] ?? "";
    let row: RestaurantCartRow | undefined;
    try {
      row = restaurantRpcRows<RestaurantCartRow>(await callRestaurantRpc("restaurant_pos_cart_create", {
        p_branch_id: branchId,
        p_order_type: type,
        p_table_id: type === "dine_in" ? table : null,
        p_content_language: ["ar", "en", "de"].includes(language) ? language : null,
      }))[0];
    } catch (error) {
      dropFailedEmptyDraft();
      throw error;
    }
    if (!row?.id || !row.session_key) {
      dropFailedEmptyDraft();
      throw new Error("cart_not_found");
    }
    const next = { id: row.id, sessionKey: row.session_key, orderType: type };
    setConfirmed(null);
    setOrderType(type);
    setTableId(type === "dine_in" ? table : "");
    setCart(next);
    setDeliveryApplied(type !== "delivery");
    if (customerId) {
      await callRestaurantRpc("restaurant_pos_cart_set_customer", {
        p_cart_id: next.id,
        p_customer_id: customerId,
        p_session_key: next.sessionKey,
      });
    }
    return next;
  };

  const ensureCart = async (): Promise<PosCart> => {
    if (cart) return cart;
    if (orderType === "dine_in" && !tableId) throw new Error("table_required");
    return createCart(orderType, tableId);
  };

  const startOrder = () => work.mutate(async () => {
    await ensureCart();
  });

  const chooseOrderType = (type: RestaurantOrderType) => {
    if (work.isPending) return;
    setOrderType(type);
    setDeliveryApplied(type !== "delivery");
    if (type !== "delivery") {
      setCoverageFee(null);
      setCoverageMessage(null);
    }
    if (type !== "dine_in") setTableId("");
    if (type === "dine_in") {
      if (!tableId) return;
    }
    if (!cart) {
      if (type !== "dine_in" && branchId) work.mutate(async () => {
        const next = await createCart(type, "");
        if (type === "delivery" && customerId) {
          await resolveDeliveryCoverage({
            governorate: addressGovernorate,
            cityArea: addressArea,
            address,
            notes: addressNotes,
          }, next);
        }
      });
      return;
    }
    work.mutate(async () => {
      const row = restaurantRpcRows<RestaurantCartRow>(await callRestaurantRpc("restaurant_pos_cart_set_order_type", {
        p_cart_id: cart.id,
        p_order_type: type,
        p_table_id: type === "dine_in" ? tableId : null,
        p_session_key: cart.sessionKey,
      }))[0];
      if (!row?.id) throw new Error("cart_not_found");
      const next = { ...cart, orderType: type };
      setCart(next);
      if (type === "delivery" && customerId) {
        await resolveDeliveryCoverage({
          governorate: addressGovernorate,
          cityArea: addressArea,
          address,
          notes: addressNotes,
        }, next);
        return;
      }
      if (savedItems.length > 0 || preview) await reprice(next);
    });
  };

  const discardDraft = (draftId: string) => {
    if (!draftId) return;
    work.mutate(async () => {
      const snapshot = draftId === activeDraftId
        ? captureSnapshot()
        : snapshotsRef.current[draftId];
      if (snapshot?.cart?.id) {
        try {
          await callRestaurantRpc("restaurant_pos_cart_discard", { p_cart_id: snapshot.cart.id });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (!/cart_not_open|cart_not_found/.test(message)) throw error;
        }
      }
      const nextDrafts = drafts.filter((draft) => draft.id !== draftId);
      delete snapshotsRef.current[draftId];
      if (companyId && branchId) {
        writePosDrafts(companyId, branchId, nextDrafts.map((draft) => {
          const saved = snapshotsRef.current[draft.id] ?? emptySnapshot();
          return {
            id: draft.id,
            n: draft.n,
            orderType: saved.orderType,
            tableId: saved.tableId,
            cart: saved.cart,
            preview: saved.preview,
            guestName: saved.guestName,
            guestPhone: saved.guestPhone,
            paymentMethod: saved.paymentMethod,
            zoneId: saved.zoneId,
            address: saved.address,
            addressGovernorate: saved.addressGovernorate,
            addressArea: saved.addressArea,
            addressNotes: saved.addressNotes,
            deliveryApplied: saved.deliveryApplied,
            discountApplied: saved.discountApplied,
            taxPercent: saved.taxPercent,
            servicePercent: saved.servicePercent,
            customerId: saved.customerId,
            items: saved.items,
            unsynced: saved.unsynced,
          };
        }));
      }
      setDrafts(nextDrafts);
      if (draftId !== activeDraftId) return;
      resetOrder();
      openingComposerRef.current = false;
      setComposerOpen(false);
      const next = nextDrafts[0];
      setActiveDraftId(next?.id ?? "");
      restoreSnapshot(next ? snapshotsRef.current[next.id] ?? emptySnapshot() : emptySnapshot());
    });
  };

  const addItem = (input: {
    productId: string;
    quantity: number;
    variantId: string | null;
    modifierIds: string[];
    instructions: string;
  }) => work.mutate(async () => {
    if (appendOrder) {
      appendKeyRef.current = crypto.randomUUID();
      setPendingItems((current) => [...current, input]);
      setProductId("");
      return;
    }
    await callRestaurantRpc("restaurant_cart_add_item", {
      p_cart_id: cart!.id,
      p_product_id: input.productId,
      p_quantity: input.quantity,
      p_variant_id: input.variantId,
      p_modifier_ids: input.modifierIds,
      p_special_instructions: input.instructions.trim() || null,
      p_item_notes: null,
      p_session_key: cart!.sessionKey,
    });
    setProductId("");
    await reprice(cart!);
  });

  const expandModifierCounts = (counts: Record<string, number>) =>
    Object.entries(counts).flatMap(([id, quantity]) => Array.from({ length: Math.max(0, quantity) }, () => id));

  const modifierIdsFromSnapshot = (snapshot: PriceLine["modifiers_snapshot"]) =>
    (snapshot ?? []).flatMap((modifier) => {
      if (!modifier.id) return [];
      const quantity = Math.max(1, Number(modifier.quantity ?? 1) || 1);
      return Array.from({ length: quantity }, () => modifier.id!);
    });

  const sameModifiers = (left: string[], right: string[]) =>
    [...left].sort().join(",") === [...right].sort().join(",");

  const bumpItem = (item: PosMenuItem, delta: 1 | -1) => work.mutate(async () => {
    const variantId = posSelectedSize(item, selectedVariants[item.id] ?? "")?.id ?? null;
    const modifierIds = expandModifierCounts(selectedModifiers[item.id] ?? {});
    if (appendOrder) {
      const variantId = posSelectedSize(item, selectedVariants[item.id] ?? "")?.id ?? null;
      const modifierIds = expandModifierCounts(selectedModifiers[item.id] ?? {});
      if (delta > 0) {
        appendKeyRef.current = crypto.randomUUID();
        setPendingItems((current) => [...current, {
          productId: item.id,
          quantity: 1,
          variantId,
          modifierIds,
          instructions: "",
        }]);
      } else {
        setPendingItems((current) => {
          const index = [...current].reverse().findIndex((row) => row.productId === item.id);
          if (index < 0) return current;
          const real = current.length - 1 - index;
          const row = current[real]!;
          if (row.quantity <= 1) return current.filter((_, itemIndex) => itemIndex !== real);
          return current.map((entry, itemIndex) => itemIndex === real ? { ...entry, quantity: entry.quantity - 1 } : entry);
        });
      }
      return;
    }
    const localNext = () => bumpLocalPosItems(savedItemsRef.current, {
      productId: item.id,
      quantity: 1,
      variantId,
      modifierIds,
    }, delta);
    if (offlineRef.current || unsyncedRef.current || navigator.onLine === false) {
      showLocalDraft(localNext());
      return;
    }
    try {
    const target = await ensureCart();
    const view = (await callRestaurantRpc("restaurant_cart_get", {
      p_cart_id: target.id,
      p_session_key: target.sessionKey,
    })) as { items?: Array<{
      id?: string;
      product_id?: string;
      quantity?: number;
      variant_id?: string | null;
      modifier_ids?: string[];
    }> } | null;
    const line = (view?.items ?? []).find((row) =>
      row.product_id === item.id
      && (row.variant_id ?? null) === variantId
      && sameModifiers(modifierIds, row.modifier_ids ?? []),
    );
    const lineId = line?.id;
    const quantity = Number(line?.quantity ?? 0);
    if (delta > 0) {
      if (lineId && quantity > 0) {
        await callRestaurantRpc("restaurant_cart_update_item", {
          p_cart_id: target.id,
          p_item_id: lineId,
          p_quantity: Math.min(99, quantity + 1),
          p_variant_id: variantId,
          p_modifier_ids: modifierIds,
          p_special_instructions: null,
          p_item_notes: null,
          p_session_key: target.sessionKey,
        });
      } else {
        await callRestaurantRpc("restaurant_cart_add_item", {
          p_cart_id: target.id,
          p_product_id: item.id,
          p_quantity: 1,
          p_variant_id: variantId,
          p_modifier_ids: modifierIds,
          p_special_instructions: null,
          p_item_notes: null,
          p_session_key: target.sessionKey,
        });
      }
    } else if (lineId && quantity > 1) {
      await callRestaurantRpc("restaurant_cart_update_item", {
        p_cart_id: target.id,
        p_item_id: lineId,
        p_quantity: quantity - 1,
        p_variant_id: variantId,
        p_modifier_ids: modifierIds,
        p_special_instructions: null,
        p_item_notes: null,
        p_session_key: target.sessionKey,
      });
    } else if (lineId) {
      await callRestaurantRpc("restaurant_cart_remove_item", {
        p_cart_id: target.id,
        p_item_id: lineId,
        p_session_key: target.sessionKey,
      });
    }
    await reprice(target);
    } catch (error) {
      if (!isRestaurantNetworkError(error)) throw error;
      showLocalDraft(localNext());
    }
  });

  const changeExtraQuantity = (item: PosMenuItem, modifierId: string, quantity: number) => {
    const previous = selectedModifiers[item.id] ?? {};
    const next = { ...previous };
    if (quantity <= 0) delete next[modifierId];
    else next[modifierId] = Math.min(99, quantity);
    setSelectedModifiers((current) => ({ ...current, [item.id]: next }));
    if (appendOrder) return;
    if (offlineRef.current || unsyncedRef.current || navigator.onLine === false) {
      const variantId = posSelectedSize(item, selectedVariants[item.id] ?? "")?.id ?? null;
      const previousIds = expandModifierCounts(previous);
      const nextIds = expandModifierCounts(next);
      showLocalDraft(savedItemsRef.current.map((row) =>
        row.productId === item.id && row.variantId === variantId && sameModifiers(previousIds, row.modifierIds)
          ? { ...row, modifierIds: nextIds }
          : row,
      ));
      return;
    }
    if (!cart) return;
    const variantId = posSelectedSize(item, selectedVariants[item.id] ?? "")?.id ?? null;
    work.mutate(async () => {
      const view = (await callRestaurantRpc("restaurant_cart_get", {
        p_cart_id: cart.id,
        p_session_key: cart.sessionKey,
      })) as { items?: Array<{
        id?: string;
        product_id?: string;
        quantity?: number;
        variant_id?: string | null;
        modifier_ids?: string[];
      }> } | null;
      const previousIds = expandModifierCounts(previous);
      const nextIds = expandModifierCounts(next);
      const candidates = (view?.items ?? []).filter((row) =>
        row.product_id === item.id && (row.variant_id ?? null) === variantId,
      );
      const line = candidates.find((row) => sameModifiers(previousIds, row.modifier_ids ?? []))
        ?? (candidates.length === 1 ? candidates[0] : undefined);
      if (!line?.id) return;
      await callRestaurantRpc("restaurant_cart_update_item", {
        p_cart_id: cart.id,
        p_item_id: line.id,
        p_quantity: Number(line.quantity ?? 1),
        p_variant_id: variantId,
        p_modifier_ids: nextIds,
        p_special_instructions: null,
        p_item_notes: null,
        p_session_key: cart.sessionKey,
      });
      await reprice(cart);
    });
  };

  const changeQuantity = (line: PriceLine, quantity: number) => work.mutate(async () => {
    if (offlineRef.current || unsyncedRef.current || navigator.onLine === false || String(line.cart_item_id ?? "").startsWith("local-")) {
      const localIndex = String(line.cart_item_id ?? "").startsWith("local-")
        ? Number(String(line.cart_item_id).slice("local-".length))
        : savedItems.findIndex((row) => row.productId === line.product_id && row.quantity === Number(line.quantity ?? 0));
      const nextItems = savedItems.flatMap((row, index) => {
        if (index !== localIndex) return [row];
        if (quantity < 1) return [];
        return [{ ...row, quantity }];
      });
      showLocalDraft(nextItems);
      return;
    }
    try {
    if (quantity < 1) {
      await callRestaurantRpc("restaurant_cart_remove_item", {
        p_cart_id: cart!.id,
        p_item_id: line.cart_item_id,
        p_session_key: cart!.sessionKey,
      });
    } else {
      await callRestaurantRpc("restaurant_cart_update_item", {
        p_cart_id: cart!.id,
        p_item_id: line.cart_item_id,
        p_quantity: quantity,
        p_variant_id: line.variant_snapshot?.id ?? null,
        p_modifier_ids: modifierIdsFromSnapshot(line.modifiers_snapshot),
        p_special_instructions: line.special_instructions ?? null,
        p_item_notes: line.item_notes ?? null,
        p_session_key: cart!.sessionKey,
      });
    }
    await reprice(cart!);
    } catch (error) {
      if (!isRestaurantNetworkError(error)) throw error;
      const localIndex = savedItems.findIndex((row) => row.productId === line.product_id && row.quantity === Number(line.quantity ?? 0));
      showLocalDraft(savedItems.flatMap((row, index) => {
        if (index !== localIndex) return [row];
        if (quantity < 1) return [];
        return [{ ...row, quantity }];
      }));
    }
  });

  const attachCustomer = async (customer: PosCustomerRecord, preferredAddressId?: string) => {
    setCustomerId(customer.id);
    setGuestName(customer.name);
    setGuestPhone(customer.phone);
    setAddressGovernorate(customer.governorate);
    setAddressArea(customer.cityArea);
    setAddress(customer.address);
    setAddressNotes(customer.notes);
    setAddressLatitude(customer.latitude);
    setAddressLongitude(customer.longitude);
    const preferred = customer.addresses.find((item) => item.id === preferredAddressId)
      ?? customer.addresses.find((item) => item.isDefault)
      ?? customer.addresses[0];
    setSelectedAddressId(preferred?.id ?? "");
    setAddingAddress(false);
    const preferredArea = preferred?.district || preferred?.city || customer.cityArea;
    const preferredAddress = preferred
      ? ([preferred.street, preferred.buildingNumber, preferred.floor, preferred.apartment, preferred.landmark, preferred.addressLine].filter(Boolean).join("، ") || preferred.addressLine || customer.address)
      : customer.address;
    if (preferred) {
      setAddressGovernorate(preferred.governorate || customer.governorate);
      setAddressArea(preferredArea);
      setAddress(preferredAddress);
      setAddressNotes(preferred.notes || customer.notes);
      setAddressLatitude(preferred.latitude);
      setAddressLongitude(preferred.longitude);
    }
    setCustomerDraft((current) => ({
      ...current,
      name: customer.name,
      phone: customer.phone,
      secondaryPhone: customer.secondaryPhone,
      governorate: preferred?.governorate || customer.governorate,
      cityArea: preferredArea,
      address: preferred?.addressLine || preferredAddress,
      street: preferred?.street || "",
      buildingNumber: preferred?.buildingNumber || "",
      floor: preferred?.floor || "",
      apartment: preferred?.apartment || "",
      landmark: preferred?.landmark || "",
      notes: preferred?.notes || customer.notes,
    }));
    setCustomerAddresses(customer.addresses);
    setSelectedSecondaryPhone(customer.secondaryPhone);
    setCustomerSearch("");
    setCustomerCreating(false);
    setCustomerEditing(false);
    setDeliveryApplied(false);
    if (cart) {
      await callRestaurantRpc("restaurant_pos_cart_set_customer", {
        p_cart_id: cart.id,
        p_customer_id: customer.id,
        p_session_key: cart.sessionKey,
      });
      await callRestaurantRpc("restaurant_cart_set_guest_contact", {
        p_cart_id: cart.id,
        p_guest_contact: { name: customer.name, phone: customer.phone },
        p_session_key: cart.sessionKey,
      });
    }
    if ((cart?.orderType ?? orderType) === "delivery") {
      await resolveDeliveryCoverage({
        governorate: preferred?.governorate || customer.governorate,
        cityArea: preferredArea,
        address: preferredAddress,
        notes: preferred?.notes || customer.notes,
        latitude: preferred?.latitude ?? customer.latitude,
        longitude: preferred?.longitude ?? customer.longitude,
      }, cart);
    }
  };

  const saveNewCustomer = () => work.mutate(async () => {
    const created = readPosCustomer(await callRestaurantRpc("restaurant_pos_customer_create", {
      p_company_id: companyId,
      p_name: customerDraft.name,
      p_phone: customerDraft.phone,
      p_governorate: customerDraft.governorate,
      p_city_area: customerDraft.cityArea,
      p_address: customerDraft.address,
      p_notes: customerDraft.notes,
      p_country_iso: phoneRegion,
      p_country: phoneRegion,
      p_city: customerDraft.cityArea,
      p_secondary_phone: customerDraft.secondaryPhone || null,
      p_district: customerDraft.cityArea,
      p_street: customerDraft.street || customerDraft.address,
      p_building_number: customerDraft.buildingNumber || null,
      p_floor: customerDraft.floor || null,
      p_apartment: customerDraft.apartment || null,
      p_landmark: customerDraft.landmark || null,
    }));
    if (!created) throw new Error("customer_not_found");
    await attachCustomer(created);
    void queryClient.invalidateQueries({ queryKey: ["customers"] });
  });

  const saveCustomerEdit = () => work.mutate(async () => {
    if (!customerId) return;
    const previousIds = new Set(customerAddresses.map((item) => item.id));
    const creatingAddress = addingAddress || !selectedAddressId;
    const addressLine = [customerDraft.street, customerDraft.buildingNumber, customerDraft.floor, customerDraft.apartment, customerDraft.landmark]
      .map((part) => (part ?? "").trim())
      .filter(Boolean)
      .join("، ") || customerDraft.address;
    const updated = readPosCustomer(await callRestaurantRpc("restaurant_pos_customer_update", {
      p_company_id: companyId,
      p_customer_id: customerId,
      p_name: customerDraft.name,
      p_phone: customerDraft.phone,
      p_governorate: customerDraft.governorate,
      p_city_area: customerDraft.cityArea,
      p_address: addressLine,
      p_notes: customerDraft.notes,
      p_country_iso: phoneRegion,
      p_secondary_phone: customerDraft.secondaryPhone || null,
      p_country: phoneRegion,
      p_city: customerDraft.cityArea,
      p_district: customerDraft.cityArea,
      p_street: customerDraft.street || null,
      p_building_number: customerDraft.buildingNumber || null,
      p_floor: customerDraft.floor || null,
      p_apartment: customerDraft.apartment || null,
      p_landmark: customerDraft.landmark || null,
      p_latitude: creatingAddress ? null : addressLatitude,
      p_longitude: creatingAddress ? null : addressLongitude,
      p_address_id: creatingAddress ? null : selectedAddressId,
      p_create_address: creatingAddress,
    }));
    if (!updated) throw new Error("customer_not_found");
    const savedId = creatingAddress
      ? updated.addresses.find((item) => !previousIds.has(item.id))?.id
      : selectedAddressId;
    await attachCustomer(updated, savedId);
    void queryClient.invalidateQueries({ queryKey: ["customers"] });
  });

  const selectedCustomer: PosCustomerRecord | null = customerId ? {
    id: customerId,
    name: guestName,
    phone: guestPhone,
    phoneE164: guestPhone,
    phoneCountryIso: phoneRegion ?? "",
    secondaryPhone: selectedSecondaryPhone,
    governorate: addressGovernorate,
    cityArea: addressArea,
    address,
    notes: addressNotes,
    latitude: addressLatitude,
    longitude: addressLongitude,
    addresses: customerAddresses,
  } : null;

  const guestContact = () => {
    const name = guestName.trim() || (customerCreating ? customerDraft.name.trim() : "");
    const phone = guestPhone.trim() || (customerCreating ? customerDraft.phone.trim() : "");
    if (name || phone) return { name, phone };
    const typed = customerSearch.trim();
    if (!typed) return { name: "", phone: "" };
    return /^\+?\d[\d\s-]{5,}$/.test(typed) ? { name: "", phone: typed } : { name: typed, phone: "" };
  };

  const applyDeliveryDetails = async (target: PosCart, zone: string, parts: {
    governorate: string;
    cityArea: string;
    address: string;
    notes: string;
    latitude?: number | null;
    longitude?: number | null;
  }) => {
    const line = parts.address.trim() || parts.cityArea.trim() || parts.governorate.trim();
    if (!line) throw new Error("delivery_details_required");
    if (!zone) throw new Error("delivery_details_required");
    await callRestaurantRpc("restaurant_cart_set_fulfillment", {
      p_cart_id: target.id,
      p_method: "delivery",
      p_delivery_zone_id: zone,
      p_delivery_address: posDeliveryAddressPayload({ ...parts, address: line }),
      p_session_key: target.sessionKey,
    });
    setDeliveryApplied(true);
    await reprice(target);
  };

  const resolveDeliveryCoverage = async (parts: {
    governorate: string;
    cityArea: string;
    address: string;
    notes: string;
    latitude?: number | null;
    longitude?: number | null;
  }, targetCart: PosCart | null) => {
    setDeliveryApplied(false);
    setCoverageFee(null);
    setCoverageMessage(null);
    const activeZones = deliveryZones.filter((item) => item.is_active);
    let point = parts.latitude != null && parts.longitude != null
      ? { lat: parts.latitude, lng: parts.longitude }
      : addressLatitude != null && addressLongitude != null
        ? { lat: addressLatitude, lng: addressLongitude }
        : null;
    if (!point) {
      const language = i18n.language.split("-")[0] ?? "en";
      const hits = await geocodeRestaurantAddress(parts, language);
      if (hits[0]) point = { lat: hits[0].lat, lng: hits[0].lng };
    }
    let mapped = false;
    let resolvedZoneId: string | null = null;
    if (branchId && point) {
      const result = await callRestaurantRpc("restaurant_delivery_coverage_resolve", {
        p_branch_id: branchId,
        p_latitude: point.lat,
        p_longitude: point.lng,
      }) as { mapped?: boolean; covered?: boolean; zone_id?: string; delivery_fee?: number | string };
      mapped = result?.mapped === true;
      if (result?.covered && result.zone_id) resolvedZoneId = result.zone_id;
    } else if (branchId) {
      const probe = await callRestaurantRpc("restaurant_delivery_coverage_resolve", {
        p_branch_id: branchId,
        p_latitude: null,
        p_longitude: null,
      }).catch(() => null) as { mapped?: boolean } | null;
      mapped = probe?.mapped === true;
    }
    const matchedZone = matchDeliveryZone(activeZones, parts);
    if (!matchedZone) {
      setZoneId("");
      setCoverageMessage(parts.cityArea.trim() ? t("restaurantPos.outOfCoverage") : t("restaurantPos.areaRequired"));
      return false;
    }
    const decision = decidePosDeliveryCoverage({
      zones: activeZones,
      selectedZoneId: matchedZone.id,
      mapped,
      point,
      resolvedZoneId,
    });
    if (decision.status === "needs_location") {
      setZoneId("");
      setCoverageMessage(t("restaurantPos.locationRequired"));
      return false;
    }
    if (decision.status === "needs_zone") {
      setZoneId("");
      setCoverageMessage(parts.cityArea.trim() ? t("restaurantPos.outOfCoverage") : t("restaurantPos.areaRequired"));
      return false;
    }
    if (decision.status !== "covered" || !branchId) {
      setZoneId("");
      setCoverageMessage(t("restaurantPos.outOfCoverage"));
      return false;
    }
    const zone = activeZones.find((item) => item.id === decision.zoneId);
    if (!zone || zone.fee == null) {
      setZoneId("");
      setCoverageMessage(t("restaurantPos.outOfCoverage"));
      return false;
    }
    let driversChecked = false;
    let drivers: RestaurantDriverRow[] = [];
    try {
      drivers = restaurantRpcRows<RestaurantDriverRow>(await callRestaurantRpc("restaurant_driver_list", { p_branch_id: branchId }));
      driversChecked = true;
    } catch {
      driversChecked = false;
    }
    if (driversChecked && !drivers.some((driver) => driverServesDeliveryZone(driver, branchId, zone.id))) {
      setZoneId("");
      setCoverageMessage(t("restaurantDeliveryDetails.noDrivers"));
      return false;
    }
    setZoneId(zone.id);
    setCoverageFee(decision.fee);
    setCoverageMessage(null);
    if (targetCart?.orderType === "delivery") {
      await applyDeliveryDetails(targetCart, zone.id, {
        ...parts,
        latitude: point?.lat ?? null,
        longitude: point?.lng ?? null,
      });
    }
    return true;
  };

  useEffect(() => {
    if (!composerOpen || orderType !== "delivery" || !customerId || !branchId) return;
    if (!zoneListQuery.isFetched || zoneListQuery.isFetching) return;
    void resolveDeliveryCoverage({
      governorate: addressGovernorate,
      cityArea: addressArea,
      address,
      notes: addressNotes,
      latitude: addressLatitude,
      longitude: addressLongitude,
    }, cart);
  }, [address, addressArea, addressGovernorate, addressLatitude, addressLongitude, addressNotes, branchId, cart?.id, composerOpen, customerId, orderType, zoneListQuery.dataUpdatedAt, zoneListQuery.isFetched, zoneListQuery.isFetching]);

  const confirm = () => work.mutate(async () => {
    if (unsynced || offline) {
      await syncLocalDraft();
    }
    const contact = guestContact();
    if (customerId) {
      await callRestaurantRpc("restaurant_pos_cart_set_customer", {
        p_cart_id: cart!.id,
        p_customer_id: customerId,
        p_session_key: cart!.sessionKey,
      });
    }
    if (contact.name || contact.phone) {
      setGuestName(contact.name);
      setGuestPhone(contact.phone);
      await callRestaurantRpc("restaurant_cart_set_guest_contact", {
        p_cart_id: cart!.id,
        p_guest_contact: contact,
        p_session_key: cart!.sessionKey,
      });
    }
    if (orderType === "delivery") {
      if (!customerId) throw new Error("customer_required");
      if (coverageMessage) throw new Error("delivery_area_uncovered");
      const covered = deliveryApplied || await resolveDeliveryCoverage({
        governorate: addressGovernorate,
        cityArea: addressArea,
        address,
        notes: addressNotes,
      }, cart);
      if (!covered) throw new Error("delivery_area_uncovered");
    }
    // Stop when the server total moved, so the cashier sees it before confirming.
    if (await reprice(cart!)) {
      setPriceChanged(true);
      return;
    }
    const order = restaurantRpcRows<RestaurantOrderRow>(await callRestaurantRpc("restaurant_pos_confirm", {
      p_cart_id: cart!.id,
      p_idempotency_key: cart!.id,
      p_payment_method: orderType === "dine_in" ? "cash" : paymentMethod,
    }))[0];
    if (!order?.id) throw new Error("order_not_found");
    const remainingDrafts = drafts.filter((draft) => draft.id !== activeDraftId);
    const nextType: RestaurantOrderType = orderType === "delivery" ? "delivery" : "takeaway";
    delete snapshotsRef.current[activeDraftId];
    resetOrder();
    const nextId = crypto.randomUUID();
    const nextNumber = remainingDrafts.reduce((next, draft) => Math.max(next, draft.n + 1), 1);
    const nextDrafts = [...remainingDrafts, { id: nextId, n: nextNumber }];
    const fresh = { ...emptySnapshot(), orderType: nextType, deliveryApplied: nextType !== "delivery" };
    snapshotsRef.current[nextId] = fresh;
    setDrafts(nextDrafts);
    setActiveDraftId(nextId);
    restoreSnapshot(fresh);
    setComposerOpen(true);
    openingComposerRef.current = true;
    persistDrafts(nextDrafts);
    if (branchId) await createCart(nextType, "");
    void queryClient.invalidateQueries({ queryKey: [POS_KEY, companyId, "board", branchId] });
    holdComposer();
    setPrintPrompt(order);
    toast({ title: t("restaurantPos.orderPlaced") });
  });

  const holdComposer = () => {
    holdComposerRef.current = true;
    setComposerOpen(true);
    if (holdComposerTimerRef.current != null) window.clearTimeout(holdComposerTimerRef.current);
    holdComposerTimerRef.current = window.setTimeout(() => {
      holdComposerRef.current = false;
      holdComposerTimerRef.current = null;
    }, 800);
  };

  const closePrintPrompt = () => {
    holdComposer();
    setPrintPrompt(null);
    setComposerOpen(true);
  };

  const applyAdjustments = () => work.mutate(async () => {
    const nextApplied = !discountApplied;
    setDiscountApplied(nextApplied);
    if (!cart || offline || unsynced) {
      showLocalDraft(savedItems, nextApplied);
      return;
    }
    await callRestaurantRpc("restaurant_pos_cart_set_adjustments", {
      p_cart_id: cart.id,
      p_discount_applied: nextApplied,
      p_tax_percent: null,
      p_session_key: cart.sessionKey,
    });
    await reprice(cart);
  });

  useEffect(() => {
    const menuItems = menuQuery.data?.items ?? [];
    if (menuItems.length === 0) return;
    const remap = (rows: PosSavedCartItem[]) => remapPosSavedItems(rows, menuItems, menuRefs);
    setSavedItems((current) => {
      const next = remap(current);
      return next.every((row, index) => (
        row.productId === current[index]?.productId
        && row.variantId === current[index]?.variantId
        && row.modifierIds.join(",") === current[index]?.modifierIds.join(",")
      )) ? current : next;
    });
    setPendingItems((current) => {
      const next = current.map((row) => {
        const mapped = remap([{
          productId: row.productId,
          quantity: row.quantity,
          variantId: row.variantId,
          modifierIds: row.modifierIds,
        }])[0];
        return mapped ? { ...row, productId: mapped.productId, variantId: mapped.variantId, modifierIds: mapped.modifierIds } : row;
      });
      return next.every((row, index) => row.productId === current[index]?.productId && row.variantId === current[index]?.variantId)
        ? current
        : next;
    });
    for (const [draftId, snapshot] of Object.entries(snapshotsRef.current)) {
      snapshotsRef.current[draftId] = {
        ...snapshot,
        items: remap(snapshot.items ?? []),
        pendingItems: (snapshot.pendingItems ?? []).map((row) => {
          const mapped = remap([{
            productId: row.productId,
            quantity: row.quantity,
            variantId: row.variantId,
            modifierIds: row.modifierIds,
          }])[0];
          return mapped ? { ...row, productId: mapped.productId, variantId: mapped.variantId, modifierIds: mapped.modifierIds } : row;
        }),
      };
    }
  }, [menuQuery.data, menuRefs]);

  const gate = useRestaurantPageGate(access);
  if (gate) {
    return <RestaurantPageFrame>{gate}</RestaurantPageFrame>;
  }

  const tables = (tablesQuery.data ?? []).filter((table) => table.is_active && (table.occupancy === "vacant" || table.id === tableId));
  const categories = menuQuery.data?.categories ?? [];
  const items = (menuQuery.data?.items ?? []).map((item) => ({ ...item, currency: item.currency || fees?.currency || "" }));
  const searched = menuSearch.trim().toLowerCase();
  const visibleItems = items.filter((item) => {
    if (categoryId && item.categoryId !== categoryId) return false;
    if (!searched) return true;
    return item.name.toLowerCase().includes(searched);
  });
  const lines = (preview?.items ?? []) as PriceLine[];
  const needsDelivery = cart?.orderType === "delivery" && (!customerId || !deliveryApplied || Boolean(coverageMessage));
  const menuById = new Map(items.map((item) => [item.id, item]));
  const draftRows: PosBoardDraft[] = drafts.map((draft) => {
    const snapshot = draft.id === activeDraftId && !composerOpen
      ? {
          orderType,
          tableId,
          guestName,
          guestPhone,
          preview,
          items: savedItems,
          discountApplied,
        }
      : snapshotsRef.current[draft.id];
    const pricedPreview = snapshot?.preview ?? priceLocalPosCart(
      snapshot?.items ?? [],
      items,
      snapshot?.discountApplied === true,
      snapshot?.preview ?? null,
      snapshot?.orderType ?? "",
      fees,
    );
    const draftItems: PosBoardItem[] = (snapshot?.items ?? []).map((row, index) => {
      const display = posDraftItemDisplay(row, items, menuRefs);
      const pricedLine = pricedPreview?.items[index];
      return {
        name: display.name,
        quantity: row.quantity,
        size: display.size,
        extras: display.extras,
        imageUrl: display.imageUrl,
        lineSubtotal: pricedLine?.line_subtotal ?? null,
      };
    });
    const tableName = (tablesQuery.data ?? []).find((table) => table.id === snapshot?.tableId)?.name ?? "";
    return {
      id: draft.id,
      n: draft.n,
      orderType: snapshot?.orderType ?? "takeaway",
      guestName: snapshot?.guestName ?? "",
      guestPhone: snapshot?.guestPhone ?? "",
      tableName,
      currency: pricedPreview?.currency ?? items[0]?.currency ?? "",
      items: draftItems,
      money: {
        subtotal: pricedPreview?.subtotal ?? null,
        discountAmount: pricedPreview?.discount_amount ?? null,
        serviceAmount: pricedPreview?.service_amount ?? null,
        taxAmount: pricedPreview?.tax_amount ?? null,
        deliveryFee: pricedPreview?.delivery_fee ?? null,
        total: pricedPreview?.total ?? null,
      },
    };
  });
  const boardOrders: PosBoardOrder[] = (boardQuery.data ?? []).flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const order = row as {
      id?: string;
      order_number?: string;
      display_number?: number | null;
      display_date?: string | null;
      order_type?: string;
      status?: string;
      subtotal?: number | string;
      discount_amount?: number | string;
      service_amount?: number | string;
      delivery_fee?: number | string;
      tax_amount?: number | string;
      total?: number | string;
      currency?: string;
      created_at?: string;
      guest_name?: string;
      guest_phone?: string;
      table_name?: string;
      items?: Array<{
        name?: string;
        quantity?: number;
        line_subtotal?: number | string;
        size?: string;
        extras?: string[];
        image_url?: string | null;
        product_id?: string;
      }>;
    };
    if (!order.id) return [];
    const orderType = order.order_type === "dine_in" || order.order_type === "delivery" || order.order_type === "takeaway"
      ? order.order_type
      : "takeaway";
    return [{
      id: order.id,
      orderNumber: order.order_number ?? "",
      displayNumber: order.display_number ?? null,
      displayDate: order.display_date ?? null,
      orderType,
      status: order.status ?? "",
      currency: order.currency ?? "",
      createdAt: order.created_at ?? "",
      guestName: order.guest_name ?? "",
      guestPhone: order.guest_phone ?? "",
      tableName: order.table_name ?? "",
      money: {
        subtotal: order.subtotal ?? null,
        discountAmount: order.discount_amount ?? null,
        serviceAmount: order.service_amount ?? null,
        taxAmount: order.tax_amount ?? null,
        deliveryFee: order.delivery_fee ?? null,
        total: order.total ?? null,
      },
      items: (order.items ?? []).map((item) => ({
        productId: item.product_id ?? "",
        name: item.name ?? "",
        quantity: Number(item.quantity ?? 0),
        size: item.size ?? "",
        extras: Array.isArray(item.extras) ? item.extras.filter((extra) => typeof extra === "string" && extra.trim()) : [],
        imageUrl: items.find((menuItem) => item.product_id && menuItem.id === item.product_id)?.imageUrls[0]
          ?? item.image_url
          ?? null,
        lineSubtotal: item.line_subtotal ?? null,
      })),
    }];
  });
  const resumeDraft = (draftId: string) => {
    setActiveDraftId(draftId);
    restoreSnapshot(snapshotsRef.current[draftId] ?? emptySnapshot());
    setComposerOpen(true);
    const saved = companyId && branchId
      ? readPosDrafts(companyId, branchId).find((row) => row.id === draftId)
      : null;
    work.mutate(async () => {
      const snapshot = snapshotsRef.current[draftId] ?? (saved ? {
        ...emptySnapshot(),
        orderType: saved.orderType,
        tableId: saved.tableId,
        cart: saved.cart,
        items: saved.items,
        unsynced: Boolean(saved.unsynced),
        discountApplied: saved.discountApplied === true,
        taxPercent: saved.taxPercent,
      } : null);
      if (!snapshot) return;
      if (!snapshot.unsynced && snapshot.cart) {
        try {
          await reprice(snapshot.cart);
          return;
        } catch (error) {
          if (isRestaurantNetworkError(error)) {
            setOffline(true);
            return;
          }
        }
      }
      if (snapshot.items.length > 0 || snapshot.cart || snapshot.unsynced) {
        await syncLocalDraft(snapshot);
      }
    });
  };

  return (
    <RestaurantPageFrame>
      <RestaurantPageHeader
        title={t("restaurantPos.title")}
        subtitle={t("restaurantPos.subtitle")}
        actions={(
          <Button type="button" disabled={!branchId || composerOpen || work.isPending} onClick={() => openComposer()}>
            {t("restaurantPos.newOrder")}
          </Button>
        )}
      />

      <RestaurantSurface className="grid gap-5 p-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <RestaurantBranchSelect
            id="restaurant-pos-branch"
            state={{
              ...branchState,
              setBranchId: (nextBranchId: string) => {
                if (!nextBranchId || nextBranchId === branchId) return;
                saveActiveDraft();
                openingComposerRef.current = false;
                setComposerOpen(false);
                setTypeFilter("all");
                setStatusFilter("all");
                setBoardPage(1);
                branchState.setBranchId(nextBranchId);
              },
            }}
          />
        </div>
        <RestaurantQueryError error={boardQuery.error} />
        <RestaurantPosBoard
          companyId={companyId!}
          drafts={draftRows}
          orders={boardOrders}
          typeFilter={typeFilter}
          statusFilter={statusFilter}
          page={boardPage}
          loading={boardQuery.isPending}
          onTypeFilter={(value) => { setTypeFilter(value); setBoardPage(1); }}
          onStatusFilter={(value) => { setStatusFilter(value); setBoardPage(1); }}
          onPage={setBoardPage}
          discarding={work.isPending}
          onOpenDraft={resumeDraft}
          onDiscardDraft={discardDraft}
        />
        <RestaurantQueryError error={tablesQuery.error} />
      </RestaurantSurface>

      {confirmed ? (
        <ConfirmedOrder key={confirmed.id} companyId={companyId!} order={confirmed} onUpdate={setConfirmed} />
      ) : null}

      <Dialog open={Boolean(printPrompt)} onOpenChange={(open) => { if (!open) closePrintPrompt(); }}>
        <DialogContent
          onPointerDownOutside={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>{t("restaurantPos.printAsk")}</DialogTitle>
          </DialogHeader>
          <div className="flex flex-wrap gap-2">
            {printPrompt ? <RestaurantReceiptPrint orderId={printPrompt.id} onBeforePrint={holdComposer} /> : null}
            <Button type="button" variant="outline" onClick={closePrintPrompt}>
              {t("restaurantPos.skipPrint")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={composerOpen} onOpenChange={(open) => {
        if (open) {
          setComposerOpen(true);
          return;
        }
        if (printPrompt || holdComposerRef.current) {
          setComposerOpen(true);
          return;
        }
        openingComposerRef.current = false;
        saveActiveDraft();
        setComposerOpen(false);
      }}>
        <DialogContent
          className="flex h-[90vh] max-h-[90vh] w-[94vw] max-w-[1400px] flex-col gap-2 overflow-hidden p-3 sm:max-w-[1400px]"
          onPointerDownOutside={(event) => { if (printPrompt || holdComposerRef.current) event.preventDefault(); }}
          onInteractOutside={(event) => { if (printPrompt || holdComposerRef.current) event.preventDefault(); }}
          onFocusOutside={(event) => { if (printPrompt || holdComposerRef.current) event.preventDefault(); }}
          onEscapeKeyDown={(event) => { if (printPrompt || holdComposerRef.current) event.preventDefault(); }}
        >
          <DialogHeader className="space-y-0">
            <DialogTitle className="text-base">{t("restaurantPos.cart")}</DialogTitle>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pe-1">
          <RestaurantQueryError error={customerLookup.error} />
          <div className="flex flex-wrap items-start gap-2">
            <RestaurantPosCustomerPanel
              search={customerSearch}
              phoneRegion={phoneRegion}
              results={customerLookup.data ?? []}
              selected={selectedCustomer}
              addresses={customerAddresses}
              selectedAddressId={selectedAddressId}
              zones={deliveryZones}
              creating={customerCreating}
              editing={customerEditing}
              addingAddress={addingAddress}
              draft={customerDraft}
              saving={work.isPending}
              coverageMessage={orderType === "delivery" ? coverageMessage : null}
              onSearch={(value) => {
                setCustomerSearch(value);
                if (customerId) return;
                const typed = value.trim();
                const phoneLike = /^\+?\d[\d\s-]{1,}$/.test(typed);
                if (phoneLike) {
                  setGuestPhone(typed);
                  setCustomerDraft((current) => (
                    !current.phone || typed.startsWith(current.phone) || current.phone.startsWith(typed)
                      ? { ...current, phone: typed }
                      : current
                  ));
                } else {
                  setGuestName(typed);
                }
              }}
              onPhoneRegionChange={setPhoneRegion}
              onSelect={(customer) => work.mutate(async () => { await attachCustomer(customer); })}
              onClear={() => {
                setCustomerId("");
                setGuestName("");
                setGuestPhone("");
                setCustomerSearch("");
                setCustomerAddresses([]);
                setSelectedAddressId("");
                setAddingAddress(false);
                setSelectedSecondaryPhone("");
                setCustomerEditing(false);
              }}
              onSelectAddress={(address) => {
                setAddingAddress(false);
                setSelectedAddressId(address.id);
                setAddressGovernorate(address.governorate);
                setAddressArea(address.district || address.city);
                setAddress([address.street, address.buildingNumber, address.floor, address.apartment, address.landmark, address.addressLine].filter(Boolean).join("، "));
                setAddressNotes(address.notes);
                setAddressLatitude(address.latitude);
                setAddressLongitude(address.longitude);
                setCustomerDraft((current) => ({
                  ...current,
                  governorate: address.governorate,
                  cityArea: address.district || address.city,
                  address: address.addressLine || address.street,
                  street: address.street,
                  buildingNumber: address.buildingNumber,
                  floor: address.floor,
                  apartment: address.apartment,
                  landmark: address.landmark,
                  notes: address.notes,
                }));
                setDeliveryApplied(false);
                if (orderType === "delivery") {
                  work.mutate(async () => {
                    await resolveDeliveryCoverage({
                      governorate: address.governorate,
                      cityArea: address.district || address.city,
                      address: address.addressLine || address.street,
                      notes: address.notes,
                      latitude: address.latitude,
                      longitude: address.longitude,
                    }, cart);
                  });
                }
              }}
              onStartCreate={() => {
                setCustomerCreating(true);
                setCustomerEditing(false);
                setCustomerDraft((current) => ({
                  ...current,
                  name: current.name || (/^\+?\d[\d\s-]{1,}$/.test(customerSearch.trim()) ? "" : customerSearch.trim()),
                  phone: /^\+?\d[\d\s-]{1,}$/.test(customerSearch.trim()) ? customerSearch.trim() : current.phone,
                }));
              }}
              onCancelCreate={() => setCustomerCreating(false)}
              onStartEdit={() => {
                const current = customerAddresses.find((item) => item.id === selectedAddressId);
                setAddingAddress(false);
                setCustomerCreating(false);
                setCustomerDraft({
                  name: guestName,
                  phone: guestPhone,
                  secondaryPhone: selectedSecondaryPhone,
                  governorate: current?.governorate || addressGovernorate,
                  cityArea: current?.district || current?.city || addressArea,
                  address: current?.addressLine || address,
                  notes: current?.notes || addressNotes,
                  street: current?.street || "",
                  buildingNumber: current?.buildingNumber || "",
                  floor: current?.floor || "",
                  apartment: current?.apartment || "",
                  landmark: current?.landmark || "",
                });
                setCustomerEditing(true);
              }}
              onCancelEdit={() => {
                setCustomerEditing(false);
                setAddingAddress(false);
              }}
              onDraftChange={(patch) => setCustomerDraft((current) => ({ ...current, ...patch }))}
              onSave={saveNewCustomer}
              onSaveEdit={saveCustomerEdit}
              onAddAddress={() => {
                if (!customerId) return;
                setCustomerEditing(true);
                setAddingAddress(true);
                setSelectedAddressId("");
                setAddressLatitude(null);
                setAddressLongitude(null);
                setCustomerDraft((current) => ({
                  ...current,
                  street: "",
                  buildingNumber: "",
                  floor: "",
                  apartment: "",
                  landmark: "",
                  cityArea: "",
                  address: "",
                  notes: "",
                }));
              }}
            />
            <select
              id="restaurant-pos-order-type"
              className="h-9 w-auto min-w-[7.5rem] rounded-md border border-input bg-background px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              value={orderType}
              disabled={work.isPending}
              aria-label={t("restaurantOps.orderType")}
              onChange={(event) => chooseOrderType(event.target.value as RestaurantOrderType)}
            >
              {RESTAURANT_ORDER_TYPES.map((type) => (
                <option key={type} value={type}>
                  {t(`restaurantPos.orderTypes.${type}`)}
                </option>
              ))}
            </select>
            {orderType === "dine_in" ? (
              <select
                id="restaurant-pos-table"
                className="h-9 w-auto min-w-[9rem] rounded-md border border-input bg-background px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                value={tableId}
                disabled={work.isPending}
                aria-label={t("restaurantPos.table")}
                onChange={(event) => {
                  const next = event.target.value;
                  setTableId(next);
                  if (!next || !branchId) return;
                  work.mutate(async () => {
                    if (!cart) {
                      await createCart("dine_in", next);
                      return;
                    }
                    await callRestaurantRpc("restaurant_pos_cart_set_order_type", {
                      p_cart_id: cart.id,
                      p_order_type: "dine_in",
                      p_table_id: next,
                      p_session_key: cart.sessionKey,
                    });
                    setCart({ ...cart, orderType: "dine_in" });
                    if (savedItems.length > 0) await reprice({ ...cart, orderType: "dine_in" });
                  });
                }}
              >
                <option value="">{t("restaurantPos.chooseTable")}</option>
                {tables.map((table) => (
                  <option key={table.id} value={table.id}>
                    {table.name}
                  </option>
                ))}
              </select>
            ) : null}
            {drafts.map((draft) => (
              <div
                key={draft.id}
                className={`inline-flex h-9 items-center rounded-md ${draft.id === activeDraftId ? "bg-primary text-primary-foreground" : "border border-input bg-background"}`}
              >
                <button
                  type="button"
                  className="h-9 px-3 text-sm"
                  onClick={() => switchDraft(draft.id)}
                >
                  {t("restaurantPos.draftTab", { n: draft.n })}
                </button>
                <button
                  type="button"
                  className="me-1 inline-flex h-5 w-5 items-center justify-center rounded-sm opacity-80 hover:opacity-100"
                  aria-label={t("restaurantPos.closeDraft", { n: draft.n })}
                  disabled={work.isPending}
                  onClick={() => discardDraft(draft.id)}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            ))}
            <Button type="button" size="sm" className="h-9" variant="outline" onClick={addDraft}>
              {t("restaurantPos.addDraft")}
            </Button>
            {activeDraftId ? (
              <Button type="button" size="sm" className="h-9" variant="outline" disabled={work.isPending} onClick={() => discardDraft(activeDraftId)}>
                {t("restaurantPos.discard")}
              </Button>
            ) : null}
          </div>

          <div className="mt-2 grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_24rem]">
            <RestaurantSurface className="grid gap-2 p-3">
              <h2 className="text-base font-semibold">{t("restaurantPos.menu")}</h2>
              <RestaurantQueryError error={menuQuery.error} />
              {menuQuery.error ? (
                <Button type="button" variant="outline" onClick={() => void menuQuery.refetch()}>
                  {t("restaurantPos.retryMenu")}
                </Button>
              ) : null}
              {menuQuery.isPending ? (
                <p className="text-sm text-muted-foreground">{t("restaurantPos.menuLoading")}</p>
              ) : null}
              {menuQuery.isSuccess && items.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("restaurantPos.menuEmpty")}</p>
              ) : null}
              <Input
                value={menuSearch}
                onChange={(event) => setMenuSearch(event.target.value)}
                placeholder={t("restaurantPos.search")}
                aria-label={t("restaurantPos.search")}
              />
              {categories.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  <Button type="button" variant={categoryId ? "outline" : "default"} onClick={() => setCategoryId("")}>
                    {t("restaurantPos.allCategories")}
                  </Button>
                  {categories.map((category) => (
                    <Button
                      key={category.id}
                      type="button"
                      variant={categoryId === category.id ? "default" : "outline"}
                      onClick={() => setCategoryId(category.id)}
                    >
                      {category.name}
                    </Button>
                  ))}
                </div>
              ) : null}
              <div className={POS_ITEM_GRID_CLASS}>
                {visibleItems.map((item) => {
                  const quantity = lines
                    .filter((line) => line.product_id === item.id)
                    .reduce((sum, line) => sum + Number(line.quantity ?? 0), 0);
                  return (
                    <RestaurantPosItemCard
                      key={item.id}
                      companyId={companyId!}
                      category={categories.find((category) => category.id === item.categoryId)?.name ?? ""}
                      item={item}
                      variantId={selectedVariants[item.id] ?? ""}
                      modifierQty={selectedModifiers[item.id] ?? {}}
                      quantity={quantity}
                      disabled={work.isPending || !branchId}
                      onVariant={(variantId) => setSelectedVariants((current) => ({ ...current, [item.id]: variantId }))}
                      onExtraQuantity={(modifierId, extraQuantity) => changeExtraQuantity(item, modifierId, extraQuantity)}
                      onIncrease={() => bumpItem(item, 1)}
                      onDecrease={() => bumpItem(item, -1)}
                    />
                  );
                })}
              </div>
            </RestaurantSurface>

            <RestaurantSurface className="grid content-start gap-3 p-4">
              <h2 className="text-lg font-semibold">{t("restaurantPos.cart")}</h2>
              {offline ? <p className="text-sm text-amber-700">{t("restaurantPos.offline")}</p> : null}
              {!cart && !appendOrder && savedItems.length === 0 ? <p className="text-sm text-muted-foreground">{t("restaurantPos.startHint")}</p> : null}
              {appendOrder ? (
                <div className="grid gap-2">
                  <p className="text-sm">{t("restaurantPos.appendHint", { number: restaurantDisplayNumber(appendOrder.display_number, appendOrder.order_number, appendOrder.display_date) })}</p>
                  {pendingItems.map((item, index) => (
                    <p key={`${item.productId}-${index}`} className="text-sm">
                      {item.quantity} × {posDraftItemDisplay(item, items, menuRefs).name}
                    </p>
                  ))}
                  <Button
                    type="button"
                    disabled={work.isPending || pendingItems.length === 0}
                    onClick={() => work.mutate(async () => {
                      await callRestaurantRpc("restaurant_pos_add_items_to_open_order", {
                        p_order_id: appendOrder.id,
                        p_idempotency_key: appendKeyRef.current,
                        p_items: pendingItems.map((item) => ({
                          product_id: item.productId,
                          quantity: item.quantity,
                          variant_id: item.variantId,
                          modifier_ids: item.modifierIds,
                          special_instructions: item.instructions.trim() || null,
                        })),
                      });
                      resetOrder();
                      toast({ title: t("restaurantPos.appended") });
                    })}
                  >
                    {t("restaurantPos.sendToKitchen")}
                  </Button>
                </div>
              ) : null}
              {cart && lines.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("restaurantPos.cartEmpty")}</p>
              ) : null}
              {cart || lines.length > 0 ? (
                <>
                  {lines.map((line) => (
                    <div key={line.cart_item_id} className="grid gap-1 rounded-md border px-3 py-2 text-sm">
                      <p className="font-medium">{line.product_name}</p>
                      {line.variant_snapshot?.name ? <p>{line.variant_snapshot.name}</p> : null}
                      {line.modifiers_snapshot?.length ? (
                        <p>{line.modifiers_snapshot.map((modifier) => modifier.name).join(", ")}</p>
                      ) : null}
                      {line.special_instructions ? <p>{line.special_instructions}</p> : null}
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Button
                            type="button"
                            variant="outline"
                            disabled={work.isPending}
                            aria-label={t("restaurantPos.decrease")}
                            onClick={() => changeQuantity(line, (line.quantity ?? 1) - 1)}
                          >
                            −
                          </Button>
                          <span>{line.quantity}</span>
                          <Button
                            type="button"
                            variant="outline"
                            disabled={work.isPending || (line.quantity ?? 0) >= 99}
                            aria-label={t("restaurantPos.increase")}
                            onClick={() => changeQuantity(line, (line.quantity ?? 0) + 1)}
                          >
                            +
                          </Button>
                        </div>
                        {(() => {
                          const menuItem = items.find((item) => item.id === line.product_id);
                          const charged = Number(line.line_subtotal ?? 0);
                          const quantity = Number(line.quantity ?? 1);
                          const discount = menuItem?.offerEnabled && menuItem.offerOriginalPrice != null
                            ? Math.max(0, menuItem.offerOriginalPrice - menuItem.basePrice) * quantity
                            : 0;
                          return (
                            <OfferPriceText
                              price={charged}
                              originalPrice={discount > 0 ? charged + discount : null}
                              offerEnabled={discount > 0}
                              format={(amount) => formatRestaurantAmount(amount, preview?.currency)}
                            />
                          );
                        })()}
                      </div>
                    </div>
                  ))}

                  {orderType === "delivery" ? (
                    <div className="grid gap-1">
                      {coverageFee && !coverageMessage ? <p className="text-sm">{t("restaurantPos.coveredFee", { fee: formatRestaurantAmount(Number(coverageFee), fees?.currency || "") })}</p> : null}
                      {coverageMessage ? <p className="text-sm text-destructive">{coverageMessage}</p> : null}
                    </div>
                  ) : null}

                  <div className="grid gap-1 rounded-xl bg-primary/10 p-3 text-sm">
                    <p>{t("restaurantOrders.subtotal")}: {preview ? formatRestaurantAmount(preview.subtotal, preview.currency) : "—"}</p>
                    {preview && Number(preview.discount_amount ?? 0) > 0 ? (
                      <p>{t("restaurantPos.discount")}: {formatRestaurantAmount(preview.discount_amount, preview.currency)}</p>
                    ) : null}
                    {preview && Number(preview.service_amount ?? 0) > 0 ? (
                      <p>{t("restaurantPos.service")}: {formatRestaurantAmount(preview.service_amount, preview.currency)}</p>
                    ) : null}
                    {preview && Number(preview.tax_amount ?? 0) > 0 ? (
                      <p>{t("restaurantOrders.tax")}: {formatRestaurantAmount(preview.tax_amount, preview.currency)}</p>
                    ) : null}
                    {orderType === "delivery" && preview ? (
                      <p>{t("restaurantPos.deliveryFee")}: {coverageMessage ? "—" : formatRestaurantAmount(preview.delivery_fee ?? 0, preview.currency)}</p>
                    ) : null}
                    <p className="text-xl font-semibold text-primary">
                      {t("restaurantOrders.total")}: {preview && !coverageMessage ? formatRestaurantAmount(preview.total, preview.currency) : "—"}
                    </p>
                    <p className="text-xs text-muted-foreground">{t("restaurantPos.serverTotal")}</p>
                  </div>
                  {orderType === "dine_in" ? (
                    <p className="text-xs text-muted-foreground">{t("restaurantPos.payOnClose")}</p>
                  ) : null}
                  {access.can(RESTAURANT_POS_ADJUST) && fees?.discountPosEnabled ? (
                    <div className="grid gap-2">
                      <p className="text-xs text-muted-foreground">
                        {t("restaurantPos.configuredDiscount")}: {fees.discountType === "amount"
                          ? formatRestaurantAmount(fees.discountValue, fees.currency || preview?.currency || "")
                          : `${fees.discountValue}%`}
                      </p>
                      <Button type="button" variant="outline" disabled={work.isPending || (!cart && savedItems.length === 0)} onClick={applyAdjustments}>
                        {discountApplied ? t("restaurantPos.removeDiscount") : t("restaurantPos.applyDiscount")}
                      </Button>
                    </div>
                  ) : null}
                  {priceChanged ? (
                    <Alert><AlertDescription>{t("restaurantPos.priceChanged")}</AlertDescription></Alert>
                  ) : null}

                  {orderType === "dine_in" ? null : (
                  <div className="grid gap-2">
                    <Label htmlFor="restaurant-pos-payment">{t("restaurantPos.paymentMethod")}</Label>
                    <select
                      id="restaurant-pos-payment"
                      className={RESTAURANT_SELECT_CLASS}
                      value={paymentMethod}
                      onChange={(event) => setPaymentMethod(event.target.value as RestaurantPaymentMethod)}
                    >
                      {RESTAURANT_PAYMENT_METHODS.map((method) => (
                        <option key={method} value={method}>{t(`restaurantOps.paymentMethods.${method}`)}</option>
                      ))}
                    </select>
                  </div>
                  )}
                  {needsDelivery ? (
                    <p className="text-xs text-muted-foreground">{t("restaurantPos.deliveryNeeded")}</p>
                  ) : null}
                  <Button type="button" disabled={work.isPending || !preview || needsDelivery || Boolean(coverageMessage) || offline || unsynced || (orderType === "dine_in" && cart?.orderType !== "dine_in")} onClick={confirm}>
                    {t("restaurantPos.confirm")}
                  </Button>
                </>
              ) : null}
            </RestaurantSurface>
          </div>
          </div>
        </DialogContent>
      </Dialog>
    </RestaurantPageFrame>
  );
}

function ConfirmedOrder({
  companyId,
  order,
  onUpdate,
}: {
  companyId: string;
  order: RestaurantOrderRow;
  onUpdate: (order: RestaurantOrderRow) => void;
}) {
  const { t } = useTranslation("common");
  const { showError } = useRestaurantOpsErrors();
  const access = useRestaurantPageAccess([RESTAURANT_POS_MANAGE]);
  const [reference, setReference] = useState("");
  const [link, setLink] = useState("");

  const createLink = useMutation({
    mutationFn: () => createRestaurantPaymentLink(companyId, order.id),
    onSuccess: (result) => setLink(result.checkoutUrl),
    onError: (error: Error) => showError(t("restaurantPos.linkFailed"), error),
  });

  const recordTerminal = useMutation({
    mutationFn: async () =>
      restaurantRpcRows<RestaurantOrderRow>(await callRestaurantRpc("restaurant_order_record_terminal_payment", {
        p_order_id: order.id,
        p_reference: reference.trim(),
      }))[0],
    onSuccess: (updated) => {
      if (updated?.id) onUpdate(updated);
    },
    onError: (error: Error) => showError(t("restaurantPos.terminalFailed"), error),
  });

  const paymentKey = restaurantPaymentDisplayKey(order);
  return (
    <section className="grid gap-3 rounded-lg border border-primary p-4">
      <h2 className="text-lg font-semibold">
        {t("restaurantPos.confirmedOrder", { number: restaurantDisplayNumber(order.display_number, order.order_number, order.display_date) })}
      </h2>
      <p className="text-sm text-muted-foreground">
        {order.order_number} · {formatRestaurantAmount(order.total, order.currency)}
        {" · "}
        {order.payment_method ? `${t(`restaurantOps.paymentMethods.${order.payment_method}`)} · ` : null}
        {paymentKey ? t(paymentKey) : order.payment_status}
      </p>

      {order.payment_method === "online" && order.payment_status !== "paid" ? (
        <div className="grid gap-2">
          <Button type="button" variant="outline" disabled={createLink.isPending} onClick={() => createLink.mutate()}>
            {t("restaurantPos.createLink")}
          </Button>
          {link ? (
            <a className="break-all text-sm underline" href={link} target="_blank" rel="noreferrer" dir="ltr">{link}</a>
          ) : null}
          <p className="text-xs text-muted-foreground">{t("restaurantPos.linkHint")}</p>
        </div>
      ) : null}

      {order.payment_method === "terminal" && order.payment_status !== "paid" ? (
        access.can(RESTAURANT_PAYMENTS_MANAGE) || access.can(RESTAURANT_POS_MANAGE) ? (
          <div className="grid gap-2">
            <Label htmlFor="restaurant-pos-reference">{t("restaurantPos.terminalReference")}</Label>
            <Input id="restaurant-pos-reference" value={reference} onChange={(event) => setReference(event.target.value)} />
            <Button type="button" disabled={recordTerminal.isPending || !reference.trim()} onClick={() => recordTerminal.mutate()}>
              {t("restaurantPos.recordTerminal")}
            </Button>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t("restaurantPos.terminalNeedsPermission")}</p>
        )
      ) : null}

      {order.order_type === "dine_in" && order.payment_status !== "paid" ? (
        <p className="text-sm text-muted-foreground">{t("restaurantPos.payOnClose")}</p>
      ) : null}
      <RestaurantReceiptPrint orderId={order.id} />
    </section>
  );
}

export default RestaurantPosPage;
