import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ChevronDown, Loader2, UtensilsCrossed } from "lucide-react";
import {
  WorkspaceInlineEmpty,
  WorkspaceStatusChip,
  WorkspaceTabFrame,
} from "@/components/customer-workspace/workspace-tab-frame";
import { DashboardErrorBanner } from "@/components/dashboard/ui";
import { cn } from "@/lib/utils";
import { callRestaurantRpc } from "@/pages/dashboard/restaurants/restaurant-ops-shared";
import { supabase } from "@/lib/supabase";
import {
  restaurantFulfillmentMethodLabelKey,
  restaurantFulfillmentStatusLabelKey,
  restaurantOrderStatusLabelKey,
  restaurantPaymentStatusLabelKey,
} from "@/lib/restaurants/restaurant-ordering";
import {
  formatRestaurantAmount,
  formatRestaurantDateTime,
  restaurantDisplayNumber,
  restaurantSourceChannelLabelKey,
} from "@/lib/restaurants/restaurant-phase7";

type RestaurantCustomerOrder = {
  id: string;
  order_number: string;
  display_number: number | null;
  display_date?: string | null;
  order_type: string;
  status: string;
  kitchen_status: string;
  payment_status: string;
  total: number | string;
  currency: string;
  created_at: string;
  source_channel?: string | null;
  fulfillment_method?: string | null;
  branch_name?: string | null;
  conversation_id?: string | null;
  lead_id?: string | null;
  cashier_name: string;
  driver_name: string;
};

type CustomerCrmLinks = {
  leads: Array<{ id: string; title: string; lifecycle_status: string; converted_at: string | null; conversation_id: string | null }>;
  conversations: Array<{ id: string; channel_type: string; lead_id: string | null }>;
  channelIdentities: Array<{ channel_key: string; external_id: string }>;
};

type CustomerRestaurantOrderDetail = {
  order: {
    id: string;
    order_number: string;
    display_number: number | null;
    display_date?: string | null;
    customer_id: string | null;
    guest_contact: { name?: string; phone?: string; email?: string } | null;
    source_channel: string;
    fulfillment_method: string;
    branch_name: string;
    delivery_address_snapshot: Record<string, unknown> | null;
    currency: string;
    subtotal: number | string;
    delivery_fee: number | string;
    tax_amount: number | string;
    total: number | string;
    status: string;
    payment_status: string;
    fulfillment_status: string;
    created_at: string;
  };
  items: Array<{
    id: string;
    product_name: string;
    quantity: number;
    unit_price: number | string;
    line_subtotal: number | string;
    currency: string;
    variant_snapshot: { name?: string } | null;
    modifiers_snapshot: Array<{ name?: string }> | null;
    special_instructions: string | null;
  }>;
};

function labelOrValue(t: (key: string, options?: { defaultValue?: string }) => string, key: string | null, value: string) {
  return key ? t(key, { defaultValue: value }) : value;
}

function restaurantOrdersErrorMessage(
  t: (key: string) => string,
  message: string,
): string {
  if (message.includes("customer_not_found")) {
    return t("dashboard.customerWorkspace.restaurantOrders.customerMissing");
  }
  if (message.includes("restaurant_orders_forbidden")) {
    return t("dashboard.customerWorkspace.restaurantOrders.forbidden");
  }
  return message;
}

function asDetail(data: unknown): CustomerRestaurantOrderDetail | null {
  if (!data || typeof data !== "object") return null;
  const body = data as Partial<CustomerRestaurantOrderDetail>;
  if (!body.order?.id) return null;
  return {
    order: body.order,
    items: Array.isArray(body.items) ? body.items : [],
  };
}

function statusTone(status: string): "muted" | "success" | "warning" | "danger" | "primary" {
  if (status === "completed" || status === "delivered" || status === "paid") return "success";
  if (status === "cancelled" || status === "failed" || status === "refunded") return "danger";
  if (status === "pending" || status === "preparing" || status === "cod_pending" || status === "unpaid") return "warning";
  if (status === "ready" || status === "out_for_delivery" || status === "confirmed") return "primary";
  return "muted";
}

