import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Loader2 } from "lucide-react";
import { WorkspaceTabFrame } from "@/components/customer-workspace/workspace-tab-frame";
import { DashboardErrorBanner } from "@/components/dashboard/ui";
import { callRestaurantRpc } from "@/pages/dashboard/restaurants/restaurant-ops-shared";
import { formatRestaurantAmount, formatRestaurantDateTime, restaurantDisplayNumber } from "@/lib/restaurants/restaurant-phase7";

type RestaurantCustomerOrder = {
  id: string;
  order_number: string;
  display_number: number | null;
  order_type: string;
  status: string;
  kitchen_status: string;
  payment_status: string;
  total: number | string;
  currency: string;
  created_at: string;
  cashier_name: string;
  driver_name: string;
};

export function WorkspaceRestaurantOrdersTab({ customerId }: { customerId: string }) {
  const { t, i18n } = useTranslation("common");
  const query = useQuery({
    queryKey: ["customer-restaurant-orders", customerId],
    enabled: Boolean(customerId),
    queryFn: async () => {
      const data = await callRestaurantRpc("restaurant_customer_orders", { p_customer_id: customerId });
      return Array.isArray(data) ? data as RestaurantCustomerOrder[] : [];
    },
  });

  return (
    <WorkspaceTabFrame
      title={t("dashboard.customerWorkspace.tabs.restaurantOrders")}
      subtitle={t("dashboard.customerWorkspace.restaurantOrders.subtitle")}
    >
      {query.isLoading ? (
        <div className="flex justify-center py-10">
          <Loader2 className="size-6 animate-spin text-muted-foreground" />
        </div>
      ) : query.error ? (
        <DashboardErrorBanner message={query.error.message} />
      ) : (query.data ?? []).length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("dashboard.customerWorkspace.restaurantOrders.empty")}</p>
      ) : (
        <div className="grid gap-3">
          {(query.data ?? []).map((order) => (
            <article key={order.id} className="grid gap-1 rounded-xl border border-border/60 p-3 text-sm">
              <p className="font-semibold">{restaurantDisplayNumber(order.display_number, order.order_number)}</p>
              <p>{formatRestaurantDateTime(order.created_at, i18n.language)} · {formatRestaurantAmount(order.total, order.currency)}</p>
              <p>{t("dashboard.customerWorkspace.restaurantOrders.cashier")}: {order.cashier_name || "—"}</p>
              <p>{t("dashboard.customerWorkspace.restaurantOrders.driver")}: {order.driver_name || "—"}</p>
              <p className="text-muted-foreground">{order.status} · {order.kitchen_status}</p>
            </article>
          ))}
        </div>
      )}
    </WorkspaceTabFrame>
  );
}
