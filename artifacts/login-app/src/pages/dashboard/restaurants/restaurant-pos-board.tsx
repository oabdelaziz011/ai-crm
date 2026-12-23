import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  formatRestaurantAmount,
  formatRestaurantDateTime,
  RESTAURANT_ORDER_TYPES,
  restaurantDisplayNumber,
  type RestaurantOrderType,
} from "@/lib/restaurants/restaurant-phase7";
import { restaurantOrderStatusLabelKey } from "@/lib/restaurants/restaurant-ordering";
import { MenuCardImage } from "./restaurant-menu-card";
import { RESTAURANT_SELECT_CLASS } from "./restaurant-ops-shared";
import { RestaurantStatusBadge } from "./restaurant-ui";

export const POS_BOARD_PAGE_SIZE = 4;

export type PosBoardItem = {
  name: string;
  quantity: number;
  size: string;
  extras: string[];
  imageUrl: string | null;
};

export type PosBoardOrder = {
  id: string;
  orderNumber: string;
  displayNumber: number | null;
  orderType: RestaurantOrderType;
  status: string;
  total: number | string;
  currency: string;
  createdAt: string;
  guestName: string;
  guestPhone: string;
  tableName: string;
  items: PosBoardItem[];
};

export type PosBoardDraft = {
  id: string;
  n: number;
  orderType: RestaurantOrderType;
  guestName: string;
  guestPhone: string;
  tableName: string;
  total: number | string | null;
  currency: string;
  items: PosBoardItem[];
};

const TYPE_TONE: Record<RestaurantOrderType, string> = {
  dine_in: "bg-amber-500 text-white",
  takeaway: "bg-sky-600 text-white",
  delivery: "bg-violet-600 text-white",
};

function typeLabel(t: (key: string) => string, orderType: string) {
  if (orderType === "dine_in" || orderType === "takeaway" || orderType === "delivery") {
    return t(`restaurantPos.orderTypes.${orderType}`);
  }
  return orderType;
}

function statusLabel(t: (key: string) => string, status: string) {
  const key = restaurantOrderStatusLabelKey(status);
  return key ? t(key) : status;
}

function PhotoStrip({ items }: { items: PosBoardItem[] }) {
  const shown = items.slice(0, 4);
  if (shown.length === 0) {
    return <div className="size-16 shrink-0 rounded-xl bg-muted" />;
  }
  return (
    <div className="flex shrink-0 items-center">
      {shown.map((item, index) => (
        <div
          key={`${item.name}-${index}`}
          className="relative size-16 overflow-hidden rounded-xl border-2 border-background bg-muted shadow-sm"
          style={{ marginInlineStart: index === 0 ? 0 : -12 }}
        >
          <MenuCardImage src={item.imageUrl} alt={item.name} />
        </div>
      ))}
    </div>
  );
}

