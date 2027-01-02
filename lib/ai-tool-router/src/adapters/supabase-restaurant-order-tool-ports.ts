/**
 * Supabase ports for conversational restaurant ordering. Requires the service role client.
 * Writes go through the restaurant RPCs; nothing here prices or inserts orders itself.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  RESTAURANT_ORDER_ERROR_REASONS,
  RestaurantOrderError,
  type RestaurantBranch,
  type RestaurantCart,
  type RestaurantContentLanguage,
  type RestaurantFulfillmentMethod,
  type RestaurantMenu,
  type RestaurantOrderContext,
  type RestaurantOrderSnapshot,
  type RestaurantOrderToolPorts,
  type RestaurantPricedLine,
  type RestaurantPublishedMenuImage,
  type RestaurantSourceChannel,
} from "../tools/restaurant-order-ports.js";
import { readTrustedCustomerIdFromConversation } from "../utils/resolve-trusted-channel-customer.js";
import { selectPublishedMenuImageFiles } from "../tools/restaurant-published-menu-images.js";
import { geocodeRestaurantDeliveryAddress } from "../tools/restaurant-address-geocode.js";

export type CreateSupabaseRestaurantOrderToolPortsOptions = {
  trySendWhatsAppOrderTemplate?: RestaurantOrderToolPorts["trySendWhatsAppOrderTemplate"];
  createOnlinePaymentLink?: RestaurantOrderToolPorts["createOnlinePaymentLink"];
  sendOnlinePaymentLink?: RestaurantOrderToolPorts["sendOnlinePaymentLink"];
};

type Row = Record<string, unknown>;

function asRow(value: unknown): Row | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : null;
}

function asRows(value: unknown): Row[] {
  return Array.isArray(value) ? value.map(asRow).filter((row): row is Row => row !== null) : [];
}

function str(value: unknown): string {
  return value == null ? "" : String(value);
}

function sameVerifiedPhone(left: string, right: string): boolean {
  const a = left.replace(/\D/g, "");
  const b = right.replace(/\D/g, "");
  if (a.length < 10 || b.length < 10) return false;
  return a === b || a.endsWith(b) || b.endsWith(a);
}

function nullableStr(value: unknown): string | null {
  return str(value).trim() || null;
}

function num(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function sourceChannel(value: unknown): RestaurantSourceChannel | null {
  return value === "whatsapp" || value === "messenger" || value === "instagram" ? value : null;
}

function contentLanguage(value: unknown): RestaurantContentLanguage | null {
  return value === "ar" || value === "en" || value === "de" ? value : null;
}

function fulfillmentMethod(value: unknown): RestaurantFulfillmentMethod | null {
  return value === "pickup" || value === "delivery" ? value : null;
}

type PostgrestError = { message: string; code?: string };

function throwDbError(error: PostgrestError): never {
  const message = error.message.trim();
  if (Object.prototype.hasOwnProperty.call(RESTAURANT_ORDER_ERROR_REASONS, message)) {
    throw new RestaurantOrderError(message);
  }
  const wrapped = Object.keys(RESTAURANT_ORDER_ERROR_REASONS).find((code) =>
    new RegExp(`(?:^|[^a-z0-9_])${code}(?:[^a-z0-9_]|$)`).test(message),
  );
  if (wrapped) throw new RestaurantOrderError(wrapped);
  // 22P02: the model passed something that is not a UUID.
  if (error.code === "22P02") throw new RestaurantOrderError("invalid_id");
  throw new Error(error.message);
}

function toContext(value: unknown): RestaurantOrderContext | null {
  const row = asRow(value);
  const channel = sourceChannel(row?.source_channel);
  // A composite-returning RPC can answer with an all-null row.
  if (!row || !row.conversation_id || !channel) return null;
  return {
    conversationId: str(row.conversation_id),
    companyId: str(row.company_id),
    companyChannelId: str(row.company_channel_id),
    sourceChannel: channel,
    sessionKey: str(row.session_key),
    branchId: nullableStr(row.branch_id),
    cartId: nullableStr(row.cart_id),
    contentLanguage: contentLanguage(row.content_language),
    lastOrderId: nullableStr(row.last_order_id),
    branchResolved: row.branch_resolved === true,
    fulfillmentZoneId: nullableStr(row.fulfillment_zone_id),
    summaryFingerprint: nullableStr(row.summary_fingerprint),
    summaryPaymentMethod:
      row.summary_payment_method === "online" || row.summary_payment_method === "cash"
        ? row.summary_payment_method
        : null,
    lastLatitude: row.last_latitude == null ? null : num(row.last_latitude),
    lastLongitude: row.last_longitude == null ? null : num(row.last_longitude),
  };
}

function toBranch(row: Row): RestaurantBranch {
  const hours = asRow(row.hours);
  return {
    id: str(row.id),
    name: str(row.name),
    pickupEnabled: row.pickupEnabled === true,
    deliveryEnabled: row.deliveryEnabled === true,
    acceptingOrders: row.acceptingOrders === true,
    address: nullableStr(row.address),
    timezone: nullableStr(row.timezone),
    hours: hours
      ? Object.fromEntries(
          Object.entries(hours).flatMap(([day, value]) => {
            const item = asRow(value);
            if (!item) return [];
            const periods = Array.isArray(item.periods)
              ? item.periods.flatMap((period) => {
                  const rowPeriod = asRow(period);
                  if (!rowPeriod) return [];
                  return [{
                    open: typeof rowPeriod.open === "string" ? rowPeriod.open : undefined,
                    close: typeof rowPeriod.close === "string" ? rowPeriod.close : undefined,
                  }];
                })
              : [];
            return [[day, {
              open: typeof item.open === "string" ? item.open : undefined,
              close: typeof item.close === "string" ? item.close : undefined,
              closed: item.closed === true,
              ...(periods.length > 0 ? { periods } : {}),
            }]];
          }),
        )
      : null,
    deliveryZones: asRows(row.deliveryZones).map((zone) => ({
      id: str(zone.id),
      name: str(zone.name),
      fee: num(zone.fee),
      coverageKind: nullableStr(zone.coverageKind ?? zone.coverage_kind),
    })),
  };
}

function toMenu(value: unknown): RestaurantMenu | null {
  const menu = asRow(value);
  if (!menu) return null;
  return {
    companyName: nullableStr(menu.companyName),
    defaultLanguage: contentLanguage(menu.defaultLanguage),
    currency: str(menu.currency),
    branches: asRows(menu.branches).map(toBranch),
    categories: asRows(menu.categories).map((category) => ({
      id: str(category.id),
      name: str(category.name),
    })),
    items: asRows(menu.items).map((item) => ({
      id: str(item.id),
      categoryId: nullableStr(item.categoryId),
      name: str(item.name),
      description: nullableStr(item.description),
      price: num(item.price),
      originalPrice: item.originalPrice == null ? null : num(item.originalPrice),
      offerEnabled: item.offerEnabled === true,
      currency: str(item.currency) || str(menu.currency),
      imageUrls: Array.isArray(item.imageUrls) ? item.imageUrls.map(str).filter(Boolean) : [],
      available: item.availableAtBranch !== false,
      sku: nullableStr(item.sku),
      variants: asRows(item.variants).map((group) => ({
        id: str(group.id),
        name: str(group.name),
        required: group.required === true,
        minSelect: num(group.minSelect),
        maxSelect: num(group.maxSelect),
        options: asRows(group.options).map((option) => ({
          id: str(option.id),
          name: str(option.name),
          priceDelta: num(option.priceDelta),
        })),
      })),
      modifiers: asRows(item.modifiers).map((group) => ({
        id: str(group.id),
        name: str(group.name),
        minSelect: num(group.minSelect),
        maxSelect: num(group.maxSelect),
        options: asRows(group.options).map((option) => ({
          id: str(option.id),
          name: str(option.name),
          price: num(option.price),
        })),
      })),
    })),
  };
}

function toCart(value: unknown): RestaurantCart | null {
  const payload = asRow(value);
  const cart = asRow(payload?.cart);
  if (!payload || !cart) return null;
  const guest = asRow(cart.guest_contact);
  const status = str(cart.status);
  return {
    id: str(cart.id),
    companyId: str(cart.company_id),
    branchId: str(cart.branch_id),
    status:
      status === "open" || status === "confirmed" || status === "abandoned" ? status : "expired",
    expiresAt: str(cart.expires_at),
    fulfillmentMethod: fulfillmentMethod(cart.fulfillment_method),
    deliveryZoneId: nullableStr(cart.delivery_zone_id),
    deliveryAddress: asRow(cart.delivery_address),
    guestContact: guest
      ? {
          name: nullableStr(guest.name),
          phone: nullableStr(guest.phone),
          email: nullableStr(guest.email),
        }
      : null,
    items: asRows(payload.items).map((item) => ({
      id: str(item.id),
      productId: str(item.product_id),
      quantity: num(item.quantity),
      variantId: nullableStr(item.variant_id),
      modifierIds: Array.isArray(item.modifier_ids) ? item.modifier_ids.map(str) : [],
      specialInstructions: nullableStr(item.special_instructions),
      itemNotes: nullableStr(item.item_notes),
    })),
  };
}

/** Accepts both a price breakdown line and a restaurant_order_items row. */
function toLine(row: Row): RestaurantPricedLine {
  return {
    cartItemId: nullableStr(row.cart_item_id),
    productId: nullableStr(row.product_id),
    productName: str(row.product_name),
    quantity: num(row.quantity),
    unitPrice: num(row.unit_price),
    lineSubtotal: num(row.line_subtotal),
    variantName: nullableStr(asRow(row.variant_snapshot)?.name),
    modifierNames: asRows(row.modifiers_snapshot).map((modifier) => str(modifier.name)),
    modifierPrices: asRows(row.modifiers_snapshot).map((modifier) => num(modifier.price)),
    variantId: nullableStr(asRow(row.variant_snapshot)?.id),
    modifierIds: asRows(row.modifiers_snapshot).map((modifier) => str(modifier.id)).filter(Boolean),
  };
}

