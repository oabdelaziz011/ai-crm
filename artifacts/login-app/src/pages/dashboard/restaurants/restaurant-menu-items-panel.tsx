import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Search } from "lucide-react";
import { EnterpriseEmptyState } from "@/components/enterprise";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import type { RestaurantMenuCategoryRow, RestaurantMenuItem } from "@/lib/restaurants/restaurant-menu";
import { OfferPriceText } from "@/components/products/product-offer-fields";
import { catalogOfferOriginalPrice, catalogOfferSellingPrice } from "@workspace/product-platform";
import { MENU_ITEM_GRID_CLASS, menuPublicationCardClass } from "./restaurant-menu-card";
import { RestaurantMenuPager, restaurantMenuPageSlice } from "./restaurant-menu-pager";
import {
  loadRestaurantMenuExtras,
  loadRestaurantMenuSizes,
  RestaurantMenuExtras,
  RestaurantMenuSizeCarousel,
  RestaurantMenuSizePrices,
  saveMissingRestaurantMenuSizePhotos,
  type RestaurantMenuSizeSlide,
} from "./restaurant-menu-size-carousel";

const SELECT_CLASS =
  "h-9 min-w-0 rounded-md border border-border/80 bg-background px-3 text-sm text-start";

const ITEM_GRID_CLASS = MENU_ITEM_GRID_CLASS;

type SortKey = "menu" | "name-asc" | "name-desc" | "price-asc" | "price-desc";

