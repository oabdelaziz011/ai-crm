import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  formatRestaurantDateTime,
  readRestaurantKitchenQueue,
  RESTAURANT_KITCHEN_MANAGE,
  RESTAURANT_KITCHEN_VIEW,
  restaurantDisplayNumber,
  restaurantKitchenNextStatuses,
  restaurantOrderTypeLabelKey,
  restaurantSourceChannelLabelKey,
  type RestaurantKitchenTicket,
} from "@/lib/restaurants/restaurant-phase7";
import { playRestaurantKitchenRing } from "@/lib/restaurants/restaurant-kitchen-sound";
import { notifyRestaurantOrderStatus } from "@/lib/restaurants/restaurant-order-notify";
import {
  buildRestaurantKitchenTicketHtml,
  printRestaurantDocument,
  type RestaurantPaperSize,
} from "@/lib/restaurants/restaurant-print";
import {
  callRestaurantRpc,
  RestaurantBranchSelect,
  RestaurantPageHeader,
  RestaurantQueryError,
  useRestaurantBranches,
  useRestaurantOpsErrors,
  useRestaurantPageAccess,
  useRestaurantPageGate,
} from "./restaurant-ops-shared";
import { RestaurantPaperSelect } from "./restaurant-receipt-print";
import { RestaurantPageFrame, RestaurantStatusBadge, RestaurantSurface } from "./restaurant-ui";

const KITCHEN_KEY = "restaurant-kitchen";

function kitchenCloseActions(status: string, orderType: string): string[] {
  const next = restaurantKitchenNextStatuses(status, orderType);
  if (status !== "ready") return next;
  if (orderType === "delivery") return [];
  if (orderType === "dine_in") return next.filter((value) => value === "served");
  return next.filter((value) => value === "completed");
}

