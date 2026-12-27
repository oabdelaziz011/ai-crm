import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  formatRestaurantDateTime,
  paginateRestaurantKitchenTickets,
  readRestaurantKitchenQueue,
  RESTAURANT_KITCHEN_MANAGE,
  RESTAURANT_KITCHEN_VIEW,
  restaurantDisplayNumber,
  restaurantKitchenColumn,
  restaurantKitchenNextStatuses,
  restaurantKitchenShouldRing,
  restaurantOrderTypeLabelKey,
  restaurantSourceChannelLabelKey,
  type RestaurantKitchenTicket,
} from "@/lib/restaurants/restaurant-phase7";
import { playRestaurantKitchenRing } from "@/lib/restaurants/restaurant-kitchen-sound";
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
  useRestaurantLiveSession,
  useRestaurantOpsErrors,
  useRestaurantPageAccess,
  useRestaurantPageGate,
} from "./restaurant-ops-shared";
import { RestaurantPaperSelect } from "./restaurant-receipt-print";
import { RestaurantPageFrame, RestaurantStatusBadge, RestaurantSurface } from "./restaurant-ui";

const KITCHEN_KEY = "restaurant-kitchen";
const KITCHEN_COLUMNS = ["new", "preparing", "ready", "out_for_delivery"] as const;