export function RestaurantMenuItemsPanel({
  companyId,
  items,
  categories,
  loading,
  canEdit,
  categoryFilter,
  onCategoryFilterChange,
  onEditItem,
  onDeleteItem,
}: {
  companyId: string;
  items: RestaurantMenuItem[];
  categories: RestaurantMenuCategoryRow[];
  loading: boolean;
  canEdit: boolean;
  categoryFilter: string;
  onCategoryFilterChange: (value: string) => void;
  onEditItem?: (id: string) => void;
  onDeleteItem?: (item: RestaurantMenuItem) => void;
}) {
  const { t, i18n } = useTranslation("common");
  const [search, setSearch] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("menu");
  const [page, setPage] = useState(1);

  const publishedItems = useMemo(() => items.filter((item) => item.isPublished), [items]);
  const unpublishedItems = useMemo(() => items.filter((item) => !item.isPublished), [items]);
  const sizesQuery = useQuery({
    queryKey: ["restaurant-menu", companyId, "sizes"],
    enabled: Boolean(companyId),
    queryFn: () => loadRestaurantMenuSizes(companyId),
    refetchOnMount: "always",
  });
  const sizesByItem = sizesQuery.data ?? {};
  const extrasQuery = useQuery({
    queryKey: ["restaurant-menu", companyId, "extras"],
    enabled: Boolean(companyId),
    queryFn: () => loadRestaurantMenuExtras(companyId),
    refetchOnMount: "always",
  });
  const extrasByItem = extrasQuery.data ?? {};

  const sizePhotoAttemptRef = useRef("");
  const sizePhotoSignature = items.flatMap((item) => (
    (sizesByItem[item.id] ?? []).map((size) => `${item.id}:${size.id}:${size.imageUrl ?? ""}`)
  )).join("|");

  useEffect(() => {
    if (!canEdit || !companyId || sizesQuery.isPending || !sizePhotoSignature) return;
    if (sizePhotoAttemptRef.current === sizePhotoSignature) return;
    sizePhotoAttemptRef.current = sizePhotoSignature;
    let active = true;
    void (async () => {
      try {
        const saved = await saveMissingRestaurantMenuSizePhotos({
          companyId,
          items,
          categories,
          sizesByItem,
        });
        if (active && saved) await sizesQuery.refetch();
      } catch {
        // Keep the current card photo and try again on the next visit.
      }
    })();
    return () => {
      active = false;
    };
  }, [canEdit, categories, companyId, items, sizePhotoSignature, sizesByItem, sizesQuery.isPending, sizesQuery.refetch]);
  const filtersActive = search.trim() !== "" || categoryFilter !== "all" || sortKey !== "menu";
  const showUncategorized = items.some((item) => !item.categoryId) || categoryFilter === "none";
  const visibleCategories = categories.filter((category) => (
    items.some((item) => item.categoryId === category.id) || categoryFilter === category.id
  ));

  const visibleItems = useMemo(() => {
    const query = search.trim().toLocaleLowerCase(i18n.language);
    const filtered = items.filter((item) => {
      if (query && !item.name.toLocaleLowerCase(i18n.language).includes(query)) return false;
      if (categoryFilter === "none" && item.categoryId) return false;
      if (categoryFilter !== "all" && categoryFilter !== "none" && item.categoryId !== categoryFilter) return false;
      return true;
    });
    const sorted = [...filtered].sort((left, right) => {
      if (sortKey === "name-asc") return left.name.localeCompare(right.name, i18n.language);
      if (sortKey === "name-desc") return right.name.localeCompare(left.name, i18n.language);
      if (sortKey === "price-asc") return left.basePrice - right.basePrice;
      if (sortKey === "price-desc") return right.basePrice - left.basePrice;
      return left.sortOrder - right.sortOrder;
    });
    const ordered: RestaurantMenuItem[] = [];
    for (const category of categories) {
      ordered.push(...sorted.filter((item) => item.categoryId === category.id));
    }
    ordered.push(...sorted.filter((item) => !item.categoryId || !categories.some((category) => category.id === item.categoryId)));
    return ordered;
  }, [categories, categoryFilter, i18n.language, items, search, sortKey]);

  useEffect(() => {
    setPage(1);
  }, [categoryFilter, search, sortKey]);

  const pagedItems = restaurantMenuPageSlice(visibleItems, page);

  const groupedItems = useMemo(() => {
    const groups: Array<{ id: string; name: string; items: RestaurantMenuItem[] }> = [];
    for (const category of categories) {
      const categoryItems = pagedItems.filter((item) => item.categoryId === category.id);
      if (categoryItems.length > 0) groups.push({ id: category.id, name: category.name, items: categoryItems });
    }
    const uncategorized = pagedItems.filter((item) => !item.categoryId || !categories.some((category) => category.id === item.categoryId));
    if (uncategorized.length > 0) {
      groups.push({ id: "none", name: t("restaurantMenu.noCategory"), items: uncategorized });
    }
    return groups;
  }, [categories, pagedItems, t]);

  const clearFilters = () => {
    setSearch("");
    onCategoryFilterChange("all");
    setSortKey("menu");
    setPage(1);
  };

  return (
    <div className="grid min-w-0 gap-3">
      <dl className="flex flex-wrap items-center gap-x-6 gap-y-2 border-y border-border/70 py-2">
        <Stat label={t("restaurantMenu.itemsSummary.published")} value={loading ? null : publishedItems.length} />
        <Stat label={t("restaurantMenu.itemsSummary.unpublished")} value={loading ? null : unpublishedItems.length} />
      </dl>

      <div className="min-w-0">
        <div
          className="flex min-w-0 flex-wrap gap-2 pb-1"
          role="tablist"
          aria-label={t("restaurantMenu.itemsCategoriesNav")}
        >
          <CategoryChip
            selected={categoryFilter === "all"}
            label={t("restaurantMenu.allItems")}
            onClick={() => onCategoryFilterChange("all")}
          />
          {showUncategorized ? (
            <CategoryChip
              selected={categoryFilter === "none"}
              label={t("restaurantMenu.noCategory")}
              onClick={() => onCategoryFilterChange("none")}
            />
          ) : null}
          {visibleCategories.map((category) => (
            <CategoryChip
              key={category.id}
              selected={categoryFilter === category.id}
              label={category.name}
              onClick={() => onCategoryFilterChange(category.id)}
            />
          ))}
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-2 lg:flex-row lg:items-center">
        <label className="relative min-w-0 flex-1">
          <span className="sr-only">{t("restaurantMenu.itemsSearch")}</span>
          <Search
            className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={t("restaurantMenu.itemsSearchPlaceholder")}
            className="h-9 ps-9"
          />
        </label>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor="menu-items-sort">
            {t("restaurantMenu.itemsSort")}
          </label>
          <select
            id="menu-items-sort"
            className={`${SELECT_CLASS} w-full sm:w-52`}
            value={sortKey}
            onChange={(event) => setSortKey(event.target.value as SortKey)}
          >
            <option value="menu">{t("restaurantMenu.itemsSortMenu")}</option>
            <option value="name-asc">{t("restaurantMenu.itemsSortNameAsc")}</option>
            <option value="name-desc">{t("restaurantMenu.itemsSortNameDesc")}</option>
            <option value="price-asc">{t("restaurantMenu.itemsSortPriceAsc")}</option>
            <option value="price-desc">{t("restaurantMenu.itemsSortPriceDesc")}</option>
          </select>
          <Button
            type="button"
            variant="ghost"
            className="h-9 px-3"
            disabled={!filtersActive}
            onClick={clearFilters}
          >
            {t("restaurantMenu.itemsClearFilters")}
          </Button>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        {t("restaurantMenu.itemsShowing", { shown: visibleItems.length, total: items.length })}
      </p>

      {loading ? <ItemCardSkeletonGrid /> : null}

      {!loading && items.length === 0 ? (
        <EnterpriseEmptyState
          compact
          title={t("restaurantMenu.itemsEmptyTitle")}
          description={t("restaurantMenu.itemsEmpty")}
        />
      ) : null}

      {!loading && items.length > 0 && visibleItems.length === 0 ? (
        <EnterpriseEmptyState
          compact
          title={t("restaurantMenu.itemsNoMatchTitle")}
          description={t("restaurantMenu.itemsNoMatch")}
          primaryAction={{ label: t("restaurantMenu.itemsClearFilters"), onClick: clearFilters }}
        />
      ) : null}

      {!loading && pagedItems.length > 0 ? (
        <div className="grid gap-5">
          {groupedItems.map((group) => (
            <section key={group.id} className="grid gap-2">
              <h2 className="text-sm font-semibold">{group.name}</h2>
              <div className={ITEM_GRID_CLASS}>
                {group.items.map((item) => (
                  <MenuItemCard
                    key={item.id}
                    companyId={companyId}
                    item={item}
                    categoryName={group.name}
                    imageCategory={group.id === "none" ? "" : group.name}
                    canEdit={canEdit}
                    sizes={sizesByItem[item.id] ?? []}
                    extras={extrasByItem[item.id] ?? []}
                    onEditItem={onEditItem}
                    onDeleteItem={onDeleteItem}
                  />
                ))}
              </div>
            </section>
          ))}
          <RestaurantMenuPager page={page} total={visibleItems.length} onPageChange={setPage} />
        </div>
      ) : null}
    </div>
  );
}