function toOrder(order: Row, items: Row[]): RestaurantOrderSnapshot {
  return {
    id: str(order.id),
    orderNumber: str(order.order_number),
    cartId: str(order.cart_id),
    branchId: str(order.branch_id),
    status: str(order.status),
    paymentStatus: str(order.payment_status),
    fulfillmentStatus: str(order.fulfillment_status),
    fulfillmentMethod:
      order.fulfillment_method === "dine_in"
        ? "dine_in"
        : (fulfillmentMethod(order.fulfillment_method) ?? "pickup"),
    paymentMethod: nullableStr(order.payment_method),
    kitchenStatus: nullableStr(order.kitchen_status),
    currency: str(order.currency).trim(),
    subtotal: num(order.subtotal),
    deliveryFee: num(order.delivery_fee),
    taxAmount: num(order.tax_amount),
    total: num(order.total),
    items: items.map(toLine),
  };
}

export function createSupabaseRestaurantOrderToolPorts(
  client: SupabaseClient,
  options: CreateSupabaseRestaurantOrderToolPortsOptions = {},
): RestaurantOrderToolPorts {
  async function rpc(name: string, args: Row): Promise<unknown> {
    const { data, error } = await client.rpc(name, args);
    if (error) throwDbError(error);
    return data;
  }

  async function attachBranchPayment(companyId: string, menu: RestaurantMenu): Promise<RestaurantMenu> {
    const [settings, accounts, modules] = await Promise.all([
      client
        .from("restaurant_branch_settings")
        .select("branch_id, cod_enabled, online_payment_enabled")
        .eq("company_id", companyId),
      client
        .from("company_payment_accounts")
        .select("id")
        .eq("company_id", companyId)
        .eq("connection_status", "verified")
        .limit(1),
      client
        .from("company_payment_modules")
        .select("restaurant_online_enabled")
        .eq("company_id", companyId)
        .maybeSingle(),
    ]);
    if (settings.error || accounts.error || modules.error || !settings.data) return menu;
    const onlineReady =
      (accounts.data?.length ?? 0) > 0 && modules.data?.restaurant_online_enabled === true;
    const byBranch = new Map(
      settings.data.map((row) => [
        String(row.branch_id),
        {
          cashEnabled: row.cod_enabled === true,
          onlinePaymentEnabled: row.online_payment_enabled === true && onlineReady,
        },
      ]),
    );
    return {
      ...menu,
      branches: menu.branches.map((branch) => {
        const payment = byBranch.get(branch.id);
        return payment ? { ...branch, ...payment } : branch;
      }),
    };
  }

  async function fetchMenu(
    companyId: string,
    branchId: string | null,
    language: RestaurantContentLanguage | null,
  ): Promise<RestaurantMenu | null> {
    const menu = toMenu(
      await rpc("restaurant_social_menu", {
        p_company_id: companyId,
        p_branch_id: branchId,
        p_language: language,
      }),
    );
    if (!menu) return null;
    const paid = await attachBranchPayment(companyId, menu);
    const { data, error } = await client
      .from("branches")
      .select("id, timezone")
      .eq("company_id", companyId)
      .is("deleted_at", null);
    if (error || !data) return attachItemSkus(companyId, paid);
    const zones = new Map(data.map((row) => [String(row.id), nullableStr(row.timezone)]));
    const { data: zoneRows } = await client
      .from("restaurant_delivery_zones")
      .select("id, coverage_kind")
      .eq("company_id", companyId)
      .eq("is_active", true);
    const coverage = new Map((zoneRows ?? []).map((row) => [String(row.id), nullableStr(row.coverage_kind)]));
    const withTimezone = {
      ...paid,
      branches: paid.branches.map((branch) => ({
        ...branch,
        timezone: zones.get(branch.id) ?? null,
        deliveryZones: branch.deliveryZones.map((zone) => ({
          ...zone,
          coverageKind: coverage.has(zone.id) ? coverage.get(zone.id) ?? null : zone.coverageKind ?? null,
        })),
      })),
    };
    return attachItemSkus(companyId, withTimezone);
  }

  async function attachItemSkus(companyId: string, menu: RestaurantMenu): Promise<RestaurantMenu> {
    const ids = menu.items.map((item) => item.id).filter(Boolean);
    if (ids.length === 0) return menu;
    const { data, error } = await client
      .from("catalog_products")
      .select("id, sku")
      .eq("company_id", companyId)
      .in("id", ids);
    if (error || !data) return menu;
    const skus = new Map(data.map((row) => [String(row.id), nullableStr(row.sku)]));
    return {
      ...menu,
      items: menu.items.map((item) => ({ ...item, sku: skus.get(item.id) ?? item.sku ?? null })),
    };
  }

  async function publishedMenuVersionIds(companyId: string, publishedId: string): Promise<string[]> {
    const ids = new Set<string>([publishedId]);
    let frontier = [publishedId];
    for (let depth = 0; depth < 24 && frontier.length > 0; depth += 1) {
      const { data: profiles, error } = await client
        .from("restaurant_item_profiles")
        .select("product_id")
        .eq("company_id", companyId)
        .in("menu_version_id", frontier);
      if (error || !profiles?.length) break;
      const productIds = profiles.map((row) => String(row.product_id));
      const { data: products, error: productError } = await client
        .from("catalog_products")
        .select("id, metadata")
        .eq("company_id", companyId)
        .in("id", productIds);
      if (productError || !products?.length) break;
      const sourceIds = products
        .map((row) => {
          const metadata = row.metadata && typeof row.metadata === "object" ? row.metadata as Record<string, unknown> : null;
          const cloned = metadata?.restaurant_menu_cloned_from;
          return typeof cloned === "string" ? cloned : "";
        })
        .filter(Boolean);
      if (sourceIds.length === 0) break;
      const { data: sourceProfiles, error: sourceError } = await client
        .from("restaurant_item_profiles")
        .select("menu_version_id")
        .eq("company_id", companyId)
        .in("product_id", sourceIds);
      if (sourceError || !sourceProfiles?.length) break;
      frontier = [];
      for (const row of sourceProfiles) {
        const versionId = String(row.menu_version_id ?? "");
        if (versionId && !ids.has(versionId)) {
          ids.add(versionId);
          frontier.push(versionId);
        }
      }
    }
    return [...ids];
  }

  async function listPublishedMenuImages(companyId: string): Promise<RestaurantPublishedMenuImage[] | null> {
    const { data: published, error } = await client
      .from("restaurant_menu_versions")
      .select("id, version_number")
      .eq("company_id", companyId)
      .eq("status", "published")
      .maybeSingle();
    if (error) return null;
    if (!published?.id) return [];
    const publishedVersionId = String(published.id);
    const publishedVersionNumber = Number(published.version_number ?? 0);
    let versionIds = await publishedMenuVersionIds(companyId, publishedVersionId);
    const loadSelected = async (ids: string[]) => {
      const { data: versions, error: versionError } = await client
        .from("restaurant_menu_versions")
        .select("id, company_id, status")
        .eq("company_id", companyId)
        .in("id", ids);
      if (versionError) return null;
      const { data: jobs, error: jobError } = await client
        .from("restaurant_menu_import_jobs")
        .select("id, company_id, status, menu_version_id")
        .eq("company_id", companyId)
        .eq("status", "imported")
        .in("menu_version_id", ids);
      if (jobError) return null;
      const jobIds = (jobs ?? []).map((row) => String(row.id));
      if (jobIds.length === 0) return [];
      const { data: files, error: fileError } = await client
        .from("restaurant_menu_import_files")
        .select("id, company_id, job_id, storage_bucket, storage_path, file_name, mime_type, created_at")
        .eq("company_id", companyId)
        .in("job_id", jobIds);
      if (fileError || !files) return null;
      return selectPublishedMenuImageFiles({
        companyId,
        publishedVersionId,
        lineageVersionIds: ids,
        versions: (versions ?? []).map((row) => ({
          id: String(row.id),
          companyId: String(row.company_id),
          status: String(row.status),
        })),
        jobs: (jobs ?? []).map((row) => ({
          id: String(row.id),
          companyId: String(row.company_id),
          status: String(row.status),
          menuVersionId: row.menu_version_id ? String(row.menu_version_id) : null,
        })),
        files: files.map((row) => ({
          id: String(row.id),
          companyId: String(row.company_id),
          jobId: String(row.job_id),
          storageBucket: String(row.storage_bucket ?? ""),
          storagePath: String(row.storage_path ?? ""),
          fileName: String(row.file_name ?? ""),
          mimeType: String(row.mime_type ?? ""),
          createdAt: String(row.created_at ?? ""),
        })),
      });
    };
    let selected = await loadSelected(versionIds);
    if (selected && selected.length === 0 && publishedVersionNumber > 0) {
      const { data: priorVersions, error: priorError } = await client
        .from("restaurant_menu_versions")
        .select("id, version_number")
        .eq("company_id", companyId)
        .in("status", ["published", "archived"])
        .lte("version_number", publishedVersionNumber)
        .order("version_number", { ascending: false });
      if (priorError) return null;
      const priorIds = (priorVersions ?? []).map((row) => String(row.id));
      const { data: priorJobs, error: priorJobError } = priorIds.length
        ? await client
            .from("restaurant_menu_import_jobs")
            .select("menu_version_id")
            .eq("company_id", companyId)
            .eq("status", "imported")
            .in("menu_version_id", priorIds)
        : { data: [], error: null };
      if (priorJobError) return null;
      const imported = new Set((priorJobs ?? []).map((row) => String(row.menu_version_id ?? "")));
      const sourceVersionId = priorIds.find((id) => imported.has(id));
      if (sourceVersionId) {
        versionIds = [...new Set([...versionIds, sourceVersionId, publishedVersionId])];
        selected = await loadSelected(versionIds);
      }
    }
    if (!selected) return null;
    const images: RestaurantPublishedMenuImage[] = [];
    for (const file of selected) {
      const signed = await client.storage.from(file.storageBucket).createSignedUrl(file.storagePath, 600);
      const url = signed.data?.signedUrl?.trim() ?? "";
      if (!url) continue;
      images.push({ page: file.page, url, mimeType: file.mimeType });
    }
    return images;
  }

  const ports: RestaurantOrderToolPorts = {
    async loadConversationChannel({ companyId, conversationId }) {
      const { data, error } = await client
        .from("conversations")
        .select("channel_type, company_channel_id, customer_id, metadata, external_thread_id")
        .eq("company_id", companyId)
        .eq("id", conversationId)
        .is("deleted_at", null)
        .maybeSingle();
      if (error) throwDbError(error);
      const channel = sourceChannel(data?.channel_type);
      let companyChannelId = nullableStr(data?.company_channel_id);
      if (channel && !companyChannelId) {
        const { data: session, error: sessionError } = await client
          .from("channel_sessions")
          .select("company_channel_id")
          .eq("company_id", companyId)
          .eq("conversation_id", conversationId)
          .eq("channel_key", channel)
          .order("updated_at", { ascending: false })
          .limit(1)
          .maybeSingle();
        if (sessionError) throwDbError(sessionError);
        companyChannelId = nullableStr(session?.company_channel_id);
      }
      return {
        companyChannelId,
        sourceChannel: channel,
        trustedCustomerId: data
          ? readTrustedCustomerIdFromConversation({
              customerId: data.customer_id,
              metadata: data.metadata,
            })
          : null,
        channelPhone: channel === "whatsapp" ? nullableStr(data?.external_thread_id) : null,
      };
    },

    async getChannelOrdering({ companyId, companyChannelId }) {
      const { data, error } = await client
        .from("restaurant_channel_ordering")
        .select("enabled, branch_mode, dedicated_branch_id")
        .eq("company_id", companyId)
        .eq("company_channel_id", companyChannelId)
        .maybeSingle();
      if (error) throwDbError(error);
      if (!data) return null;
      return {
        enabled: data.enabled === true,
        branchMode: data.branch_mode === "dedicated" ? "dedicated" : "shared",
        dedicatedBranchId: nullableStr(data.dedicated_branch_id),
      };
    },

    async listAcceptingBranches({ companyId }) {
      const menu = await fetchMenu(companyId, null, null);
      return (menu?.branches ?? []).filter(
        (branch) => branch.acceptingOrders && (branch.pickupEnabled || branch.deliveryEnabled),
      );
    },

    async getContext({ companyId, conversationId }) {
      const context = toContext(
        await rpc("restaurant_social_context_get", { p_conversation_id: conversationId }),
      );
      return context && context.companyId === companyId ? context : null;
    },

    async upsertContext(input) {
      const context = toContext(
        await rpc("restaurant_social_context_upsert", {
          p_conversation_id: input.conversationId,
          p_company_id: input.companyId,
          p_company_channel_id: input.companyChannelId,
          p_source_channel: input.sourceChannel,
          p_session_key: input.sessionKey,
          p_branch_id: input.branchId ?? null,
          p_cart_id: input.cartId ?? null,
          p_content_language: input.contentLanguage ?? null,
          p_last_order_id: input.lastOrderId ?? null,
          p_force_branch_change: input.forceBranchChange === true,
        }),
      );
      if (!context) throw new Error("Restaurant order context was not returned.");
      return context;
    },

    browseMenu({ companyId, branchId, language }) {
      return fetchMenu(companyId, branchId, language);
    },

    listPublishedMenuImages({ companyId }) {
      return listPublishedMenuImages(companyId);
    },

    async cartCreate(input) {
      const cart = asRow(
        await rpc("restaurant_cart_create", {
          p_branch_id: input.branchId,
          p_source_channel: input.sourceChannel,
          p_session_key: input.sessionKey,
          p_content_language: input.contentLanguage,
        }),
      );
      // The RPC resolves the company from the branch, so verify it here.
      if (!cart?.id || str(cart.company_id) !== input.companyId) {
        throw new RestaurantOrderError("branch_forbidden");
      }
      return { cartId: str(cart.id) };
    },

    async cartGet({ companyId, cartId, sessionKey }) {
      let cart: RestaurantCart | null;
      try {
        cart = toCart(
          await rpc("restaurant_cart_get", { p_cart_id: cartId, p_session_key: sessionKey }),
        );
      } catch (error) {
        if (error instanceof RestaurantOrderError && error.code === "cart_not_found") return null;
        throw error;
      }
      return cart && cart.companyId === companyId ? cart : null;
    },

    async cartAddItem(input) {
      await rpc("restaurant_cart_add_item", {
        p_cart_id: input.cartId,
        p_product_id: input.productId,
        p_quantity: input.quantity,
        p_variant_id: input.variantId,
        p_modifier_ids: input.modifierIds,
        p_special_instructions: input.specialInstructions,
        p_item_notes: null,
        p_session_key: input.sessionKey,
      });
    },

    async cartUpdateItem(input) {
      await rpc("restaurant_cart_update_item", {
        p_cart_id: input.cartId,
        p_item_id: input.itemId,
        p_quantity: input.quantity,
        p_variant_id: input.variantId,
        p_modifier_ids: input.modifierIds,
        p_special_instructions: input.specialInstructions,
        p_item_notes: input.itemNotes,
        p_session_key: input.sessionKey,
      });
    },

    async cartRemoveItem(input) {
      await rpc("restaurant_cart_remove_item", {
        p_cart_id: input.cartId,
        p_item_id: input.itemId,
        p_session_key: input.sessionKey,
      });
    },

    async cartSetFulfillment(input) {
      await rpc("restaurant_cart_set_fulfillment", {
        p_cart_id: input.cartId,
        p_method: input.method,
        p_delivery_zone_id: input.deliveryZoneId,
        p_delivery_address: input.deliveryAddress,
        p_session_key: input.sessionKey,
      });
    },

    async cartSetGuestContact(input) {
      await rpc("restaurant_cart_set_guest_contact", {
        p_cart_id: input.cartId,
        p_guest_contact: input.contact,
        p_session_key: input.sessionKey,
      });
    },

    async cartSetDeliveryAddress(input) {
      const cart = toCart(
        await rpc("restaurant_cart_get", { p_cart_id: input.cartId, p_session_key: input.sessionKey }),
      );
      if (!cart || cart.companyId !== input.companyId || cart.status !== "open") {
        throw new RestaurantOrderError("cart_not_found");
      }
      if (Date.parse(cart.expiresAt) <= Date.now()) {
        throw new RestaurantOrderError("cart_expired");
      }
      const { error } = await client
        .from("restaurant_carts")
        .update({ delivery_address: input.deliveryAddress })
        .eq("id", input.cartId)
        .eq("company_id", input.companyId);
      if (error) throwDbError(error);
    },

    async cartPrice(input) {
      const price = asRow(
        await rpc("restaurant_cart_price", {
          p_cart_id: input.cartId,
          p_session_key: input.sessionKey,
        }),
      );
      if (!price) throw new Error("Restaurant cart price was not returned.");
      return {
        currency: str(price.currency).trim(),
        lines: asRows(price.items).map(toLine),
        subtotal: num(price.subtotal),
        deliveryFee: num(price.delivery_fee),
        discountAmount: num(price.discount_amount),
        taxMode: nullableStr(price.tax_mode),
        taxPercent: num(price.tax_percent),
        taxAmount: num(price.tax_amount),
        total: num(price.total),
      };
    },

    async confirmOrder(input) {
      const order = asRow(
        await rpc("restaurant_order_confirm", {
          p_cart_id: input.cartId,
          p_idempotency_key: input.idempotencyKey,
          p_session_key: input.sessionKey,
        }),
      );
      if (!order?.id || str(order.company_id) !== input.companyId) {
        throw new Error("Restaurant order was not returned.");
      }
      return toOrder(order, []);
    },

    async confirmOnlineOrder(input) {
      const order = asRow(
        await rpc("restaurant_order_confirm_online", {
          p_cart_id: input.cartId,
          p_idempotency_key: input.idempotencyKey,
          p_session_key: input.sessionKey,
        }),
      );
      if (!order?.id || str(order.company_id) !== input.companyId) {
        throw new Error("Restaurant order was not returned.");
      }
      return toOrder(order, []);
    },

    ...(options.createOnlinePaymentLink
      ? { createOnlinePaymentLink: options.createOnlinePaymentLink }
      : {}),
    ...(options.sendOnlinePaymentLink
      ? { sendOnlinePaymentLink: options.sendOnlinePaymentLink }
      : {}),

    async attachOrderCustomer({ conversationId, orderId }) {
      const result = asRow(await rpc("restaurant_social_attach_customer", {
        p_conversation_id: conversationId,
        p_order_id: orderId,
      }));
      return {
        linked: result?.linked === true,
        customerId: nullableStr(result?.customerId),
        created: result?.created === true,
        ...(nullableStr(result?.reason) ? { reason: nullableStr(result?.reason)! } : {}),
      };
    },

    async geocodeAddress({ address }) {
      return geocodeRestaurantDeliveryAddress(address);
    },

    async saveCustomerRestaurantDetails({ companyId, conversationId, name, phone, deliveryAddress }) {
      const channel = await ports.loadConversationChannel({ companyId, conversationId });
      const customerId = channel.trustedCustomerId;
      if (!customerId) return { saved: false, customerId: null };
      const patch: Row = { updated_at: new Date().toISOString() };
      if (name?.trim()) patch.name = name.trim().slice(0, 200);
      if (phone?.trim() && channel.channelPhone && sameVerifiedPhone(phone, channel.channelPhone)) {
        patch.phone = channel.channelPhone.slice(0, 40);
      }
      if (deliveryAddress?.trim()) patch.delivery_address = deliveryAddress.trim().slice(0, 500);
      const { error } = await client
        .from("customers")
        .update(patch)
        .eq("id", customerId)
        .eq("company_id", companyId);
      if (error) throwDbError(error);
      return { saved: true, customerId };
    },

    async saveConversationDeliveryPoint({ companyId, conversationId, latitude, longitude }) {
      const { data, error } = await client
        .from("restaurant_social_order_contexts")
        .update({
          last_latitude: latitude,
          last_longitude: longitude,
          updated_at: new Date().toISOString(),
        })
        .eq("conversation_id", conversationId)
        .eq("company_id", companyId)
        .select("conversation_id")
        .maybeSingle();
      if (error) throwDbError(error);
      if (!data?.conversation_id) throw new RestaurantOrderError("conversation_forbidden");
    },

    async saveCustomerDeliveryCoordinates({ companyId, conversationId, latitude, longitude, addressId }) {
      const channel = await ports.loadConversationChannel({ companyId, conversationId });
      const customerId = channel.trustedCustomerId;
      if (!customerId) return { saved: false, customerId: null, addressBookUpdated: false };
      const { data: customer, error } = await client
        .from("customers")
        .update({
          delivery_lat: latitude,
          delivery_lng: longitude,
          delivery_location_url: `https://maps.google.com/?q=${latitude},${longitude}`,
          updated_at: new Date().toISOString(),
        })
        .eq("id", customerId)
        .eq("company_id", companyId)
        .select("id")
        .maybeSingle();
      if (error) throwDbError(error);
      if (!customer?.id) return { saved: false, customerId, addressBookUpdated: false };
      if (!addressId) return { saved: true, customerId, addressBookUpdated: false };
      const { data: addressRow, error: addressError } = await client
        .from("customer_delivery_addresses")
        .update({
          latitude,
          longitude,
          updated_at: new Date().toISOString(),
        })
        .eq("id", addressId)
        .eq("customer_id", customerId)
        .eq("company_id", companyId)
        .select("id")
        .maybeSingle();
      if (addressError) throwDbError(addressError);
      return { saved: true, customerId, addressBookUpdated: Boolean(addressRow?.id) };
    },

    async routeDelivery({ conversationId, location }) {
      return asRow(await rpc("restaurant_social_route_delivery", {
        p_conversation_id: conversationId,
        p_location: location,
      })) ?? { status: "NEEDS_PRECISE_LOCATION", covered: false, branchAssigned: false };
    },

    async routePickup({ conversationId, location }) {
      return asRow(await rpc("restaurant_social_route_pickup", {
        p_conversation_id: conversationId,
        p_location: location,
      })) ?? { status: "NEEDS_PRECISE_LOCATION", covered: false, branchAssigned: false, deliveryFee: 0 };
    },

    async resolvePickupBranch({ conversationId, branchId }) {
      return asRow(await rpc("restaurant_social_select_pickup_branch", {
        p_conversation_id: conversationId,
        p_branch_id: branchId,
      })) ?? { success: false, branchResolved: false };
    },

    async presentOrderSummary({ conversationId, paymentMethod }) {
      return asRow(await rpc("restaurant_social_present_summary", {
        p_conversation_id: conversationId,
        p_payment_method: paymentMethod,
      })) ?? {};
    },

    async assertOrderSummary({ conversationId, paymentMethod }) {
      return asRow(await rpc("restaurant_social_assert_summary", {
        p_conversation_id: conversationId,
        p_payment_method: paymentMethod,
      })) ?? {};
    },

    async readPaymentConfiguration({ conversationId }) {
      return asRow(await rpc("restaurant_social_payment_configuration", {
        p_conversation_id: conversationId,
      })) ?? { cashEnabled: false, onlinePaymentEnabled: false, merchantVerified: false };
    },

    async readCustomerProfile({ conversationId }) {
      const profile = asRow(await rpc("restaurant_social_read_customer_profile", {
        p_conversation_id: conversationId,
      })) ?? { found: false };
      const { data: conversation, error: conversationError } = await client
        .from("conversations")
        .select("company_id")
        .eq("id", conversationId)
        .is("deleted_at", null)
        .maybeSingle();
      if (conversationError) throwDbError(conversationError);
      const companyId = nullableStr(conversation?.company_id);
      if (!companyId) return profile;
      const channel = await ports.loadConversationChannel({ companyId, conversationId });
      const customerId = channel.trustedCustomerId;
      if (!customerId) return profile;
      const { data: customer, error } = await client
        .from("customers")
        .select("id, company_id, name, phone, delivery_address, delivery_lat, delivery_lng")
        .eq("id", customerId)
        .eq("company_id", companyId)
        .maybeSingle();
      if (error) throwDbError(error);
      if (!customer?.id) return { ...profile, found: false, customerId: null, savedAddresses: [] };
      const addresses = await ports.listSavedAddresses!({ companyId, conversationId });
      return {
        ...profile,
        found: true,
        customerId,
        name: nullableStr(customer.name) ?? profile.name ?? null,
        phone: nullableStr(customer.phone) ?? profile.phone ?? null,
        deliveryAddress: nullableStr(customer.delivery_address),
        deliveryLat: customer.delivery_lat == null ? null : num(customer.delivery_lat),
        deliveryLng: customer.delivery_lng == null ? null : num(customer.delivery_lng),
        savedAddresses: addresses,
      };
    },

    async listSavedAddresses({ companyId, conversationId }) {
      const channel = await ports.loadConversationChannel({ companyId, conversationId });
      const customerId = channel.trustedCustomerId;
      if (!customerId) return [];
      const { data, error } = await client
        .from("customer_delivery_addresses")
        .select("id, company_id, customer_id, label, is_default, country, city, district, street, building_number, floor, apartment, landmark, address_line, latitude, longitude")
        .eq("company_id", companyId)
        .eq("customer_id", customerId)
        .order("is_default", { ascending: false });
      if (error) throwDbError(error);
      return asRows(data).map((row) => ({
        addressId: str(row.id),
        label: nullableStr(row.label),
        isDefault: row.is_default === true,
        country: nullableStr(row.country),
        city: nullableStr(row.city),
        area: nullableStr(row.district),
        street: nullableStr(row.street),
        buildingNumber: nullableStr(row.building_number),
        floor: nullableStr(row.floor),
        apartment: nullableStr(row.apartment),
        landmark: nullableStr(row.landmark),
        addressLine: nullableStr(row.address_line),
        latitude: row.latitude == null ? null : num(row.latitude),
        longitude: row.longitude == null ? null : num(row.longitude),
      }));
    },

    async saveSavedAddress({ companyId, conversationId, address, makeDefault }) {
      const channel = await ports.loadConversationChannel({ companyId, conversationId });
      const customerId = channel.trustedCustomerId;
      if (!customerId) return { saved: false, addressId: null };
      const existing = await ports.listSavedAddresses!({ companyId, conversationId });
      const duplicate = existing.find((row) =>
        String(row.street ?? "") === String(address.street ?? "") &&
        String(row.buildingNumber ?? "") === String(address.buildingNumber ?? "") &&
        String(row.floor ?? "") === String(address.floor ?? "") &&
        String(row.latitude ?? "") === String(address.latitude ?? "") &&
        String(row.longitude ?? "") === String(address.longitude ?? ""),
      );
      if (duplicate?.addressId) return { saved: true, addressId: String(duplicate.addressId) };
      if (makeDefault) {
        const { error: clearError } = await client
          .from("customer_delivery_addresses")
          .update({ is_default: false, updated_at: new Date().toISOString() })
          .eq("company_id", companyId)
          .eq("customer_id", customerId)
          .eq("is_default", true);
        if (clearError) throwDbError(clearError);
      }
      const { data, error } = await client
        .from("customer_delivery_addresses")
        .insert({
          company_id: companyId,
          customer_id: customerId,
          label: address.label ?? null,
          is_default: makeDefault,
          country: address.country ?? null,
          city: address.city ?? null,
          district: address.area ?? null,
          street: address.street ?? null,
          building_number: address.buildingNumber ?? null,
          floor: address.floor ?? null,
          apartment: address.apartment ?? null,
          landmark: address.landmark ?? null,
          address_line: address.addressLine ?? null,
          latitude: address.latitude ?? null,
          longitude: address.longitude ?? null,
        })
        .select("id")
        .maybeSingle();
      if (error) throwDbError(error);
      return { saved: Boolean(data?.id), addressId: nullableStr(data?.id) };
    },

    async updateSavedAddress({ companyId, conversationId, addressId, address }) {
      const channel = await ports.loadConversationChannel({ companyId, conversationId });
      const customerId = channel.trustedCustomerId;
      if (!customerId) return { saved: false };
      const { data, error } = await client
        .from("customer_delivery_addresses")
        .update({
          label: address.label ?? null,
          country: address.country ?? null,
          city: address.city ?? null,
          district: address.area ?? null,
          street: address.street ?? null,
          building_number: address.buildingNumber ?? null,
          floor: address.floor ?? null,
          apartment: address.apartment ?? null,
          landmark: address.landmark ?? null,
          address_line: address.addressLine ?? null,
          latitude: address.latitude ?? null,
          longitude: address.longitude ?? null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", addressId)
        .eq("company_id", companyId)
        .eq("customer_id", customerId)
        .select("id")
        .maybeSingle();
      if (error) throwDbError(error);
      return { saved: Boolean(data?.id) };
    },

    async setDefaultSavedAddress({ companyId, conversationId, addressId }) {
      const channel = await ports.loadConversationChannel({ companyId, conversationId });
      const customerId = channel.trustedCustomerId;
      if (!customerId) return { saved: false };
      const { data: owned, error: ownedError } = await client
        .from("customer_delivery_addresses")
        .select("id")
        .eq("id", addressId)
        .eq("company_id", companyId)
        .eq("customer_id", customerId)
        .maybeSingle();
      if (ownedError) throwDbError(ownedError);
      if (!owned?.id) return { saved: false };
      const { error: clearError } = await client
        .from("customer_delivery_addresses")
        .update({ is_default: false, updated_at: new Date().toISOString() })
        .eq("company_id", companyId)
        .eq("customer_id", customerId)
        .eq("is_default", true);
      if (clearError) throwDbError(clearError);
      const { data, error } = await client
        .from("customer_delivery_addresses")
        .update({ is_default: true, updated_at: new Date().toISOString() })
        .eq("id", addressId)
        .eq("company_id", companyId)
        .eq("customer_id", customerId)
        .select("id")
        .maybeSingle();
      if (error) throwDbError(error);
      return { saved: Boolean(data?.id) };
    },

    async linkCartCustomer({ companyId, cartId, customerId }) {
      const { error } = await client
        .from("restaurant_carts")
        .update({ customer_id: customerId })
        .eq("id", cartId)
        .eq("company_id", companyId)
        .is("customer_id", null);
      if (error) throwDbError(error);
    },

    async checkDeliveryCoverage({ conversationId, latitude, longitude }) {
      return asRow(await rpc("restaurant_social_route_delivery", {
        p_conversation_id: conversationId,
        p_location: { latitude, longitude },
      })) ?? { covered: false, status: "NEEDS_PRECISE_LOCATION", branchAssigned: false };
    },

    async getOrderStatus({ conversationId, orderId }) {
      return asRow(await rpc("restaurant_social_order_status", {
        p_conversation_id: conversationId,
        p_order_id: orderId,
      })) ?? { found: false };
    },

    async conversationOwnsOrder({ companyId, conversationId, orderId }) {
      const status = asRow(await rpc("restaurant_social_order_status", {
        p_conversation_id: conversationId,
        p_order_id: orderId,
      }));
      if (status?.found === true) return true;
      const { data: order, error } = await client
        .from("restaurant_orders")
        .select("id, company_id, idempotency_key")
        .eq("company_id", companyId)
        .eq("id", orderId)
        .maybeSingle();
      if (error) throwDbError(error);
      const key = str(order?.idempotency_key).toLowerCase();
      return str(order?.company_id) === companyId && key.startsWith(`social:${conversationId.toLowerCase()}:`);
    },

    async findCustomerOrders({ conversationId }) {
      const data = await rpc("restaurant_social_customer_orders", { p_conversation_id: conversationId });
      const orders = Array.isArray(data) ? data : [];
      const enriched = [];
      for (const row of orders) {
        const order = asRow(row);
        const orderId = nullableStr(order?.orderId);
        if (!order || !orderId) continue;
        const { data: header } = await client
          .from("restaurant_orders")
          .select("id, company_id, fulfillment_method, delivery_address_snapshot")
          .eq("id", orderId)
          .maybeSingle();
        const companyId = nullableStr(header?.company_id);
        const { data: items } = companyId
          ? await client
              .from("restaurant_order_items")
              .select("product_id, product_name, quantity, variant_snapshot, modifiers_snapshot")
              .eq("company_id", companyId)
              .eq("order_id", orderId)
              .order("sort_order", { ascending: true })
          : { data: [] };
        enriched.push({
          ...order,
          fulfillmentMethod: nullableStr(header?.fulfillment_method),
          deliveryAddress: asRow(header?.delivery_address_snapshot),
          items: asRows(items).map((item) => ({
            productId: nullableStr(item.product_id),
            name: str(item.product_name),
            quantity: num(item.quantity),
            variantId: nullableStr(asRow(item.variant_snapshot)?.id),
            variantName: nullableStr(asRow(item.variant_snapshot)?.name),
            modifierIds: asRows(item.modifiers_snapshot).map((modifier) => str(modifier.id)).filter(Boolean),
            modifierNames: asRows(item.modifiers_snapshot).map((modifier) => str(modifier.name)),
          })),
        });
      }
      return enriched;
    },

    async cancelOrder({ conversationId, orderId, customerConfirmed }) {
      return asRow(await rpc("restaurant_social_cancel_order", {
        p_conversation_id: conversationId,
        p_order_id: orderId,
        p_customer_confirmed: customerConfirmed,
      })) ?? { cancelled: false };
    },

    async loadOrderSnapshot({ companyId, orderId }) {
      const { data: order, error } = await client
        .from("restaurant_orders")
        .select(
          "id, order_number, cart_id, branch_id, status, payment_status, payment_method, fulfillment_status, fulfillment_method, currency, subtotal, delivery_fee, tax_amount, total, kitchen_status",
        )
        .eq("company_id", companyId)
        .eq("id", orderId)
        .maybeSingle();
      if (error) throwDbError(error);
      if (!order) return null;
      const { data: items, error: itemsError } = await client
        .from("restaurant_order_items")
        .select(
          "product_id, product_name, quantity, unit_price, line_subtotal, variant_snapshot, modifiers_snapshot",
        )
        .eq("company_id", companyId)
        .eq("order_id", orderId)
        .order("sort_order", { ascending: true });
      if (itemsError) throwDbError(itemsError);
      return toOrder(order as Row, asRows(items));
    },
  };

  if (options.trySendWhatsAppOrderTemplate) {
    ports.trySendWhatsAppOrderTemplate = options.trySendWhatsAppOrderTemplate;
  }
  return ports;
}