function kitchenCloseActions(status: string, orderType: string): string[] {
  const next = restaurantKitchenNextStatuses(status, orderType);
  if (status === "out_for_delivery") return next.filter((value) => value === "completed");
  if (status !== "ready") return next;
  if (orderType === "delivery") return next.filter((value) => value === "out_for_delivery");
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
  const [page, setPage] = useState(1);
  const seenTickets = useRef<Set<string> | null>(null);
  useRestaurantLiveSession(ready && Boolean(branchId));

  const queueQuery = useQuery({
    queryKey: [KITCHEN_KEY, companyId, branchId],
    enabled: ready && Boolean(branchId),
    refetchInterval: 10_000,
    refetchIntervalInBackground: true,
    refetchOnWindowFocus: true,
    refetchOnMount: "always",
    queryFn: async () =>
      readRestaurantKitchenQueue(await callRestaurantRpc("restaurant_kitchen_queue", { p_branch_id: branchId })),
  });

  const transition = useMutation({
    mutationFn: (input: { ticketId: string; status: string; orderId: string }) =>
      callRestaurantRpc("restaurant_kitchen_transition", { p_ticket_id: input.ticketId, p_status: input.status }),
    onError: (error: Error) => showError(t("restaurantKitchen.updateFailed"), error),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [KITCHEN_KEY, companyId] }),
  });
  const reject = useMutation({
    mutationFn: (input: { ticketId: string; orderId: string }) =>
      callRestaurantRpc("restaurant_kitchen_reject", { p_ticket_id: input.ticketId }),
    onError: (error: Error) => showError(t("restaurantKitchen.updateFailed"), error),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [KITCHEN_KEY, companyId] }),
  });

  useEffect(() => {
    seenTickets.current = null;
    setPage(1);
  }, [branchId]);

  useEffect(() => {
    if (!queueQuery.isSuccess || queueQuery.data === undefined) return;
    const tickets = queueQuery.data;
    const ids = new Set(tickets.map((ticket) => ticket.ticket_id));
    if (restaurantKitchenShouldRing(seenTickets.current, tickets)) {
      playRestaurantKitchenRing();
      setPage(1);
    }
    seenTickets.current = ids;
  }, [queueQuery.data, queueQuery.isSuccess]);

  const gate = useRestaurantPageGate(access);
  if (gate) return <RestaurantPageFrame>{gate}</RestaurantPageFrame>;

  const printTicket = (ticket: RestaurantKitchenTicket) =>
    printRestaurantDocument(buildRestaurantKitchenTicketHtml(ticket, { t, locale: i18n.language, paper }));
  const tickets = queueQuery.data ?? [];
  const paged = paginateRestaurantKitchenTickets(tickets, page);
  const pageTickets = paged.tickets;
  const label = (key: string | null, fallback: string) => (key ? t(key) : fallback);
  const actionLabel = (status: string, orderType: string, ticketStatus: string) => {
    if (status === "preparing" && ticketStatus === "new") return t("restaurantKitchen.actions.accept");
    if (status === "completed" && orderType === "delivery") return t("restaurantKitchen.actions.delivered");
    if (status === "completed" && orderType === "dine_in") return t("restaurantKitchen.actions.handedOver");
    if (status === "completed" && orderType !== "dine_in") return t("restaurantKitchen.actions.handedOver");
    return t(`restaurantKitchen.actions.${status}`);
  };

  return (
    <RestaurantPageFrame className="h-full min-h-0 overflow-y-auto px-6 py-6 md:px-10 md:py-8">
      <RestaurantPageHeader title={t("restaurantKitchen.title")} subtitle={t("restaurantKitchen.subtitle")} />
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-2xl border border-border/60 bg-card p-4">
        <div className="flex flex-wrap items-end gap-3">
          <RestaurantBranchSelect id="restaurant-kitchen-branch" state={branchState} />
          <RestaurantPaperSelect value={paper} onChange={setPaper} />
        </div>
        <p className="max-w-xl text-sm text-muted-foreground">{t("restaurantKitchen.controlHint")}</p>
      </div>
      <RestaurantQueryError error={queueQuery.error} />
      {queueQuery.isSuccess && tickets.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("restaurantKitchen.empty")}</p>
      ) : null}
      <div className="grid items-start gap-4 xl:grid-cols-4">
        {KITCHEN_COLUMNS.map((column) => {
          const columnTickets = pageTickets.filter((ticket) => restaurantKitchenColumn(ticket) === column);
          const columnTotal = tickets.filter((ticket) => restaurantKitchenColumn(ticket) === column).length;
          return (
            <RestaurantSurface key={column} className="grid min-h-52 content-start gap-3 p-3">
              <div className="flex items-center justify-between gap-2 px-1">
                <h2 className="text-sm font-semibold">{t(`restaurantKitchen.statuses.${column}`)}</h2>
                <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">{columnTotal}</span>
              </div>
              {columnTickets.length === 0 ? (
                <p className="px-1 text-sm text-muted-foreground">{t("restaurantKitchen.columnEmpty")}</p>
              ) : null}
              {columnTickets.map((ticket) => (
                <article
                  key={ticket.ticket_id}
                  className={`grid gap-3 rounded-2xl border bg-background p-4 ${ticket.overdue ? "border-destructive bg-destructive/10" : "border-border/60"}`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-2xl font-semibold tracking-tight">
                        {restaurantDisplayNumber(ticket.display_number, ticket.order_number, ticket.display_date)}
                      </p>
                      <p className="mt-1 text-sm text-muted-foreground">
                        {label(restaurantOrderTypeLabelKey(ticket.order_type), ticket.order_type)}
                        {ticket.table_name ? ` · ${t("restaurantPrint.table", { name: ticket.table_name })}` : ""}
                        {" · "}
                        {label(restaurantSourceChannelLabelKey(ticket.source_channel), ticket.source_channel)}
                      </p>
                    </div>
                    <RestaurantStatusBadge status={ticket.status} label={t(`restaurantKitchen.statuses.${ticket.status}`)} />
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
                  <ul className="grid gap-2 text-sm">
                    {ticket.items.map((item) => (
                      <li key={item.order_item_id} className="rounded-xl bg-muted/40 px-3 py-2">
                        <p className="font-medium">{item.quantity} × {item.product_name}</p>
                        {item.variant?.name ? <p>{item.variant.name}</p> : null}
                        {item.modifiers?.length ? <p>{item.modifiers.map((modifier) => modifier?.name).join(", ")}</p> : null}
                        {item.special_instructions ? <p className="font-medium">{item.special_instructions}</p> : null}
                        {item.item_notes ? <p>{item.item_notes}</p> : null}
                      </li>
                    ))}
                  </ul>
                  {column === "ready" && ticket.order_type === "delivery" ? (
                    <p className="text-sm text-muted-foreground">{t("restaurantKitchen.deliveryReadyHint")}</p>
                  ) : null}
                  {column === "out_for_delivery" ? (
                    <p className="text-sm text-muted-foreground">{t("restaurantKitchen.outForDeliveryHint")}</p>
                  ) : null}
                  <div className="flex flex-wrap gap-2">
                    {canManage
                      ? kitchenCloseActions(column === "out_for_delivery" ? "out_for_delivery" : ticket.status, ticket.order_type).map((status) => (
                          <Button
                            key={status}
                            type="button"
                            className="min-h-11 flex-1"
                            disabled={transition.isPending || reject.isPending || (status === "out_for_delivery" && !["assigned", "picked_up", "out_for_delivery"].includes(ticket.delivery_status ?? ""))}
                            onClick={() => transition.mutate({ ticketId: ticket.ticket_id, status, orderId: ticket.order_id })}
                          >
                            {actionLabel(status, ticket.order_type, ticket.status)}
                          </Button>
                        ))
                      : null}
                    {canManage && (ticket.status === "new" || ticket.status === "preparing") ? (
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11"
                        disabled={transition.isPending || reject.isPending}
                        onClick={() => reject.mutate({ ticketId: ticket.ticket_id, orderId: ticket.order_id })}
                      >
                        {t("restaurantKitchen.actions.reject")}
                      </Button>
                    ) : null}
                    <Button type="button" variant="outline" className="min-h-11" onClick={() => printTicket(ticket)}>
                      {t("restaurantKitchen.print")}
                    </Button>
                  </div>
                </article>
              ))}
            </RestaurantSurface>
          );
        })}
      </div>
      {tickets.length > 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <p className="text-sm text-muted-foreground">
            {t("restaurantKitchen.pageCount", { from: paged.from, to: paged.to, total: tickets.length })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" disabled={paged.safePage <= 1} onClick={() => setPage(paged.safePage - 1)}>
              {t("restaurantKitchen.prevPage")}
            </Button>
            {Array.from({ length: paged.pageCount }, (_, index) => index + 1).map((pageNumber) => (
              <Button
                key={pageNumber}
                type="button"
                size="sm"
                variant={pageNumber === paged.safePage ? "default" : "outline"}
                onClick={() => setPage(pageNumber)}
              >
                {pageNumber}
              </Button>
            ))}
            <Button type="button" variant="outline" size="sm" disabled={paged.safePage >= paged.pageCount} onClick={() => setPage(paged.safePage + 1)}>
              {t("restaurantKitchen.nextPage")}
            </Button>
          </div>
        </div>
      ) : null}
    </RestaurantPageFrame>
  );
}

export default RestaurantKitchenPage;