function CategoryChip({
  selected,
  label,
  onClick,
}: {
  selected: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      onClick={onClick}
      className={`h-8 shrink-0 rounded-full border px-3 text-sm transition-colors ${
        selected
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border/80 bg-background text-foreground hover:bg-muted/60"
      }`}
    >
      {label}
    </button>
  );
}

function Stat({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="flex min-w-0 items-baseline gap-2">
      <dd className="text-base font-semibold tabular-nums">
        {value == null ? <Skeleton className="h-5 w-8" /> : value}
      </dd>
      <dt className="truncate text-xs text-muted-foreground">{label}</dt>
    </div>
  );
}

function ItemCardSkeletonGrid() {
  return (
    <div className={ITEM_GRID_CLASS} aria-hidden>
      {Array.from({ length: 8 }).map((_, index) => (
        <div key={index} className="w-full overflow-hidden rounded-xl border border-border/70 bg-card md:max-w-[18.75rem]">
          <Skeleton className="aspect-[4/3] w-full rounded-none" />
          <div className="grid gap-2.5 p-3">
            <Skeleton className="h-5 w-2/3" />
            <Skeleton className="h-5 w-1/3" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-8 w-full" />
          </div>
        </div>
      ))}
    </div>
  );
}

function MenuItemCard({
  companyId,
  item,
  categoryName,
  imageCategory,
  canEdit,
  sizes,
  extras,
  onEditItem,
  onDeleteItem,
}: {
  companyId: string;
  item: RestaurantMenuItem;
  categoryName: string;
  imageCategory: string;
  canEdit: boolean;
  sizes: Array<RestaurantMenuSizeSlide & { priceDelta: number; groupId: string }>;
  extras: Array<{ id: string; name: string; price: number }>;
  onEditItem?: (id: string) => void;
  onDeleteItem?: (item: RestaurantMenuItem) => void;
}) {
  const { t } = useTranslation("common");

  return (
    <article
      className={`flex h-full w-full min-w-0 flex-col overflow-hidden rounded-xl border bg-card md:max-w-[18.75rem] ${menuPublicationCardClass(item.isPublished)}`}
    >
      <div className="relative aspect-[4/3] w-full bg-muted/45">
        <RestaurantMenuSizeCarousel
          companyId={companyId}
          productId={item.id}
          itemName={item.name}
          category={imageCategory}
          uploadedSrc={item.imageUrls[0]}
          cleared={item.imageCleared}
          enabled={canEdit}
          sizes={sizes}
          basePrice={catalogOfferSellingPrice(item.basePrice, item)}
          currency={item.currency}
        />
        {item.imageUrls[0] ? null : <span className="sr-only">{t("restaurantMenu.itemsNoImage")}</span>}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2.5 p-3">
        <div className="min-w-0 space-y-1">
          <h3 className="line-clamp-2 text-base font-semibold leading-5 text-foreground">{item.name}</h3>
          {item.description.trim() ? (
            <p className="line-clamp-3 text-sm leading-5 text-muted-foreground">{item.description}</p>
          ) : null}
          <p className="flex items-baseline gap-2 text-lg font-semibold tabular-nums tracking-tight text-foreground" dir="ltr">
            <OfferPriceText
              price={catalogOfferSellingPrice(item.basePrice, item)}
              originalPrice={catalogOfferOriginalPrice(item.basePrice, item)}
              offerEnabled={item.offerEnabled}
              format={(amount) => `${amount.toFixed(2)} ${item.currency}`.trim()}
            />
          </p>
          {sizes.length > 0 ? (
            <RestaurantMenuSizePrices sizes={sizes} basePrice={catalogOfferSellingPrice(item.basePrice, item)} currency={item.currency} />
          ) : null}
          <RestaurantMenuExtras extras={extras} currency={item.currency} />
        </div>
        <div className="mt-auto flex min-w-0 items-center justify-between gap-2">
          <p className="truncate text-xs text-muted-foreground">{categoryName}</p>
          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${item.isPublished ? "bg-emerald-500/15 text-emerald-700" : "bg-zinc-500/15 text-zinc-700"}`}>
            {t(item.isPublished ? "restaurantMenu.included" : "restaurantMenu.excluded")}
          </span>
        </div>
        {canEdit ? (
          <div className="flex flex-wrap gap-2">
            {onEditItem ? (
              <Button type="button" variant="outline" className="h-8 flex-1" onClick={() => onEditItem(item.id)}>
                {t("restaurantMenu.edit")}
              </Button>
            ) : null}
            {!item.isPublished && onDeleteItem ? (
              <Button type="button" variant="outline" className="h-8 text-destructive" onClick={() => onDeleteItem(item)}>
                {t("restaurantMenu.deleteItem")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}