function modifierNames(modifiers: Array<{ name?: string }> | null | undefined): string[] {
  return (modifiers ?? []).map((modifier) => modifier.name?.trim() ?? "").filter(Boolean);
}

function snapshotText(snapshot: Record<string, unknown>, key: string): string | null {
  const value = snapshot[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function deliveryAddressLabel(snapshot: Record<string, unknown> | null): string | null {
  if (!snapshot) return null;
  const formatted = snapshotText(snapshot, "formatted") ?? snapshotText(snapshot, "address");
  const parts = formatted
    ? [formatted]
    : ["line1", "street", "area", "city", "governorate"]
      .map((key) => snapshotText(snapshot, key))
      .filter((value): value is string => Boolean(value));
  const notes = ["notes", "instructions"]
    .map((key) => snapshotText(snapshot, key))
    .filter((value): value is string => Boolean(value));
  const text = [...parts, ...notes].join(" · ");
  return text || null;
}

function OrderDetailPanel({
  customerId,
  order,
}: {
  customerId: string;
  order: RestaurantCustomerOrder;
}) {
  const { t, i18n } = useTranslation("common");
  const detailQuery = useQuery({
    queryKey: ["customer-restaurant-order-detail", customerId, order.id],
    enabled: Boolean(customerId && order.id),
    queryFn: async () => asDetail(await callRestaurantRpc("restaurant_crm_order_get", { p_order_id: order.id })),
  });

  if (detailQuery.isLoading) {
    return (
      <div className="flex items-center gap-2 border-t border-border/60 px-3 py-4 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" />
        {t("dashboard.customerWorkspace.restaurantOrders.detailsLoading")}
      </div>
    );
  }

  if (detailQuery.error) {
    return (
      <div className="border-t border-border/60 px-3 py-3">
        <DashboardErrorBanner message={restaurantOrdersErrorMessage(t, detailQuery.error.message)} />
      </div>
    );
  }

  const detail = detailQuery.data;
  if (!detail || detail.order.customer_id !== customerId) {
    return (
      <p className="border-t border-border/60 px-3 py-3 text-sm text-muted-foreground">
        {t("dashboard.customerWorkspace.restaurantOrders.detailsMismatch")}
      </p>
    );
  }

  const address = deliveryAddressLabel(detail.order.delivery_address_snapshot);
  const guest = [detail.order.guest_contact?.name, detail.order.guest_contact?.phone, detail.order.guest_contact?.email]
    .filter((value): value is string => Boolean(value?.trim()));

  return (
    <div className="grid gap-4 border-t border-border/60 px-3 py-3">
      <dl className="grid gap-3 sm:grid-cols-2">
        <div>
          <dt className="text-[11px] text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.channel")}</dt>
          <dd className="text-sm font-medium">
            {labelOrValue(t, restaurantSourceChannelLabelKey(detail.order.source_channel), detail.order.source_channel || "—")}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.fulfillment")}</dt>
          <dd className="text-sm font-medium">
            {labelOrValue(t, restaurantFulfillmentMethodLabelKey(detail.order.fulfillment_method), detail.order.fulfillment_method || "—")}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.fulfillmentStatus")}</dt>
          <dd className="text-sm font-medium">
            {labelOrValue(t, restaurantFulfillmentStatusLabelKey(detail.order.fulfillment_status), detail.order.fulfillment_status || "—")}
          </dd>
        </div>
        <div>
          <dt className="text-[11px] text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.branch")}</dt>
          <dd className="text-sm font-medium">{detail.order.branch_name || order.branch_name || "—"}</dd>
        </div>
        <div>
          <dt className="text-[11px] text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.cashier")}</dt>
          <dd className="text-sm font-medium">{order.cashier_name || "—"}</dd>
        </div>
        <div>
          <dt className="text-[11px] text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.driver")}</dt>
          <dd className="text-sm font-medium">{order.driver_name || "—"}</dd>
        </div>
        {address ? (
          <div className="sm:col-span-2">
            <dt className="text-[11px] text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.deliveryAddress")}</dt>
            <dd className="text-sm font-medium" dir="auto">{address}</dd>
          </div>
        ) : null}
        {guest.length > 0 ? (
          <div className="sm:col-span-2">
            <dt className="text-[11px] text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.guest")}</dt>
            <dd className="text-sm font-medium" dir="auto">{guest.join(" · ")}</dd>
          </div>
        ) : null}
        {order.conversation_id ? (
          <div className="sm:col-span-2">
            <dt className="text-[11px] text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.conversation")}</dt>
            <dd className="break-all text-sm text-muted-foreground" dir="ltr">{order.conversation_id}</dd>
          </div>
        ) : null}
      </dl>

      <section className="grid gap-2">
        <h4 className="text-sm font-semibold">{t("dashboard.customerWorkspace.restaurantOrders.items")}</h4>
        {detail.items.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.itemsEmpty")}</p>
        ) : (
          <div className="grid gap-2">
            {detail.items.map((item) => {
              const extras = modifierNames(item.modifiers_snapshot);
              return (
                <article key={item.id} className="rounded-lg border border-border/50 bg-muted/20 px-3 py-2">
                  <div className="flex items-start justify-between gap-3">
                    <p className="text-sm font-medium">
                      {t("dashboard.customerWorkspace.restaurantOrders.quantity", { count: item.quantity })}
                      {" · "}
                      {item.product_name}
                    </p>
                    <p className="shrink-0 text-sm font-medium tabular-nums" dir="ltr">
                      {formatRestaurantAmount(item.line_subtotal, item.currency || detail.order.currency)}
                    </p>
                  </div>
                  {item.quantity > 1 ? (
                    <p className="mt-0.5 text-xs text-muted-foreground" dir="ltr">
                      {formatRestaurantAmount(item.unit_price, item.currency || detail.order.currency)}
                    </p>
                  ) : null}
                  {item.variant_snapshot?.name ? (
                    <p className="mt-1 text-xs">
                      {t("dashboard.customerWorkspace.restaurantOrders.size")}: {item.variant_snapshot.name}
                    </p>
                  ) : null}
                  {extras.length > 0 ? (
                    <p className="text-xs">
                      {t("dashboard.customerWorkspace.restaurantOrders.extras")}: {extras.join(", ")}
                    </p>
                  ) : null}
                  {item.special_instructions ? (
                    <p className="text-xs text-muted-foreground">
                      {t("dashboard.customerWorkspace.restaurantOrders.instructions")}: {item.special_instructions}
                    </p>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <dl className="ms-auto grid w-full max-w-xs gap-1.5 text-sm">
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.subtotal")}</dt>
          <dd className="tabular-nums" dir="ltr">{formatRestaurantAmount(detail.order.subtotal, detail.order.currency)}</dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.deliveryFee")}</dt>
          <dd className="tabular-nums" dir="ltr">{formatRestaurantAmount(detail.order.delivery_fee, detail.order.currency)}</dd>
        </div>
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.tax")}</dt>
          <dd className="tabular-nums" dir="ltr">{formatRestaurantAmount(detail.order.tax_amount, detail.order.currency)}</dd>
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-1.5 font-semibold">
          <dt>{t("dashboard.customerWorkspace.restaurantOrders.total")}</dt>
          <dd className="tabular-nums" dir="ltr">{formatRestaurantAmount(detail.order.total, detail.order.currency)}</dd>
        </div>
      </dl>
      <p className="text-[11px] text-muted-foreground">
        {formatRestaurantDateTime(detail.order.created_at, i18n.language)}
      </p>
    </div>
  );
}

export function WorkspaceRestaurantOrdersTab({ customerId }: { customerId: string }) {
  const { t, i18n } = useTranslation("common");
  const [expandedId, setExpandedId] = useState<string | "none" | null>(null);

  useEffect(() => {
    setExpandedId(null);
  }, [customerId]);

  const query = useQuery({
    queryKey: ["customer-restaurant-orders", customerId],
    enabled: Boolean(customerId),
    queryFn: async () => {
      const data = await callRestaurantRpc("restaurant_customer_orders", { p_customer_id: customerId });
      return Array.isArray(data) ? data as RestaurantCustomerOrder[] : [];
    },
  });
  const linksQuery = useQuery({
    queryKey: ["customer-restaurant-crm-links", customerId],
    enabled: Boolean(customerId),
    queryFn: async () => {
      const data = await callRestaurantRpc("restaurant_customer_crm_links", { p_customer_id: customerId });
      const body = data && typeof data === "object" ? data as Partial<CustomerCrmLinks> : {};
      return {
        leads: Array.isArray(body.leads) ? body.leads : [],
        conversations: Array.isArray(body.conversations) ? body.conversations : [],
        channelIdentities: Array.isArray(body.channelIdentities) ? body.channelIdentities : [],
      };
    },
  });

  const orders = query.data ?? [];
  const selectedId = expandedId === null ? (orders[0]?.id ?? null) : expandedId === "none" ? null : expandedId;
  const profileQuery = useQuery({
    queryKey: ["customer-restaurant-profile", customerId],
    enabled: Boolean(customerId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("customers")
        .select("name, phone, delivery_address")
        .eq("id", customerId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return {
        name: typeof data?.name === "string" ? data.name : "",
        phone: typeof data?.phone === "string" ? data.phone : "",
        deliveryAddress: typeof data?.delivery_address === "string" ? data.delivery_address : "",
      };
    },
  });

  return (
    <WorkspaceTabFrame
      title={t("dashboard.customerWorkspace.tabs.restaurantOrders")}
      subtitle={
        orders.length > 0
          ? t("dashboard.customerWorkspace.restaurantOrders.orderCount", { count: orders.length })
          : t("dashboard.customerWorkspace.restaurantOrders.subtitle")
      }
    >
      {query.isLoading ? (
        <div className="flex justify-center py-10">
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
        </div>
      ) : query.error ? (
        <div className="p-4">
          <DashboardErrorBanner message={restaurantOrdersErrorMessage(t, query.error.message)} />
        </div>
      ) : (
        <div className="space-y-4 p-4">
          {profileQuery.data && (profileQuery.data.name || profileQuery.data.phone || profileQuery.data.deliveryAddress) ? (
            <dl className="grid gap-2 rounded-xl border border-border/60 px-3 py-3 text-sm">
              <div>
                <dt className="text-[11px] text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.customerName")}</dt>
                <dd className="font-medium">{profileQuery.data.name || "—"}</dd>
              </div>
              <div>
                <dt className="text-[11px] text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.customerPhone")}</dt>
                <dd className="font-medium" dir="ltr">{profileQuery.data.phone || "—"}</dd>
              </div>
              <div>
                <dt className="text-[11px] text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.deliveryAddress")}</dt>
                <dd className="font-medium">{profileQuery.data.deliveryAddress || "—"}</dd>
              </div>
            </dl>
          ) : null}
          {orders.length === 0 ? (
            <WorkspaceInlineEmpty
              icon={UtensilsCrossed}
              title={t("dashboard.customerWorkspace.restaurantOrders.empty")}
              description={t("dashboard.customerWorkspace.restaurantOrders.subtitle")}
            />
          ) : (
            <div className="grid gap-3">
              {orders.map((order) => {
                const expanded = selectedId === order.id;
                return (
                  <article key={order.id} className="overflow-hidden rounded-xl border border-border/60">
                    <button
                      type="button"
                      className="flex w-full items-start justify-between gap-3 px-3 py-3 text-start hover:bg-muted/30"
                      aria-expanded={expanded}
                      onClick={() => setExpandedId(expanded ? "none" : order.id)}
                    >
                      <div className="min-w-0 grid gap-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <p className="text-sm font-semibold">
                            {restaurantDisplayNumber(order.display_number, order.order_number)}
                          </p>
                          <WorkspaceStatusChip tone={statusTone(order.status)}>
                            {labelOrValue(t, restaurantOrderStatusLabelKey(order.status), order.status)}
                          </WorkspaceStatusChip>
                          <WorkspaceStatusChip tone={statusTone(order.payment_status)}>
                            {labelOrValue(t, restaurantPaymentStatusLabelKey(order.payment_status), order.payment_status)}
                          </WorkspaceStatusChip>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {formatRestaurantDateTime(order.created_at, i18n.language)}
                          {" · "}
                          {labelOrValue(t, restaurantSourceChannelLabelKey(order.source_channel), order.source_channel || "—")}
                          {" · "}
                          {labelOrValue(t, restaurantFulfillmentMethodLabelKey(order.fulfillment_method), order.fulfillment_method || "—")}
                          {" · "}
                          {order.branch_name || "—"}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <p className="text-sm font-semibold tabular-nums" dir="ltr">
                          {formatRestaurantAmount(order.total, order.currency)}
                        </p>
                        <ChevronDown className={cn("size-4 text-muted-foreground transition-transform", expanded && "rotate-180")} />
                      </div>
                    </button>
                    {expanded ? <OrderDetailPanel customerId={customerId} order={order} /> : null}
                  </article>
                );
              })}
            </div>
          )}

          <section className="grid gap-3 rounded-xl border border-border/60 p-3">
            <div className="grid gap-2">
              <h3 className="text-sm font-semibold">{t("dashboard.customerWorkspace.restaurantOrders.linkedLeads")}</h3>
              {linksQuery.isLoading ? (
                <p className="text-sm text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.loadingLinks")}</p>
              ) : null}
              {linksQuery.error ? <DashboardErrorBanner message={restaurantOrdersErrorMessage(t, linksQuery.error.message)} /> : null}
              {!linksQuery.isLoading && !linksQuery.error && (linksQuery.data?.leads.length ?? 0) === 0 ? (
                <p className="text-sm text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.noLeads")}</p>
              ) : null}
              {(linksQuery.data?.leads ?? []).map((lead) => (
                <p key={lead.id} className="text-sm">
                  {lead.title} · {lead.lifecycle_status}
                </p>
              ))}
            </div>
            <div className="grid gap-2">
              <h3 className="text-sm font-semibold">{t("dashboard.customerWorkspace.restaurantOrders.channelRefs")}</h3>
              {(linksQuery.data?.channelIdentities ?? []).length === 0 && (linksQuery.data?.conversations.length ?? 0) === 0 && !linksQuery.isLoading ? (
                <p className="text-sm text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.noChannels")}</p>
              ) : null}
              {(linksQuery.data?.channelIdentities ?? []).map((identity) => (
                <p key={`${identity.channel_key}:${identity.external_id}`} className="text-sm">
                  {labelOrValue(t, restaurantSourceChannelLabelKey(identity.channel_key), identity.channel_key)} · {identity.external_id}
                </p>
              ))}
              {(linksQuery.data?.conversations ?? []).map((conversation) => (
                <p key={conversation.id} className="break-all text-sm text-muted-foreground" dir="ltr">
                  {labelOrValue(t, restaurantSourceChannelLabelKey(conversation.channel_type), conversation.channel_type)}
                  {" · "}
                  {conversation.id}
                </p>
              ))}
            </div>
          </section>
        </div>
      )}
    </WorkspaceTabFrame>
  );
}