export function RestaurantKitchenPage() {
  const { t, i18n } = useTranslation("common");
  const queryClient = useQueryClient();
  const { showError } = useRestaurantOpsErrors();
  const access = useRestaurantPageAccess([RESTAURANT_KITCHEN_VIEW, RESTAURANT_KITCHEN_MANAGE]);
  const { companyId } = access;
  const canManage = access.can(RESTAURANT_KITCHEN_MANAGE);
  const ready = Boolean(companyId) && access.isReady && access.canView;
  const branchState = useRestaurantBranches(companyId, ready);
  const { branchId } = branchState;
  const [paper, setPaper] = useState<RestaurantPaperSize>("80mm");
  const seenTickets = useRef<Set<string> | null>(null);

  const queueQuery = useQuery({
    queryKey: [KITCHEN_KEY, companyId, branchId],
    enabled: ready && Boolean(branchId),
    refetchInterval: 10_000,
    queryFn: async () =>
      readRestaurantKitchenQueue(await callRestaurantRpc("restaurant_kitchen_queue", { p_branch_id: branchId })),
  });

  const transition = useMutation({
    mutationFn: (input: { ticketId: string; status: string; orderId: string }) =>
      callRestaurantRpc("restaurant_kitchen_transition", { p_ticket_id: input.ticketId, p_status: input.status }),
    onSuccess: (_data, input) => { void notifyRestaurantOrderStatus(input.orderId); },
    onError: (error: Error) => showError(t("restaurantKitchen.updateFailed"), error),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [KITCHEN_KEY, companyId] }),
  });

  useEffect(() => {
    const tickets = queueQuery.data ?? [];
    const ids = new Set(tickets.map((ticket) => ticket.ticket_id));
    if (seenTickets.current) {
      const arrived = tickets.some((ticket) => ticket.status === "new" && !seenTickets.current!.has(ticket.ticket_id));
      if (arrived) playRestaurantKitchenRing();
    }
    seenTickets.current = ids;
  }, [queueQuery.data]);

  const gate = useRestaurantPageGate(access);
  if (gate) return <RestaurantPageFrame>{gate}</RestaurantPageFrame>;

  const printTicket = (ticket: RestaurantKitchenTicket) =>
    printRestaurantDocument(buildRestaurantKitchenTicketHtml(ticket, { t, locale: i18n.language, paper }));
  const tickets = queueQuery.data ?? [];
  const label = (key: string | null, fallback: string) => (key ? t(key) : fallback);
  const actionLabel = (status: string, orderType: string) => {
    if (status === "completed" && orderType !== "dine_in") return t("restaurantKitchen.actions.handedOver");
    return t(`restaurantKitchen.actions.${status}`);
  };

  return (
    <RestaurantPageFrame>
      <RestaurantPageHeader title={t("restaurantKitchen.title")} subtitle={t("restaurantKitchen.subtitle")} />
      <p className="text-sm text-muted-foreground">{t("restaurantKitchen.controlHint")}</p>
      <div className="flex flex-wrap items-end gap-3">
        <RestaurantBranchSelect id="restaurant-kitchen-branch" state={branchState} />
        <RestaurantPaperSelect value={paper} onChange={setPaper} />
      </div>
      <RestaurantQueryError error={queueQuery.error} />
      {queueQuery.isSuccess && tickets.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("restaurantKitchen.empty")}</p>
      ) : null}
      <div className="grid items-start gap-4 xl:grid-cols-3">
        {(["new", "preparing", "ready"] as const).map((column) => (
          <RestaurantSurface key={column} className="grid min-h-40 content-start gap-3 p-3">
            <h2 className="text-sm font-semibold">{t(`restaurantKitchen.statuses.${column}`)}</h2>
            {tickets.filter((ticket) => ticket.status === column).map((ticket) => (
              <article
                key={ticket.ticket_id}
                className={`grid gap-3 rounded-xl border bg-background p-4 md:grid-cols-[minmax(0,1fr)_auto] md:items-start ${ticket.overdue ? "border-destructive bg-destructive/10" : "border-border/60"}`}
              >
                <div className="grid gap-2">
                  <div className="flex flex-wrap items-center gap-3">
                    <p className="text-2xl font-semibold tracking-tight">
                      {restaurantDisplayNumber(ticket.display_number, ticket.order_number)}
                    </p>
                    <RestaurantStatusBadge status={ticket.status} label={t(`restaurantKitchen.statuses.${ticket.status}`)} />
                    <p className="text-sm text-muted-foreground">
                      {label(restaurantOrderTypeLabelKey(ticket.order_type), ticket.order_type)}
                      {ticket.table_name ? ` · ${t("restaurantPrint.table", { name: ticket.table_name })}` : ""}
                      {" · "}
                      {label(restaurantSourceChannelLabelKey(ticket.source_channel), ticket.source_channel)}
                    </p>
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {formatRestaurantDateTime(ticket.created_at, i18n.language)}
                    {" · "}
                    {t("restaurantKitchen.age", { minutes: ticket.age_minutes })}
                  </p>
                  {ticket.overdue ? (
                    <p className="text-sm font-semibold text-destructive">
                      {t("restaurantKitchen.overdue", { minutes: ticket.target_minutes })}
                    </p>
                  ) : null}
                  <ul className="grid gap-1 text-sm">
                    {ticket.items.map((item) => (
                      <li key={item.order_item_id}>
                        <p className="font-medium">{item.quantity} × {item.product_name}</p>
                        {item.variant?.name ? <p>{item.variant.name}</p> : null}
                        {item.modifiers?.length ? <p>{item.modifiers.map((modifier) => modifier?.name).join(", ")}</p> : null}
                        {item.special_instructions ? <p className="font-medium">{item.special_instructions}</p> : null}
                        {item.item_notes ? <p>{item.item_notes}</p> : null}
                      </li>
                    ))}
                  </ul>
                  {ticket.status === "ready" && ticket.order_type === "delivery" ? (
                    <p className="text-sm text-muted-foreground">{t("restaurantKitchen.deliveryReadyHint")}</p>
                  ) : null}
                </div>
                <div className="flex flex-wrap gap-2 md:flex-col">
                  {canManage
                    ? kitchenCloseActions(ticket.status, ticket.order_type).map((status) => (
                        <Button
                          key={status}
                          type="button"
                          className="min-h-11"
                          disabled={transition.isPending}
                          onClick={() => transition.mutate({ ticketId: ticket.ticket_id, status, orderId: ticket.order_id })}
                        >
                          {actionLabel(status, ticket.order_type)}
                        </Button>
                      ))
                    : null}
                  <Button type="button" variant="outline" className="min-h-11" onClick={() => printTicket(ticket)}>
                    {t("restaurantKitchen.print")}
                  </Button>
                </div>
              </article>
            ))}
          </RestaurantSurface>
        ))}
      </div>
    </RestaurantPageFrame>
  );
}

export default RestaurantKitchenPage;