function ItemDetails({ items, empty }: { items: PosBoardItem[]; empty: string }) {
  const { t } = useTranslation("common");
  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">{empty}</p>;
  }
  return (
    <ul className="grid gap-2">
      {items.map((item, index) => (
        <li key={`${item.name}-${index}`} className="rounded-xl border border-border/60 bg-muted/30 px-3 py-2">
          <p className="text-sm font-medium">{item.quantity} × {item.name}</p>
          {item.size ? (
            <p className="mt-1 text-sm text-muted-foreground">{t("restaurantPos.sizeLabel", { name: item.size })}</p>
          ) : null}
          {item.extras.length > 0 ? (
            <p className="mt-1 text-sm text-muted-foreground">{t("restaurantPos.extrasLabel", { names: item.extras.join("، ") })}</p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function TableLine({ orderType, tableName }: { orderType: RestaurantOrderType; tableName: string }) {
  const { t } = useTranslation("common");
  if (orderType !== "dine_in") return null;
  return (
    <p className="text-sm font-medium text-amber-800">
      {tableName ? t("restaurantPos.tableNamed", { name: tableName }) : t("restaurantPos.tableMissing")}
    </p>
  );
}

export function RestaurantPosBoard({
  drafts,
  orders,
  typeFilter,
  statusFilter,
  page,
  loading,
  discarding,
  onTypeFilter,
  onStatusFilter,
  onPage,
  onOpenDraft,
  onDiscardDraft,
}: {
  drafts: PosBoardDraft[];
  orders: PosBoardOrder[];
  typeFilter: string;
  statusFilter: string;
  page: number;
  loading: boolean;
  discarding: boolean;
  onTypeFilter: (value: string) => void;
  onStatusFilter: (value: string) => void;
  onPage: (page: number) => void;
  onOpenDraft: (id: string) => void;
  onDiscardDraft: (id: string) => void;
}) {
  const { t, i18n } = useTranslation("common");
  const filteredDrafts = drafts.filter((draft) => {
    if (typeFilter !== "all" && draft.orderType !== typeFilter) return false;
    if (statusFilter !== "all" && statusFilter !== "draft") return false;
    return true;
  });
  const filteredOrders = orders.filter((order) => {
    if (typeFilter !== "all" && order.orderType !== typeFilter) return false;
    if (statusFilter !== "all" && statusFilter !== "draft" && order.status !== statusFilter) return false;
    if (statusFilter === "draft") return false;
    return true;
  });
  const pageCount = Math.max(1, Math.ceil(filteredOrders.length / POS_BOARD_PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const start = (safePage - 1) * POS_BOARD_PAGE_SIZE;
  const pageOrders = filteredOrders.slice(start, start + POS_BOARD_PAGE_SIZE);
  const from = filteredOrders.length === 0 ? 0 : start + 1;
  const to = Math.min(start + POS_BOARD_PAGE_SIZE, filteredOrders.length);
  const statuses = ["pending", "confirmed", "preparing", "ready", "out_for_delivery", "completed", "cancelled"];

  return (
    <div className="grid gap-5">
      <div className="grid gap-3 md:grid-cols-2">
        <div className="grid gap-1">
          <Label htmlFor="restaurant-pos-type-filter">{t("restaurantPos.orderType")}</Label>
          <select
            id="restaurant-pos-type-filter"
            className={RESTAURANT_SELECT_CLASS}
            value={typeFilter}
            onChange={(event) => onTypeFilter(event.target.value)}
          >
            <option value="all">{t("restaurantPos.filterAll")}</option>
            {RESTAURANT_ORDER_TYPES.map((type) => (
              <option key={type} value={type}>{t(`restaurantPos.orderTypes.${type}`)}</option>
            ))}
          </select>
        </div>
        <div className="grid gap-1">
          <Label htmlFor="restaurant-pos-status-filter">{t("restaurantOrders.orderStatus")}</Label>
          <select
            id="restaurant-pos-status-filter"
            className={RESTAURANT_SELECT_CLASS}
            value={statusFilter}
            onChange={(event) => onStatusFilter(event.target.value)}
          >
            <option value="all">{t("restaurantPos.filterAll")}</option>
            <option value="draft">{t("restaurantPos.draftStatus")}</option>
            {statuses.map((status) => (
              <option key={status} value={status}>{statusLabel(t, status)}</option>
            ))}
          </select>
        </div>
      </div>

      <section className="grid gap-3">
        <h2 className="text-sm font-medium text-muted-foreground">{t("restaurantPos.savedDrafts")}</h2>
        {filteredDrafts.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("restaurantPos.draftsEmpty")}</p>
        ) : filteredDrafts.map((draft) => (
          <article
            key={draft.id}
            className="grid w-full min-w-0 cursor-pointer gap-3 rounded-2xl border border-border/70 bg-background px-4 py-3 text-start shadow-sm transition hover:border-primary/40 md:grid-cols-[auto_auto_minmax(0,1fr)_auto]"
            onClick={() => onOpenDraft(draft.id)}
          >
            <span className={`inline-flex min-w-24 justify-center self-start rounded-full px-3 py-1 text-sm font-semibold ${TYPE_TONE[draft.orderType]}`}>
              {typeLabel(t, draft.orderType)}
            </span>
            <PhotoStrip items={draft.items} />
            <div className="grid min-w-0 gap-2">
              <p className="font-semibold">{t("restaurantPos.draftTab", { n: draft.n })}</p>
              <TableLine orderType={draft.orderType} tableName={draft.tableName} />
              <ItemDetails items={draft.items} empty={t("restaurantPos.cartEmpty")} />
              <p className="text-sm text-muted-foreground">
                {[draft.guestName, draft.guestPhone].filter(Boolean).join(" · ") || t("restaurantPos.draftStatus")}
              </p>
            </div>
            <div className="grid justify-items-end gap-2 self-start">
              <RestaurantStatusBadge status="pending" label={t("restaurantPos.draftStatus")} />
              <span className="text-sm font-semibold">
                {draft.total == null ? "—" : formatRestaurantAmount(draft.total, draft.currency)}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={discarding}
                onClick={(event) => {
                  event.stopPropagation();
                  onDiscardDraft(draft.id);
                }}
              >
                {t("restaurantPos.discard")}
              </Button>
            </div>
          </article>
        ))}
      </section>

      <section className="grid gap-3">
        <h2 className="text-sm font-medium text-muted-foreground">{t("restaurantPos.ordersBoard")}</h2>
        {loading ? <p className="text-sm text-muted-foreground">{t("restaurantOrders.loading")}</p> : null}
        {!loading && pageOrders.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("restaurantPos.ordersEmpty")}</p>
        ) : pageOrders.map((order) => (
          <article
            key={order.id}
            className="grid w-full min-w-0 gap-3 rounded-2xl border border-border/70 bg-background px-4 py-3 shadow-sm md:grid-cols-[auto_auto_minmax(0,1fr)_auto]"
          >
            <span className={`inline-flex min-w-24 justify-center self-start rounded-full px-3 py-1 text-sm font-semibold ${TYPE_TONE[order.orderType] ?? TYPE_TONE.takeaway}`}>
              {typeLabel(t, order.orderType)}
            </span>
            <PhotoStrip items={order.items} />
            <div className="grid min-w-0 gap-2">
              <p className="font-semibold">
                {t("restaurantOrders.orderNumber", { number: restaurantDisplayNumber(order.displayNumber, order.orderNumber) })}
              </p>
              <TableLine orderType={order.orderType} tableName={order.tableName} />
              <ItemDetails items={order.items} empty={t("restaurantOrders.itemsEmpty")} />
              <p className="text-sm text-muted-foreground">
                {[order.guestName, order.guestPhone, formatRestaurantDateTime(order.createdAt, i18n.language)].filter(Boolean).join(" · ")}
              </p>
            </div>
            <div className="grid justify-items-end gap-1 self-start">
              <RestaurantStatusBadge status={order.status} label={statusLabel(t, order.status)} />
              <span className="text-sm font-semibold">{formatRestaurantAmount(order.total, order.currency)}</span>
            </div>
          </article>
        ))}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <p className="text-sm text-muted-foreground">
            {t("restaurantPos.pageCount", { from, to, total: filteredOrders.length })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" disabled={safePage <= 1} onClick={() => onPage(safePage - 1)}>
              {t("restaurantPos.prevPage")}
            </Button>
            {Array.from({ length: pageCount }, (_, index) => index + 1).map((pageNumber) => (
              <Button
                key={pageNumber}
                type="button"
                size="sm"
                variant={pageNumber === safePage ? "default" : "outline"}
                onClick={() => onPage(pageNumber)}
              >
                {pageNumber}
              </Button>
            ))}
            <Button type="button" variant="outline" size="sm" disabled={safePage >= pageCount} onClick={() => onPage(safePage + 1)}>
              {t("restaurantPos.nextPage")}
            </Button>
          </div>
        </div>
      </section>
    </div>
  );
}
