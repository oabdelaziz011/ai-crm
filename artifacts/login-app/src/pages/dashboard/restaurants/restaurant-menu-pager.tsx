import { useTranslation } from "react-i18next";
import { ListPagination } from "@/components/ui/list-pagination";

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
  if (total <= RESTAURANT_MENU_PAGE_SIZE) return null;
  const from = (current - 1) * RESTAURANT_MENU_PAGE_SIZE + 1;
  const to = Math.min(current * RESTAURANT_MENU_PAGE_SIZE, total);

  return (
    <ListPagination
      className="pt-1"
      page={current}
      totalPages={totalPages}
      total={total}
      hideWhenEmpty
      summaryLabel={t("restaurantMenu.itemsShowing", { shown: `${from}–${to}`, total })}
      pageInfoLabel={t("pagination.pageInfo", { page: current, totalPages })}
      previousLabel={t("pagination.previous")}
      nextLabel={t("pagination.next")}
      onPrevious={() => onPageChange(current - 1)}
      onNext={() => onPageChange(current + 1)}
    />
  );
}
