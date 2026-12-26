import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { buildNumberedPageWindow } from "@/lib/sales-orders/sales-order-types";
import { cn } from "@/lib/utils";

export const RESTAURANT_MENU_PAGE_SIZE = 12;

export function restaurantMenuPageCount(total: number, pageSize = RESTAURANT_MENU_PAGE_SIZE): number {
  return Math.max(1, Math.ceil(total / pageSize));
}

export function restaurantMenuPageSlice<T>(items: T[], page: number, pageSize = RESTAURANT_MENU_PAGE_SIZE): T[] {
  const current = Math.min(Math.max(1, page), restaurantMenuPageCount(items.length, pageSize));
  const start = (current - 1) * pageSize;
  return items.slice(start, start + pageSize);
}

export function RestaurantMenuPager({
  page,
  total,
  onPageChange,
}: {
  page: number;
  total: number;
  onPageChange: (page: number) => void;
}) {
  const { t } = useTranslation("common");
  const totalPages = restaurantMenuPageCount(total);
  const current = Math.min(Math.max(1, page), totalPages);
  if (total <= 0) return null;
  const from = (current - 1) * RESTAURANT_MENU_PAGE_SIZE + 1;
  const to = Math.min(current * RESTAURANT_MENU_PAGE_SIZE, total);
  const windowPages = buildNumberedPageWindow(current, totalPages);

  return (
    <nav
      aria-label={t("pagination.navLabel")}
      className="flex min-w-0 flex-wrap items-center justify-between gap-3 pt-1"
    >
      <p className="text-xs text-muted-foreground">
        {t("restaurantMenu.itemsShowing", { shown: `${from}–${to}`, total })}
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-1 rounded-lg"
          disabled={current <= 1}
          onClick={() => onPageChange(current - 1)}
          aria-label={t("pagination.previousAria", { defaultValue: t("pagination.previous") })}
        >
          <ChevronLeft className="size-4 shrink-0 rtl:rotate-180" aria-hidden />
          <span>{t("pagination.previous")}</span>
        </Button>
        {windowPages.map((entry, index) =>
          entry === "ellipsis" ? (
            <span key={`ellipsis-${index}`} className="px-1 text-xs text-muted-foreground" aria-hidden>
              …
            </span>
          ) : (
            <Button
              key={entry}
              type="button"
              size="sm"
              variant={entry === current ? "default" : "outline"}
              className={cn("min-w-8 rounded-lg px-2 tabular-nums", entry === current ? "pointer-events-none" : "")}
              aria-current={entry === current ? "page" : undefined}
              onClick={() => onPageChange(entry)}
            >
              {entry}
            </Button>
          ),
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-1 rounded-lg"
          disabled={current >= totalPages}
          onClick={() => onPageChange(current + 1)}
          aria-label={t("pagination.nextAria", { defaultValue: t("pagination.next") })}
        >
          <span>{t("pagination.next")}</span>
          <ChevronRight className="size-4 shrink-0 rtl:rotate-180" aria-hidden />
        </Button>
      </div>
    </nav>
  );
}
