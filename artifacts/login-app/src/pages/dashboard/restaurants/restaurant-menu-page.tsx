import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { DeleteDialog } from "@/components/dashboard/delete-dialog";
import { ProductImageEditor } from "@/components/products/product-image-editor";
import {
  OfferPriceText,
  ProductOfferFields,
  emptyProductOfferDraft,
  productOfferDraftFromProduct,
  readProductOfferDraft,
  type ProductOfferDraft,
} from "@/components/products/product-offer-fields";
import { catalogOfferOriginalPrice, catalogOfferSellingPrice } from "@workspace/product-platform";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "@/context/auth-context";
import { useCompanyPermissionAuth } from "@/hooks/billing/use-company-permission-auth";
import { useToast } from "@/hooks/use-toast";
import {
  mergeRestaurantMenuItems,
  parseRestaurantPrice,
  resolveRestaurantContentText,
  restaurantMenuErrorKey,
  restaurantRpcRows,
  restaurantTranslationsFor,
  RESTAURANT_MENU_EDIT,
  RESTAURANT_MENU_PUBLISH,
  type RestaurantBranchItemOverrideRow,
  type RestaurantItemProfileRow,
  type RestaurantMenuCategoryRow,
  type RestaurantMenuItem,
  type RestaurantMenuProductRow,
  type RestaurantMenuVersionRow,
  type RestaurantOptionGroup,
  type RestaurantTranslationRow,
} from "@/lib/restaurants/restaurant-menu";
import {
  isRestaurantContentLanguage,
  restaurantMenuWritingLanguage,
  RESTAURANT_CONTENT_LANGUAGES,
  type RestaurantContentLanguage,
} from "@/lib/restaurants/restaurant-settings";
import { RESTAURANT_MENU_IMPORT } from "@/lib/restaurants/restaurant-menu-import";
import { loadRestaurantMenuFoodImage } from "@/lib/restaurants/restaurant-menu-auto-image";
import { resolveRestaurantMenuDisplayCurrency, withRestaurantMenuDisplayCurrency } from "@/lib/restaurants/restaurant-menu-display-currency";
import { saveRestaurantMenuFoodImages, uploadRestaurantMenuFoodImage } from "@/lib/restaurants/restaurant-menu-save-food-images";
import { platformAiRestaurantMenuTranslate } from "@/lib/platform-ai/platform-ai-api-client";
import { uploadCompanyBrandAsset } from "@/lib/company-workspace/services/company-brand-upload";
import { supabase } from "@/lib/supabase";
import { RestaurantMenuImportPanel } from "./restaurant-menu-import-panel";
import { RestaurantMenuItemsPanel } from "./restaurant-menu-items-panel";
import { RestaurantMenuPager, restaurantMenuPageSlice } from "./restaurant-menu-pager";
import { RestaurantPageFrame, RestaurantStatusBadge, RestaurantSurface } from "./restaurant-ui";

const MENU_KEY = "restaurant-menu";
const SELECT_CLASS = "h-10 rounded-md border bg-background px-3";

type RpcCall = { name: string; args: Record<string, unknown> };
type OptionKind = "variant" | "modifier";
type PendingEditorHandle = { flush: () => Promise<boolean> };
type DraftOptionsHandle<T> = { flush: () => Promise<T[] | null> };
type TranslatedCopy = { name: string; description: string };

function useMenuErrorText() {
  const { t } = useTranslation("common");
  return (message: string) => {
    const key = restaurantMenuErrorKey(message);
    return key ? t(key) : message;
  };
}

/** Runs menu RPCs in order, then refreshes every menu query for the company. */
function useMenuAction(labels: { success: string; failure: string } = {
  success: "restaurantMenu.saved",
  failure: "restaurantMenu.saveFailed",
}) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const { company } = useAuth();
  const queryClient = useQueryClient();
  const errorText = useMenuErrorText();
  const showError = (message: string): void => {
    toast({ title: t(labels.failure), description: errorText(message), variant: "destructive" });
  };

  const mutation = useMutation({
    mutationFn: async (calls: RpcCall[]) => {
      let result: unknown = null;
      for (const call of calls) {
        const { data, error } = await supabase.rpc(call.name, call.args);
        if (error) throw new Error(error.message);
        result = data;
      }
      return result;
    },
    onSuccess: () => {
      toast({ title: t(labels.success) });
    },
    onError: (error: Error) => {
      showError(error.message);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: [MENU_KEY, company?.id ?? null] }),
  });
  return { run: mutation.mutate, isPending: mutation.isPending, showError };
}

async function loadMenuItems(_companyId: string, versionId: string): Promise<RestaurantMenuItem[]> {
  const { data, error } = await supabase.rpc("restaurant_menu_list_items", {
    p_menu_version_id: versionId,
  });
  if (error) throw new Error(error.message);
  const rows = (Array.isArray(data) ? data : []) as Array<{
    product?: RestaurantMenuProductRow;
    profile?: RestaurantItemProfileRow;
  }>;
  const profiles = rows
    .map((row) => row.profile)
    .filter((row): row is RestaurantItemProfileRow => Boolean(row?.product_id));
  const products = rows
    .map((row) => row.product)
    .filter((row): row is RestaurantMenuProductRow => Boolean(row?.id));
  return mergeRestaurantMenuItems(profiles, products);
}

async function loadOptionGroups(
  companyId: string,
  productId: string,
  kind: OptionKind,
): Promise<RestaurantOptionGroup[]> {
  const groups = await supabase
    .from(kind === "variant" ? "restaurant_variant_groups" : "restaurant_modifier_groups")
    .select("id, name, min_select, max_select")
    .eq("company_id", companyId)
    .eq("product_id", productId)
    .order("sort_order", { ascending: true });
  if (groups.error) throw new Error(groups.error.message);
  const groupRows = (groups.data ?? []) as Array<{ id: string; name: string; min_select: number; max_select: number }>;
  if (groupRows.length === 0) return [];
  const options = await supabase
    .from(kind === "variant" ? "restaurant_variants" : "restaurant_modifiers")
    .select("*")
    .eq("company_id", companyId)
    .in("group_id", groupRows.map((group) => group.id))
    .order("sort_order", { ascending: true });
  if (options.error) throw new Error(options.error.message);
  const optionRows = (options.data ?? []) as Array<{
    id: string;
    group_id: string;
    name: string;
    price_delta?: number | string;
    price?: number | string;
    is_available: boolean;
    image_url?: string | null;
  }>;
  return groupRows.map((group) => ({
    id: group.id,
    name: group.name,
    minSelect: group.min_select,
    maxSelect: group.max_select,
    options: optionRows
      .filter((option) => option.group_id === group.id)
      .map((option) => ({
        id: option.id,
        name: option.name,
        price: Number((kind === "variant" ? option.price_delta : option.price) ?? 0),
        isAvailable: option.is_available,
        imageUrl: kind === "variant" ? option.image_url ?? null : null,
      })),
  }));
}

function ErrorAlert({ error }: { error: Error | null }) {
  const errorText = useMenuErrorText();
  if (!error) return null;
  return <Alert variant="destructive"><AlertDescription>{errorText(error.message)}</AlertDescription></Alert>;
}

function Field({
  id,
  label,
  hint,
  error,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string | null;
  children: ReactNode;
}) {
  return (
    <div className="grid min-w-0 content-start gap-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      {!error && hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

function EditorSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid min-w-0 gap-3 border-b border-border/60 pb-5 last:border-b-0 last:pb-0">
      <h3 className="text-sm font-semibold tracking-tight">{title}</h3>
      {children}
    </section>
  );
}

export function RestaurantMenuPage() {
  const { t, i18n } = useTranslation("common");
  const { company } = useAuth();
  const companyId = company?.id ?? null;
  const { hasCompanyPermission, isReady } = useCompanyPermissionAuth();
  const canEdit = hasCompanyPermission(RESTAURANT_MENU_EDIT);
  const canPublish = hasCompanyPermission(RESTAURANT_MENU_PUBLISH);
  const canImport = canEdit || hasCompanyPermission(RESTAURANT_MENU_IMPORT);
  const [selectedId, setSelectedId] = useState<string | "new" | null>(null);
  const sizesEditorRef = useRef<PendingEditorHandle>(null);
  const extrasEditorRef = useRef<PendingEditorHandle>(null);
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [menuTab, setMenuTab] = useState("items");
  const [archiveItem, setArchiveItem] = useState<RestaurantMenuItem | null>(null);
  const [imagePending, setImagePending] = useState(false);
  const [itemSaving, setItemSaving] = useState(false);
  const autoImageAttemptRef = useRef("");
  const archiveAction = useMenuAction({ success: "restaurantMenu.saved", failure: "restaurantMenu.saveFailed" });
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const errorText = useMenuErrorText();

  const draftQuery = useQuery({
    queryKey: [MENU_KEY, companyId, "draft", canEdit],
    enabled: Boolean(companyId) && isReady,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("restaurant_menu_ensure_draft");
      if (error) {
        // Only editors may start a draft; everyone else sees the empty state until one exists.
        if (!canEdit && error.message.includes("restaurant_menu_forbidden")) return null;
        throw new Error(error.message);
      }
      return restaurantRpcRows<RestaurantMenuVersionRow>(data)[0] ?? null;
    },
  });

  const publishedQuery = useQuery({
    queryKey: [MENU_KEY, companyId, "published"],
    enabled: Boolean(companyId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("restaurant_menu_versions")
        .select("id, version_number, status, published_at")
        .eq("company_id", companyId)
        .eq("status", "published")
        .maybeSingle();
      if (error) throw new Error(error.message);
      return (data ?? null) as RestaurantMenuVersionRow | null;
    },
  });

  const settingsQuery = useQuery({
    queryKey: [MENU_KEY, companyId, "settings"],
    enabled: Boolean(companyId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("restaurant_settings")
        .select("default_content_language, default_currency")
        .eq("company_id", companyId)
        .maybeSingle();
      if (error) throw new Error(error.message);
      const row = data as { default_content_language?: string | null; default_currency?: string | null } | null;
      const language = row?.default_content_language;
      return {
        language: isRestaurantContentLanguage(language) ? language : null,
        currency: typeof row?.default_currency === "string" ? row.default_currency : null,
      };
    },
  });

  const categoriesQuery = useQuery({
    queryKey: [MENU_KEY, companyId, "categories"],
    enabled: Boolean(companyId),
    queryFn: async () => {
      const { data, error } = await supabase.rpc("restaurant_menu_list_categories");
      if (error) throw new Error(error.message);
      return restaurantRpcRows(data) as RestaurantMenuCategoryRow[];
    },
  });

  const draftId = draftQuery.data?.id ?? null;
  const publishedId = publishedQuery.data?.id ?? null;
  const itemsQuery = useQuery({
    queryKey: [MENU_KEY, companyId, "items", draftId],
    enabled: Boolean(companyId && draftId),
    queryFn: () => loadMenuItems(companyId!, draftId!),
  });
  const publishedItemsQuery = useQuery({
    queryKey: [MENU_KEY, companyId, "items", publishedId],
    enabled: Boolean(companyId && publishedId),
    queryFn: () => loadMenuItems(companyId!, publishedId!),
  });

  const branchCurrencyQuery = useQuery({
    queryKey: [MENU_KEY, companyId, "branch-currencies"],
    enabled: Boolean(companyId),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("restaurant_branch_settings")
        .select("currency")
        .eq("company_id", companyId);
      if (error) throw new Error(error.message);
      return [...new Set((data ?? []).map((row) => String((row as { currency?: string | null }).currency ?? "").trim().toUpperCase()).filter(Boolean))];
    },
  });
  const branchCurrencies = branchCurrencyQuery.data ?? [];
  const restaurantCurrency = resolveRestaurantMenuDisplayCurrency({
    branchCurrencies,
    settingsCurrency: settingsQuery.data?.currency,
    itemCurrencies: (itemsQuery.data ?? []).map((item) => item.currency),
  }) ?? "";
  const draftItems = (itemsQuery.data ?? []).map((item) => withRestaurantMenuDisplayCurrency(item, restaurantCurrency, branchCurrencies));
  const draftCategories = categoriesQuery.data ?? [];

  const saveMissingFoodImages = async (announceEmpty = true) => {
    if (!companyId || !draftId || !canEdit) return;
    setImagePending(true);
    try {
      const saved = await saveRestaurantMenuFoodImages({
        companyId,
        draftId,
        items: draftItems,
        categories: draftCategories,
      });
      if (announceEmpty && saved > 0) toast({ title: t("restaurantMenu.import.autoImagesDone") });
      await queryClient.invalidateQueries({ queryKey: [MENU_KEY, companyId] });
    } catch (error) {
      if (announceEmpty) {
        toast({
          title: t("restaurantMenu.import.autoImagesFailed"),
          description: errorText(error instanceof Error ? error.message : "image_render_failed"),
          variant: "destructive",
        });
      }
    } finally {
      setImagePending(false);
    }
  };

  useEffect(() => {
    if (!companyId || !canEdit || !draftId || imagePending || itemsQuery.isPending) return;
    if (draftItems.length === 0) return;
    const signature = `${draftId}:${draftItems.map((item) => item.id).join(",")}`;
    if (autoImageAttemptRef.current === signature) return;
    autoImageAttemptRef.current = signature;
    void saveMissingFoodImages(false);
  }, [canEdit, companyId, draftCategories, draftId, draftItems, imagePending, itemsQuery.isPending]);

  if (!companyId) {
    return (
      <RestaurantPageFrame>
        <Alert><AlertDescription>{t("restaurantMenu.companyRequired")}</AlertDescription></Alert>
      </RestaurantPageFrame>
    );
  }

  const draft = draftQuery.data ?? null;
  const published = publishedQuery.data ?? null;
  const categories = categoriesQuery.data ?? [];
  const items = (itemsQuery.data ?? []).map((item) => withRestaurantMenuDisplayCurrency(item, restaurantCurrency, branchCurrencies));
  const publishedItems = (publishedItemsQuery.data ?? []).map((item) => withRestaurantMenuDisplayCurrency(item, restaurantCurrency, branchCurrencies));
  const selectedItem = items.find((item) => item.id === selectedId) ?? null;
  const defaultLanguage = settingsQuery.data?.language ?? null;
  const loading = draftQuery.isPending || categoriesQuery.isPending || publishedQuery.isPending;
  const editorOpen = Boolean(selectedItem || (selectedId === "new" && canEdit));

  return (
    <RestaurantPageFrame className="overflow-x-hidden">
      <ErrorAlert error={draftQuery.error ?? publishedQuery.error ?? categoriesQuery.error} />

      {loading ? (
        <p className="text-sm text-muted-foreground">{t("restaurantMenu.loading")}</p>
      ) : (
        <>
          {draft ? (
            <header className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
              <div className="min-w-0 space-y-1">
                <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{t("restaurantMenu.title")}</h1>
                <p className="max-w-2xl text-sm text-muted-foreground">{t("restaurantMenu.subtitle")}</p>
                <p className="text-xs text-muted-foreground">
                  {[
                    t("restaurantMenu.draftVersion", { version: draft.version_number }),
                    published ? t("restaurantMenu.publishedVersion", { version: published.version_number }) : null,
                    publishedQuery.isSuccess && !published ? t("restaurantMenu.notPublished") : null,
                  ].filter(Boolean).join(" · ")}
                </p>
              </div>
              {canEdit ? (
                <Button type="button" className="h-9 shrink-0 self-start sm:self-auto" onClick={() => { setMenuTab("items"); setSelectedId("new"); }}>
                  {t("restaurantMenu.newItem")}
                </Button>
              ) : null}
            </header>
          ) : (
            <header className="space-y-1">
              <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{t("restaurantMenu.title")}</h1>
              <p className="text-sm text-muted-foreground">{t("restaurantMenu.subtitle")}</p>
            </header>
          )}
          {!canEdit ? <p className="text-sm text-muted-foreground">{t("restaurantMenu.readOnly")}</p> : null}

          <Tabs value={menuTab} onValueChange={setMenuTab} dir={i18n.dir()}>
            <TabsList className="mb-3 flex h-auto w-full flex-wrap justify-start gap-1 bg-transparent p-0">
              <TabsTrigger value="items">{t("restaurantMenu.tabs.items")}</TabsTrigger>
              {canImport ? <TabsTrigger value="import">{t("restaurantMenu.tabs.import")}</TabsTrigger> : null}
              <TabsTrigger value="publish">{t("restaurantMenu.tabs.publish")}</TabsTrigger>
            </TabsList>

            <TabsContent value="items" className="grid min-w-0 gap-3">
              {draft ? (
                <>
                  <ErrorAlert error={itemsQuery.error} />
                  <RestaurantMenuItemsPanel
                    companyId={companyId ?? ""}
                    items={items}
                    categories={categories}
                    loading={itemsQuery.isPending}
                    canEdit={canEdit}
                    categoryFilter={categoryFilter}
                    onCategoryFilterChange={setCategoryFilter}
                    onEditItem={setSelectedId}
                    onDeleteItem={setArchiveItem}
                  />
                  <DeleteDialog
                    open={Boolean(archiveItem)}
                    onClose={() => setArchiveItem(null)}
                    isPending={archiveAction.isPending}
                    title={t("restaurantMenu.deleteItemTitle", { name: archiveItem?.name ?? "" })}
                    description={t("restaurantMenu.deleteItemDescription")}
                    confirmLabel={t("restaurantMenu.deleteItem")}
                    onConfirm={() => {
                      if (!archiveItem) return;
                      archiveAction.run(
                        [{ name: "restaurant_menu_item_archive", args: { p_product_id: archiveItem.id } }],
                        { onSuccess: () => setArchiveItem(null) },
                      );
                    }}
                  />
                </>
              ) : draftQuery.isSuccess ? (
                <Alert><AlertDescription>{t("restaurantMenu.noDraft")}</AlertDescription></Alert>
              ) : null}
            </TabsContent>

            {canImport ? (
              <TabsContent value="import" className="min-w-0">
                <RestaurantMenuImportPanel
                  companyId={companyId}
                  draftId={draft?.id ?? null}
                  items={items}
                  categories={categories}
                  canEdit={canEdit}
                  canPublish={canPublish}
                  publishedVersion={published?.version_number ?? null}
                  onEditItem={setSelectedId}
                />
              </TabsContent>
            ) : null}

            <TabsContent value="publish" className="grid min-w-0 gap-4">
              {draft && itemsQuery.isSuccess && publishedQuery.isSuccess ? (
                <PublishSection
                  draft={draft}
                  published={published}
                  includedCount={items.filter((item) => item.isPublished).length}
                  canPublish={canPublish}
                  onPublished={() => setSelectedId(null)}
                />
              ) : null}
              {published ? (
                <RestaurantSurface className="grid gap-4 p-4">
                  <div>
                    <h2 className="text-lg font-semibold">{t("restaurantMenu.publishedItems")}</h2>
                    <p className="text-sm text-muted-foreground">{t("restaurantMenu.publishedItemsHint")}</p>
                  </div>
                  <ErrorAlert error={publishedItemsQuery.error} />
                  <ItemList items={publishedItems.filter((item) => item.isPublished)} categories={categories} />
                </RestaurantSurface>
              ) : null}
            </TabsContent>
          </Tabs>

          {draft ? (
            <Dialog open={editorOpen} onOpenChange={(open) => { if (!open) setSelectedId(null); }}>
              <DialogContent
                dir={i18n.dir()}
                className="flex max-h-[90vh] w-[min(96vw,56rem)] max-w-none flex-col gap-0 overflow-clip p-0 sm:rounded-2xl"
                style={{ overflow: "clip" }}
                onScroll={(event) => {
                  // Focusing the hidden type-photo input scrolls this shell and leaves the form blank.
                  event.currentTarget.scrollTop = 0;
                  event.currentTarget.scrollLeft = 0;
                }}
              >
                <DialogHeader className="shrink-0 space-y-1 border-b border-border/70 px-5 py-4 pe-12 text-start">
                  <DialogTitle>
                    {selectedItem
                      ? (canEdit ? t("restaurantMenu.editItem") : selectedItem.name)
                      : t("restaurantMenu.newItem")}
                  </DialogTitle>
                  <DialogDescription>{t("restaurantMenu.itemsEditorHint")}</DialogDescription>
                </DialogHeader>
                <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
                  <div className="grid min-w-0 gap-5">
                    <ItemForm
                      key={selectedItem?.id ?? "new"}
                      companyId={companyId}
                      item={selectedItem}
                      versionId={draft.id}
                      categories={categories}
                      nextSortOrder={items.reduce((next, item) => Math.max(next, item.sortOrder + 1), 0)}
                      defaultLanguage={defaultLanguage}
                      restaurantCurrency={restaurantCurrency}
                      canEdit={canEdit}
                      onFlushPending={async () => {
                        const sizesSaved = sizesEditorRef.current ? await sizesEditorRef.current.flush() : true;
                        const extrasSaved = extrasEditorRef.current ? await extrasEditorRef.current.flush() : true;
                        return sizesSaved && extrasSaved;
                      }}
                      onClose={() => setSelectedId(null)}
                      onSavingChange={setItemSaving}
                    />
                    {selectedItem ? (
                      <div key={selectedItem.id} className="grid min-w-0 gap-5">
                        <SizesSection ref={sizesEditorRef} companyId={companyId} item={selectedItem} canEdit={canEdit} />
                        <ExtrasSection ref={extrasEditorRef} companyId={companyId} item={selectedItem} canEdit={canEdit} />
                        <details className="rounded-xl border border-border/70 px-3 py-2">
                          <summary className="cursor-pointer text-sm font-semibold">{t("restaurantMenu.itemsSectionAdvanced")}</summary>
                          <div className="mt-3">
                            <BranchOverridesSection companyId={companyId} item={selectedItem} canEdit={canEdit} />
                          </div>
                        </details>
                      </div>
                    ) : null}
                  </div>
                </div>
                <DialogFooter className="shrink-0 border-t border-border/70 bg-background px-5 py-3 sm:justify-end">
                  <Button type="button" variant="outline" disabled={itemSaving} onClick={() => setSelectedId(null)}>
                    {t("restaurantMenu.cancel")}
                  </Button>
                  {canEdit ? (
                    <Button type="submit" form="restaurant-menu-item-form" disabled={itemSaving}>
                      {itemSaving ? t("restaurantMenu.saving") : t("restaurantMenu.save")}
                    </Button>
                  ) : null}
                </DialogFooter>
              </DialogContent>
            </Dialog>
          ) : null}
        </>
      )}
    </RestaurantPageFrame>
  );
}

function ItemList({
  items,
  categories,
  selectedId,
  action,
}: {
  items: RestaurantMenuItem[];
  categories: RestaurantMenuCategoryRow[];
  selectedId?: string | null;
  action?: (item: RestaurantMenuItem) => ReactNode;
}) {
  const { t } = useTranslation("common");
  const [page, setPage] = useState(1);
  if (items.length === 0) return null;
  const pagedItems = restaurantMenuPageSlice(items, page);
  return (
    <div className="grid min-w-0 gap-3">
      <ul className="grid min-w-0 gap-2">
        {pagedItems.map((item) => (
          <li
            key={item.id}
            className={`flex min-w-0 flex-wrap items-center gap-3 rounded-xl border border-border/60 px-3 py-2 ${selectedId === item.id ? "bg-primary/5" : ""}`}
          >
            {item.imageUrls[0] ? (
              <img src={item.imageUrls[0]} alt="" className="size-10 shrink-0 rounded-lg object-cover" />
            ) : (
              <span className="size-10 shrink-0 rounded-lg bg-muted" />
            )}
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{item.name}</p>
              <p className="truncate text-sm text-muted-foreground">
                {categories.find((category) => category.id === item.categoryId)?.name ?? t("restaurantMenu.noCategory")}
              </p>
            </div>
            <p className="ms-auto shrink-0 text-sm">
              <OfferPriceText
                price={catalogOfferSellingPrice(item.basePrice, item)}
                originalPrice={catalogOfferOriginalPrice(item.basePrice, item)}
                offerEnabled={item.offerEnabled}
                format={(amount) => `${amount.toFixed(2)} ${item.currency}`}
              />
            </p>
            <RestaurantStatusBadge
              status={item.isPublished ? "ready" : "unpaid"}
              label={t(item.isPublished ? "restaurantMenu.included" : "restaurantMenu.excluded")}
            />
            {action?.(item)}
          </li>
        ))}
      </ul>
      <RestaurantMenuPager page={page} total={items.length} onPageChange={setPage} />
    </div>
  );
}

function ItemForm({
  companyId,
  item,
  versionId,
  categories,
  nextSortOrder,
  defaultLanguage,
  restaurantCurrency,
  canEdit,
  onFlushPending,
  onClose,
  onSavingChange,
}: {
  companyId: string | null;
  item: RestaurantMenuItem | null;
  versionId: string;
  categories: RestaurantMenuCategoryRow[];
  nextSortOrder: number;
  defaultLanguage: RestaurantContentLanguage | null;
  restaurantCurrency: string;
  canEdit: boolean;
  onFlushPending: () => Promise<boolean>;
  onClose: () => void;
  onSavingChange?: (saving: boolean) => void;
}) {
  const { t, i18n } = useTranslation("common");
  const action = useMenuAction();
  const queryClient = useQueryClient();
  const [name, setName] = useState(item?.name ?? "");
  const [description, setDescription] = useState(item?.description ?? "");
  const [categoryId, setCategoryId] = useState(item?.categoryId ?? "");
  const [price, setPrice] = useState(item ? String(item.basePrice) : "");
  const [offer, setOffer] = useState<ProductOfferDraft>(item ? productOfferDraftFromProduct(item) : emptyProductOfferDraft());
  const [currency, setCurrency] = useState(item?.currency || restaurantCurrency || "");
  const [sortOrder, setSortOrder] = useState(String(item?.sortOrder ?? nextSortOrder));
  const [language, setLanguage] = useState<RestaurantContentLanguage>(
    restaurantMenuWritingLanguage(item?.sourceLanguage, defaultLanguage, i18n.language),
  );
  const [images, setImages] = useState<string[]>(item?.imageUrls ?? []);
  const [imagesCleared, setImagesCleared] = useState(item?.imageCleared ?? false);
  const [included, setIncluded] = useState(item?.isPublished ?? true);
  const [archiving, setArchiving] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [priceError, setPriceError] = useState<string | null>(null);
  const [addingCategory, setAddingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState("");
  const [categoryPending, setCategoryPending] = useState(false);
  const [translating, setTranslating] = useState(false);
  const [translated, setTranslated] = useState<Record<RestaurantContentLanguage, TranslatedCopy> | null>(null);
  const [translateError, setTranslateError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const itemCurrency = (item?.currency || currency || restaurantCurrency).trim();
  const [draftSizes, setDraftSizes] = useState<Array<{ name: string; price: number }>>([]);
  const [draftExtras, setDraftExtras] = useState<Array<{ name: string; price: number }>>([]);
  const draftSizesRef = useRef<Array<{ name: string; price: number }>>([]);
  const draftExtrasRef = useRef<Array<{ name: string; price: number }>>([]);
  const draftSizesEditorRef = useRef<DraftOptionsHandle<{ name: string; price: number }>>(null);
  const draftExtrasEditorRef = useRef<DraftOptionsHandle<{ name: string; price: number }>>(null);

  const createCategory = async () => {
    const nextName = newCategoryName.trim();
    if (!nextName) {
      action.showError("invalid_name");
      return;
    }
    setCategoryPending(true);
    const { data, error } = await supabase.rpc("restaurant_menu_category_save", {
      p_id: null,
      p_name: nextName,
      p_description: "",
      p_sort_order: categories.reduce((next, category) => Math.max(next, category.sort_order + 1), 0),
      p_is_active: true,
    });
    setCategoryPending(false);
    if (error) {
      action.showError(error.message);
      return;
    }
    const created = restaurantRpcRows<{ id?: string }>(data)[0];
    if (created?.id) setCategoryId(created.id);
    setAddingCategory(false);
    setNewCategoryName("");
    await queryClient.invalidateQueries({ queryKey: [MENU_KEY] });
  };

  const translateCopy = async () => {
    if (!companyId || !name.trim()) {
      setNameError(t("restaurantMenu.errors.invalidName"));
      return null;
    }
    setTranslating(true);
    setTranslateError(null);
    try {
      const result = await platformAiRestaurantMenuTranslate({
        companyId,
        sourceLanguage: language,
        name: name.trim(),
        description: description.trim(),
      });
      setTranslated(result.translations);
      return result.translations;
    } catch (error) {
      setTranslateError(error instanceof Error ? error.message : "provider_unavailable");
      return null;
    } finally {
      setTranslating(false);
    }
  };

  const saveTranslations = async (productId: string, copies: Record<RestaurantContentLanguage, TranslatedCopy>) => {
    for (const code of RESTAURANT_CONTENT_LANGUAGES) {
      if (code === language) continue;
      const copy = copies[code];
      if (copy.name.trim()) {
        const { error } = await supabase.rpc("restaurant_content_translation_save", {
          p_entity_type: "catalog_product",
          p_entity_id: productId,
          p_field_name: "name",
          p_language: code,
          p_value: copy.name.trim(),
        });
        if (error) throw new Error(error.message);
      }
      if (copy.description.trim()) {
        const { error } = await supabase.rpc("restaurant_content_translation_save", {
          p_entity_type: "catalog_product",
          p_entity_id: productId,
          p_field_name: "description",
          p_language: code,
          p_value: copy.description.trim(),
        });
        if (error) throw new Error(error.message);
      }
    }
  };

  const save = async () => {
    if (saving) return;
    const amount = parseRestaurantPrice(price);
    const nextNameError = name.trim() ? null : t("restaurantMenu.errors.invalidName");
    const nextPriceError = amount == null ? t("restaurantMenu.errors.invalidPrice") : null;
    setNameError(nextNameError);
    setPriceError(nextPriceError);
    const offerSave = readProductOfferDraft(offer, amount ?? 0);
    if (nextNameError || nextPriceError || amount == null || !offerSave) {
      if (!offerSave) action.showError(t("products.offer.invalid"));
      return;
    }
    if (!item) {
      const nextSizes = draftSizesEditorRef.current ? await draftSizesEditorRef.current.flush() : draftSizesRef.current;
      const nextExtras = draftExtrasEditorRef.current ? await draftExtrasEditorRef.current.flush() : draftExtrasRef.current;
      if (!nextSizes || !nextExtras) return;
      draftSizesRef.current = nextSizes;
      draftExtrasRef.current = nextExtras;
      setDraftSizes(nextSizes);
      setDraftExtras(nextExtras);
    }
    const copyChanged = !item || item.name !== name.trim() || item.description !== description;
    const pendingCopies = translated;
    const translateCompanyId = companyId;
    const translateLanguage = language;
    const translateName = name.trim();
    const translateDescription = description.trim();
    setSaving(true);
    onSavingChange?.(true);
    try {
      const pendingSaved = await onFlushPending();
      if (!pendingSaved) return;
      const parsedSort = Number(sortOrder);
      const nextSort = Number.isInteger(parsedSort) && parsedSort >= 0 ? parsedSort : (item?.sortOrder ?? nextSortOrder);
      const { data, error } = await supabase.rpc("restaurant_menu_item_save", {
        p_product_id: item?.id ?? null,
        p_menu_version_id: versionId,
        p_category_id: categoryId || null,
        p_name: name.trim(),
        p_description: description,
        p_base_price: amount,
        p_currency: (item?.storedCurrency || restaurantCurrency || itemCurrency) || null,
        p_image_urls: images.length > 0 ? images : imagesCleared ? [] : null,
        // Active catalog rows are visible to other catalog readers, so items left out of the menu stay inactive.
        p_is_active: included,
        p_sort_order: nextSort,
        p_source_language: language,
        p_is_published: included,
      });
      if (error) {
        action.showError(error.message);
        return;
      }
      const saved = data && typeof data === "object" ? data as { product?: { id?: string } } : null;
      const productId = item?.id ?? saved?.product?.id ?? null;
      if (productId) {
        const offerResult = await supabase.rpc("catalog_product_offer_save", {
          p_product_id: productId,
          p_enabled: offerSave.offerEnabled,
          p_original_price: offerSave.offerOriginalPrice,
          p_offer_price: offerSave.offerPrice,
        });
        if (offerResult.error) {
          action.showError(offerResult.error.message);
          return;
        }
      }
      const imagesChanged = !item
        || imagesCleared !== Boolean(item.imageCleared)
        || images.join("\n") !== (item.imageUrls ?? []).join("\n");
      if (productId && imagesChanged && (images.length > 0 || imagesCleared)) {
        const imageSave = await supabase.rpc("restaurant_menu_item_image_save", {
          p_product_id: productId,
          p_image_urls: images.length > 0 ? images : [],
        });
        if (imageSave.error) {
          action.showError(imageSave.error.message);
          return;
        }
      }
      if (!item && productId) {
        try {
          await saveDraftItemOptions(productId, amount, name.trim());
        } catch (optionsError) {
          action.showError(optionsError instanceof Error ? optionsError.message : "invalid_name");
          await queryClient.invalidateQueries({ queryKey: [MENU_KEY] });
          return;
        }
      }
      await queryClient.invalidateQueries({ queryKey: [MENU_KEY] });
      await queryClient.invalidateQueries({ queryKey: ["restaurant-pos"] });
      onClose();
      if (productId && translateCompanyId && (pendingCopies || copyChanged)) {
        void (async () => {
          try {
            const copies = pendingCopies ?? (await platformAiRestaurantMenuTranslate({
              companyId: translateCompanyId,
              sourceLanguage: translateLanguage,
              name: translateName,
              description: translateDescription,
            })).translations;
            await saveTranslations(productId, copies);
            await queryClient.invalidateQueries({ queryKey: [MENU_KEY] });
          } catch (translationError) {
            action.showError(translationError instanceof Error ? translationError.message : "provider_unavailable");
          }
        })();
      }
    } finally {
      setSaving(false);
      onSavingChange?.(false);
    }
  };

  const saveDraftItemOptions = async (productId: string, basePrice: number, itemName: string) => {
    const sizes = draftSizesRef.current;
    const extras = draftExtrasRef.current;
    if (sizes.length > 0) {
      const { data, error } = await supabase.rpc("restaurant_variant_group_save", {
        p_id: null,
        p_product_id: productId,
        p_name: t("restaurantMenu.sizesGroup"),
        p_required: true,
        p_min_select: 1,
        p_max_select: 1,
        p_sort_order: 0,
      });
      if (error) throw new Error(error.message);
      const groupId = restaurantRpcRows<{ id?: string }>(data)[0]?.id;
      if (!groupId) throw new Error("invalid_name");
      for (const [index, size] of sizes.entries()) {
        const priceDelta = Math.round((size.price - basePrice) * 100) / 100;
        const savedSize = await supabase.rpc("restaurant_variant_save", {
          p_id: null,
          p_group_id: groupId,
          p_name: size.name,
          p_price_delta: priceDelta,
          p_is_available: true,
          p_sort_order: index,
          p_image_url: null,
        });
        if (savedSize.error) throw new Error(savedSize.error.message);
        const sizeId = restaurantRpcRows<{ id?: string }>(savedSize.data)[0]?.id;
        if (sizeId && companyId) {
          void loadRestaurantMenuFoodImage(companyId, `${itemName} ${size.name}`.trim(), "", sizeId)
            .then((dataUrl) => uploadRestaurantMenuFoodImage(companyId, dataUrl, `${itemName} ${size.name}`.trim(), sizeId))
            .then((imageUrl) => supabase.rpc("restaurant_variant_save", {
              p_id: sizeId,
              p_group_id: groupId,
              p_name: size.name,
              p_price_delta: priceDelta,
              p_is_available: true,
              p_sort_order: null,
              p_image_url: imageUrl,
            }))
            .catch(() => undefined);
        }
      }
    }
    if (extras.length > 0) {
      const { data, error } = await supabase.rpc("restaurant_modifier_group_save", {
        p_id: null,
        p_product_id: productId,
        p_name: t("restaurantMenu.extrasGroup"),
        p_min_select: 0,
        p_max_select: 20,
        p_sort_order: 0,
      });
      if (error) throw new Error(error.message);
      const groupId = restaurantRpcRows<{ id?: string }>(data)[0]?.id;
      if (!groupId) throw new Error("invalid_name");
      for (const [index, extra] of extras.entries()) {
        const savedExtra = await supabase.rpc("restaurant_modifier_save", {
          p_id: null,
          p_group_id: groupId,
          p_name: extra.name,
          p_price: extra.price,
          p_is_available: true,
          p_sort_order: index,
        });
        if (savedExtra.error) throw new Error(savedExtra.error.message);
      }
    }
  };

  return (
    <form
      id="restaurant-menu-item-form"
      className="grid min-w-0 gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (canEdit && !saving) void save();
      }}
    >
      <h3 className="sr-only">{item ? (canEdit ? t("restaurantMenu.editItem") : item.name) : t("restaurantMenu.newItem")}</h3>
      <EditorSection title={t("restaurantMenu.itemsSectionBasic")}>
        <Field id="menu-item-language" label={t("restaurantMenu.sourceLanguage")} hint={t("restaurantMenu.translateHint")}>
          <LanguageSelect
            id="menu-item-language"
            value={language}
            disabled={!canEdit}
            onChange={(next) => {
              setLanguage(next);
              setTranslated(null);
            }}
          />
        </Field>
        <Field id="menu-item-name" label={t("restaurantMenu.name")} error={nameError}>
          <Input
            id="menu-item-name"
            value={name}
            disabled={!canEdit}
            aria-invalid={Boolean(nameError)}
            onChange={(event) => {
              setName(event.target.value);
              setTranslated(null);
              if (nameError) setNameError(null);
            }}
          />
        </Field>
        <Field id="menu-item-description" label={t("restaurantMenu.description")}>
          <Textarea
            id="menu-item-description"
            className="min-h-24"
            value={description}
            disabled={!canEdit}
            onChange={(event) => {
              setDescription(event.target.value);
              setTranslated(null);
            }}
          />
        </Field>
        {canEdit ? (
          <Button type="button" variant="outline" className="w-fit" disabled={translating || !name.trim()} onClick={() => void translateCopy()}>
            {translating ? t("restaurantMenu.translating") : t("restaurantMenu.translateAction")}
          </Button>
        ) : null}
        {translateError ? <p className="text-xs text-destructive">{translateError}</p> : null}
        {translated ? (
          <div className="grid gap-2 rounded-xl border border-border/70 p-3">
            <p className="text-sm font-medium">{t("restaurantMenu.translatePreview")}</p>
            {RESTAURANT_CONTENT_LANGUAGES.map((code) => (
              <div key={code} className="grid gap-0.5">
                <p className="text-xs text-muted-foreground">{t(`restaurantSettings.languages.${code}`)}</p>
                <p className="text-sm font-medium">{translated[code].name}</p>
                {translated[code].description ? <p className="text-sm text-muted-foreground">{translated[code].description}</p> : null}
              </div>
            ))}
          </div>
        ) : null}
      </EditorSection>
      <EditorSection title={t("restaurantMenu.itemsSectionImage")}>
        <ProductImageEditor
          urls={images}
          disabled={!canEdit}
          onChange={(urls) => {
            setImages(urls);
            setImagesCleared(urls.length === 0);
          }}
        />
      </EditorSection>
      <EditorSection title={t("restaurantMenu.itemsSectionCategory")}>
        <Field id="menu-item-category" label={t("restaurantMenu.category")}>
          <div className="flex flex-col gap-2 sm:flex-row">
            <select
              id="menu-item-category"
              className={`${SELECT_CLASS} min-w-0 flex-1`}
              value={categoryId}
              disabled={!canEdit}
              onChange={(event) => setCategoryId(event.target.value)}
            >
              <option value="">{t("restaurantMenu.noCategory")}</option>
              {categories.map((category) => (
                <option key={category.id} value={category.id}>{category.name}</option>
              ))}
            </select>
            {canEdit ? (
              <Button type="button" variant="outline" className="shrink-0" onClick={() => setAddingCategory((open) => !open)}>
                {t("restaurantMenu.newCategory")}
              </Button>
            ) : null}
          </div>
        </Field>
        {canEdit && addingCategory ? (
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input
              value={newCategoryName}
              placeholder={t("restaurantMenu.newCategoryPlaceholder")}
              aria-label={t("restaurantMenu.newCategory")}
              onChange={(event) => setNewCategoryName(event.target.value)}
            />
            <Button type="button" disabled={categoryPending} onClick={() => void createCategory()}>
              {t("restaurantMenu.addCategory")}
            </Button>
          </div>
        ) : null}
      </EditorSection>
      <EditorSection title={t("restaurantMenu.itemsSectionPricing")}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field id="menu-item-price" label={t("restaurantMenu.price")} error={priceError}>
            <Input
              id="menu-item-price"
              inputMode="decimal"
              value={price}
              disabled={!canEdit}
              aria-invalid={Boolean(priceError)}
              onChange={(event) => {
                setPrice(event.target.value);
                if (priceError) setPriceError(null);
              }}
            />
          </Field>
          <Field id="menu-item-currency" label={t("restaurantMenu.currency")} hint={t("restaurantMenu.currencyHint")}>
            <Input id="menu-item-currency" maxLength={3} value={itemCurrency} disabled readOnly />
          </Field>
        </div>
        <ProductOfferFields
          draft={offer}
          basePrice={Number(price) || 0}
          currency={itemCurrency}
          disabled={!canEdit}
          onChange={setOffer}
        />
      </EditorSection>
      <EditorSection title={t("restaurantMenu.itemsSectionOrder")}>
        <Field id="menu-item-sort" label={t("restaurantMenu.sortOrder")} hint={t("restaurantMenu.sortOrderHint")}>
          <Input
            id="menu-item-sort"
            inputMode="numeric"
            value={sortOrder}
            disabled={!canEdit}
            onChange={(event) => setSortOrder(event.target.value)}
          />
        </Field>
      </EditorSection>
      <EditorSection title={t("restaurantMenu.itemsSectionPublication")}>
        <label className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2 text-sm ${included ? "border-emerald-500 bg-emerald-500/10 text-emerald-800" : "border-zinc-400 bg-zinc-100 text-zinc-700"}`}>
          <span>{t("restaurantMenu.includeInMenu")}</span>
          <input type="checkbox" checked={included} disabled={!canEdit} onChange={(event) => setIncluded(event.target.checked)} />
        </label>
        {canEdit && item && !item.isPublished ? (
          <Button type="button" variant="outline" className="w-fit text-destructive" disabled={action.isPending} onClick={() => setArchiving(true)}>
            {t("restaurantMenu.deleteItem")}
          </Button>
        ) : null}
      </EditorSection>
      {item ? (
        <DeleteDialog
          open={archiving}
          onClose={() => setArchiving(false)}
          isPending={action.isPending}
          title={t("restaurantMenu.deleteItemTitle", { name: item.name })}
          description={t("restaurantMenu.deleteItemDescription")}
          confirmLabel={t("restaurantMenu.deleteItem")}
          onConfirm={() =>
            action.run([{ name: "restaurant_menu_item_archive", args: { p_product_id: item.id } }], { onSuccess: onClose })
          }
        />
      ) : canEdit ? (
        <>
          <DraftSizesSection
            ref={draftSizesEditorRef}
            basePrice={parseRestaurantPrice(price)}
            currency={restaurantCurrency || currency}
            sizes={draftSizes}
            onChange={(next) => {
              draftSizesRef.current = next;
              setDraftSizes(next);
            }}
          />
          <DraftExtrasSection
            ref={draftExtrasEditorRef}
            currency={restaurantCurrency || currency}
            extras={draftExtras}
            onChange={(next) => {
              draftExtrasRef.current = next;
              setDraftExtras(next);
            }}
          />
        </>
      ) : null}
    </form>
  );
}

function LanguageSelect({
  id,
  value,
  disabled,
  onChange,
}: {
  id: string;
  value: RestaurantContentLanguage;
  disabled?: boolean;
  onChange: (language: RestaurantContentLanguage) => void;
}) {
  const { t } = useTranslation("common");
  return (
    <select
      id={id}
      className={SELECT_CLASS}
      value={value}
      disabled={disabled}
      onChange={(event) => {
        if (isRestaurantContentLanguage(event.target.value)) onChange(event.target.value);
      }}
    >
      {RESTAURANT_CONTENT_LANGUAGES.map((code) => (
        <option key={code} value={code}>{t(`restaurantSettings.languages.${code}`)}</option>
      ))}
    </select>
  );
}

function SizePhotoButton({
  label,
  disabled,
  onFile,
}: {
  label: string;
  disabled: boolean;
  onFile: (file: File | null) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => inputRef.current?.click()}>
        {label}
      </Button>
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        className="hidden"
        tabIndex={-1}
        disabled={disabled}
        onChange={(event) => {
          const file = event.target.files?.[0] ?? null;
          event.target.value = "";
          onFile(file);
        }}
      />
    </>
  );
}

const DraftSizesSection = forwardRef<DraftOptionsHandle<{ name: string; price: number }>, {
  basePrice: number | null;
  currency: string;
  sizes: Array<{ name: string; price: number }>;
  onChange: (sizes: Array<{ name: string; price: number }>) => void;
}>(function DraftSizesSection({
  basePrice,
  currency,
  sizes,
  onChange,
}, ref) {
  const { t } = useTranslation("common");
  const [name, setName] = useState("");
  const [price, setPrice] = useState(basePrice == null ? "" : String(basePrice));
  const [nameError, setNameError] = useState<string | null>(null);
  const [priceError, setPriceError] = useState<string | null>(null);

  useEffect(() => {
    if (!name.trim() && basePrice != null) setPrice(String(basePrice));
  }, [basePrice, name]);

  const addSize = (quietEmpty = false): Array<{ name: string; price: number }> | null => {
    const amount = parseRestaurantPrice(price);
    if (!name.trim()) {
      if (quietEmpty) return sizes;
      setNameError(t("restaurantMenu.sizeNameRequired"));
      return null;
    }
    if (amount == null) {
      setPriceError(t("restaurantMenu.errors.invalidPrice"));
      return null;
    }
    const next = [...sizes, { name: name.trim(), price: amount }];
    onChange(next);
    setName("");
    setNameError(null);
    setPrice(basePrice == null ? "" : String(basePrice));
    setPriceError(null);
    return next;
  };

  useImperativeHandle(ref, () => ({
    flush: async () => addSize(true),
  }));

  return (
    <div className="grid min-w-0 gap-3 border-b border-border/70 pb-5">
      <div>
        <h3 className="text-sm font-semibold">{t("restaurantMenu.sizes")}</h3>
        <p className="text-sm text-muted-foreground">{t("restaurantMenu.sizesHint")}</p>
      </div>
      {sizes.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("restaurantMenu.sizesEmpty")}</p>
      ) : null}
      {sizes.map((size, index) => (
        <div key={`${size.name}-${index}`} className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 p-3">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{size.name}</p>
            <p className="text-xs text-muted-foreground" dir="ltr">{size.price.toFixed(2)} {currency}</p>
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange(sizes.filter((_, current) => current !== index))}>
            {t("restaurantMenu.deleteOption")}
          </Button>
        </div>
      ))}
      <div className="grid min-w-0 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_8rem_auto]">
        <Field id="menu-draft-size-name" label={t("restaurantMenu.sizeName")} error={nameError}>
          <Input
            id="menu-draft-size-name"
            value={name}
            placeholder={t("restaurantMenu.sizeNamePlaceholder")}
            aria-invalid={Boolean(nameError)}
            onChange={(event) => {
              setName(event.target.value);
              if (nameError) setNameError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                addSize();
              }
            }}
          />
        </Field>
        <Field id="menu-draft-size-price" label={t("restaurantMenu.sizePrice")} error={priceError}>
          <Input
            id="menu-draft-size-price"
            inputMode="decimal"
            value={price}
            aria-invalid={Boolean(priceError)}
            onChange={(event) => {
              setPrice(event.target.value);
              if (priceError) setPriceError(null);
            }}
          />
        </Field>
        <Button type="button" onClick={() => { addSize(); }}>
          {t("restaurantMenu.addSize")}
        </Button>
      </div>
    </div>
  );
});

const DraftExtrasSection = forwardRef<DraftOptionsHandle<{ name: string; price: number }>, {
  currency: string;
  extras: Array<{ name: string; price: number }>;
  onChange: (extras: Array<{ name: string; price: number }>) => void;
}>(function DraftExtrasSection({
  currency,
  extras,
  onChange,
}, ref) {
  const { t } = useTranslation("common");
  const [name, setName] = useState("");
  const [price, setPrice] = useState("0");
  const [nameError, setNameError] = useState<string | null>(null);
  const [priceError, setPriceError] = useState<string | null>(null);

  const addExtra = (quietEmpty = false): Array<{ name: string; price: number }> | null => {
    const amount = parseRestaurantPrice(price);
    if (!name.trim()) {
      if (quietEmpty) return extras;
      setNameError(t("restaurantMenu.extraNameRequired"));
      return null;
    }
    if (amount == null) {
      setPriceError(t("restaurantMenu.errors.invalidPrice"));
      return null;
    }
    const next = [...extras, { name: name.trim(), price: amount }];
    onChange(next);
    setName("");
    setNameError(null);
    setPrice("0");
    setPriceError(null);
    return next;
  };

  useImperativeHandle(ref, () => ({
    flush: async () => addExtra(true),
  }));

  return (
    <div className="grid min-w-0 gap-3 border-b border-border/70 pb-5">
      <div>
        <h3 className="text-sm font-semibold">{t("restaurantMenu.extras")}</h3>
        <p className="text-sm text-muted-foreground">{t("restaurantMenu.extrasHint")}</p>
      </div>
      {extras.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("restaurantMenu.extrasEmpty")}</p>
      ) : null}
      {extras.map((extra, index) => (
        <div key={`${extra.name}-${index}`} className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 p-3">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{extra.name}</p>
            <p className="text-xs text-muted-foreground" dir="ltr">+{extra.price.toFixed(2)} {currency}</p>
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange(extras.filter((_, current) => current !== index))}>
            {t("restaurantMenu.deleteOption")}
          </Button>
        </div>
      ))}
      <div className="grid min-w-0 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_8rem_auto]">
        <Field id="menu-draft-extra-name" label={t("restaurantMenu.extraName")} error={nameError}>
          <Input
            id="menu-draft-extra-name"
            value={name}
            placeholder={t("restaurantMenu.extraNamePlaceholder")}
            aria-invalid={Boolean(nameError)}
            onChange={(event) => {
              setName(event.target.value);
              if (nameError) setNameError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                addExtra();
              }
            }}
          />
        </Field>
        <Field id="menu-draft-extra-price" label={t("restaurantMenu.extraPrice")} error={priceError}>
          <Input
            id="menu-draft-extra-price"
            inputMode="decimal"
            value={price}
            aria-invalid={Boolean(priceError)}
            onChange={(event) => {
              setPrice(event.target.value);
              if (priceError) setPriceError(null);
            }}
          />
        </Field>
        <Button type="button" onClick={() => { addExtra(); }}>
          {t("restaurantMenu.addExtra")}
        </Button>
      </div>
    </div>
  );
});

const SizesSection = forwardRef<PendingEditorHandle, {
  companyId: string;
  item: RestaurantMenuItem;
  canEdit: boolean;
}>(function SizesSection({
  companyId,
  item,
  canEdit,
}, ref) {
  const { t } = useTranslation("common");
  const action = useMenuAction();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [price, setPrice] = useState(String(item.basePrice));
  const [nameError, setNameError] = useState<string | null>(null);
  const [priceError, setPriceError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const groupsQuery = useQuery({
    queryKey: [MENU_KEY, companyId, "options", "variant", item.id],
    queryFn: () => loadOptionGroups(companyId, item.id, "variant"),
  });
  const sizes = (groupsQuery.data ?? []).flatMap((group) => group.options.map((option) => ({ ...option, groupId: group.id })));

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: [MENU_KEY, companyId] });
    await queryClient.invalidateQueries({ queryKey: [MENU_KEY, companyId, "sizes"] });
    await queryClient.invalidateQueries({ queryKey: ["restaurant-pos"] });
  };

  const ensureGroup = async () => {
    const loaded = groupsQuery.data ?? (await groupsQuery.refetch()).data ?? [];
    const existing = loaded[0];
    if (existing) return existing.id;
    const { data, error } = await supabase.rpc("restaurant_variant_group_save", {
      p_id: null,
      p_product_id: item.id,
      p_name: t("restaurantMenu.sizesGroup"),
      p_required: true,
      p_min_select: 1,
      p_max_select: 1,
      p_sort_order: 0,
    });
    if (error) throw new Error(error.message);
    const created = restaurantRpcRows<{ id?: string }>(data)[0];
    if (!created?.id) throw new Error("invalid_name");
    return created.id;
  };

  const saveSizePhotoFromName = async (sizeId: string, groupId: string, sizeName: string, priceDelta: number) => {
    try {
      const photoName = `${item.name} ${sizeName}`.trim();
      const dataUrl = await loadRestaurantMenuFoodImage(companyId, photoName, "", sizeId ?? "");
      const imageUrl = await uploadRestaurantMenuFoodImage(companyId, dataUrl, photoName, sizeId ?? "");
      await supabase.rpc("restaurant_variant_save", {
        p_id: sizeId,
        p_group_id: groupId,
        p_name: sizeName,
        p_price_delta: priceDelta,
        p_is_available: true,
        p_sort_order: null,
        p_image_url: imageUrl,
      });
      await refresh();
    } catch {
      // The card generates the size photo on the next visit if this upload does not finish.
    }
  };

  const addSize = async (options: { quietEmpty?: boolean } = {}) => {
    const amount = parseRestaurantPrice(price);
    if (!name.trim()) {
      if (options.quietEmpty) return true;
      setNameError(t("restaurantMenu.sizeNameRequired"));
      return false;
    }
    if (amount == null) {
      setPriceError(t("restaurantMenu.errors.invalidPrice"));
      return false;
    }
    setPending(true);
    try {
      const groupId = await ensureGroup();
      const priceDelta = Math.round((amount - item.basePrice) * 100) / 100;
      const { data, error } = await supabase.rpc("restaurant_variant_save", {
        p_id: null,
        p_group_id: groupId,
        p_name: name.trim(),
        p_price_delta: priceDelta,
        p_is_available: true,
        p_sort_order: sizes.length,
        p_image_url: null,
      });
      if (error) throw new Error(error.message);
      const created = restaurantRpcRows<{ id?: string }>(data)[0];
      const savedName = name.trim();
      setName("");
      setNameError(null);
      setPrice(String(item.basePrice));
      await refresh();
      if (created?.id) void saveSizePhotoFromName(created.id, groupId, savedName, priceDelta);
      return true;
    } catch (error) {
      action.showError(error instanceof Error ? error.message : "invalid_name");
      return false;
    } finally {
      setPending(false);
    }
  };

  useImperativeHandle(ref, () => ({
    flush: () => addSize({ quietEmpty: true }),
  }));

  const saveSizePhoto = async (size: { id: string; groupId: string; name: string; price: number; isAvailable: boolean }, file: File | null) => {
    if (!file) return;
    setPending(true);
    try {
      const uploaded = await uploadCompanyBrandAsset({ companyId, slot: "product-gallery", file });
      if (!uploaded.publicUrl) throw new Error("image_render_failed");
      const { error } = await supabase.rpc("restaurant_variant_save", {
        p_id: size.id,
        p_group_id: size.groupId,
        p_name: size.name,
        p_price_delta: size.price,
        p_is_available: size.isAvailable,
        p_sort_order: null,
        p_image_url: uploaded.publicUrl,
      });
      if (error) throw new Error(error.message);
      await refresh();
    } catch (error) {
      action.showError(error instanceof Error ? error.message : "image_render_failed");
    } finally {
      setPending(false);
    }
  };

  const removeSize = (size: { id: string }) => {
    action.run([{ name: "restaurant_variant_delete", args: { p_id: size.id } }]);
  };

  return (
    <div className="grid min-w-0 gap-3 border-b border-border/70 pb-5">
      <div>
        <h3 className="text-sm font-semibold">{t("restaurantMenu.sizes")}</h3>
        <p className="text-sm text-muted-foreground">{t("restaurantMenu.sizesHint")}</p>
      </div>
      <ErrorAlert error={groupsQuery.error} />
      {groupsQuery.isSuccess && sizes.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("restaurantMenu.sizesEmpty")}</p>
      ) : null}
      {sizes.map((size) => (
        <div key={size.id} className="flex min-w-0 flex-wrap items-center gap-3 rounded-lg border border-border/70 p-3">
          <div className="relative size-14 shrink-0 overflow-hidden rounded-md bg-muted">
            {size.imageUrl ? <img src={size.imageUrl} alt="" className="size-full object-cover" /> : null}
          </div>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium">{size.name}</p>
            <p className="text-xs text-muted-foreground" dir="ltr">
              {(item.basePrice + size.price).toFixed(2)} {item.currency}
            </p>
          </div>
          {canEdit ? (
            <SizePhotoButton
              label={t("restaurantMenu.sizePhoto")}
              disabled={pending}
              onFile={(file) => void saveSizePhoto(size, file)}
            />
          ) : null}
          {canEdit ? (
            <Button type="button" variant="ghost" size="sm" disabled={pending || action.isPending} onClick={() => removeSize(size)}>
              {t("restaurantMenu.deleteOption")}
            </Button>
          ) : null}
        </div>
      ))}
      {canEdit ? (
        <div className="grid min-w-0 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_8rem_auto]">
          <Field id="menu-size-name" label={t("restaurantMenu.sizeName")} error={nameError}>
            <Input
              id="menu-size-name"
              value={name}
              placeholder={t("restaurantMenu.sizeNamePlaceholder")}
              aria-invalid={Boolean(nameError)}
              onChange={(event) => {
                setName(event.target.value);
                if (nameError) setNameError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void addSize();
                }
              }}
            />
          </Field>
          <Field id="menu-size-price" label={t("restaurantMenu.sizePrice")} error={priceError}>
            <Input
              id="menu-size-price"
              inputMode="decimal"
              value={price}
              aria-invalid={Boolean(priceError)}
              onChange={(event) => {
                setPrice(event.target.value);
                if (priceError) setPriceError(null);
              }}
            />
          </Field>
          <Button type="button" disabled={pending || action.isPending} onClick={() => void addSize()}>
            {t("restaurantMenu.addSize")}
          </Button>
        </div>
      ) : null}
    </div>
  );
});

const ExtrasSection = forwardRef<PendingEditorHandle, {
  companyId: string;
  item: RestaurantMenuItem;
  canEdit: boolean;
}>(function ExtrasSection({
  companyId,
  item,
  canEdit,
}, ref) {
  const { t } = useTranslation("common");
  const action = useMenuAction();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [price, setPrice] = useState("0");
  const [nameError, setNameError] = useState<string | null>(null);
  const [priceError, setPriceError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const groupsQuery = useQuery({
    queryKey: [MENU_KEY, companyId, "options", "modifier", item.id],
    queryFn: () => loadOptionGroups(companyId, item.id, "modifier"),
  });
  const extras = (groupsQuery.data ?? []).flatMap((group) => group.options.map((option) => ({ ...option, groupId: group.id })));

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: [MENU_KEY, companyId] });
    await queryClient.invalidateQueries({ queryKey: [MENU_KEY, companyId, "extras"] });
    await queryClient.invalidateQueries({ queryKey: ["restaurant-pos"] });
  };

  const ensureGroup = async () => {
    const loaded = groupsQuery.data ?? (await groupsQuery.refetch()).data ?? [];
    const existing = loaded[0];
    if (existing) return existing.id;
    const { data, error } = await supabase.rpc("restaurant_modifier_group_save", {
      p_id: null,
      p_product_id: item.id,
      p_name: t("restaurantMenu.extrasGroup"),
      p_min_select: 0,
      p_max_select: 20,
      p_sort_order: 0,
    });
    if (error) throw new Error(error.message);
    const created = restaurantRpcRows<{ id?: string }>(data)[0];
    if (!created?.id) throw new Error("invalid_name");
    return created.id;
  };

  const addExtra = async (options: { quietEmpty?: boolean } = {}) => {
    const amount = parseRestaurantPrice(price);
    if (!name.trim()) {
      if (options.quietEmpty) return true;
      setNameError(t("restaurantMenu.extraNameRequired"));
      return false;
    }
    if (amount == null) {
      setPriceError(t("restaurantMenu.errors.invalidPrice"));
      return false;
    }
    setPending(true);
    try {
      const groupId = await ensureGroup();
      const { error } = await supabase.rpc("restaurant_modifier_save", {
        p_id: null,
        p_group_id: groupId,
        p_name: name.trim(),
        p_price: amount,
        p_is_available: true,
        p_sort_order: extras.length,
      });
      if (error) throw new Error(error.message);
      setName("");
      setNameError(null);
      setPrice("0");
      await refresh();
      return true;
    } catch (error) {
      action.showError(error instanceof Error ? error.message : "invalid_name");
      return false;
    } finally {
      setPending(false);
    }
  };

  useImperativeHandle(ref, () => ({
    flush: () => addExtra({ quietEmpty: true }),
  }));

  const removeExtra = (extra: { id: string }) => {
    action.run([{ name: "restaurant_modifier_delete", args: { p_id: extra.id } }]);
  };

  return (
    <div className="grid min-w-0 gap-3 border-b border-border/70 pb-5">
      <div>
        <h3 className="text-sm font-semibold">{t("restaurantMenu.extras")}</h3>
        <p className="text-sm text-muted-foreground">{t("restaurantMenu.extrasHint")}</p>
      </div>
      <ErrorAlert error={groupsQuery.error} />
      {groupsQuery.isSuccess && extras.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("restaurantMenu.extrasEmpty")}</p>
      ) : null}
      {extras.map((extra) => (
        <div key={extra.id} className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-border/70 p-3">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium">{extra.name}</p>
            <p className="text-xs text-muted-foreground" dir="ltr">+{extra.price.toFixed(2)} {item.currency}</p>
          </div>
          {canEdit ? (
            <Button type="button" variant="ghost" size="sm" disabled={pending || action.isPending} onClick={() => removeExtra(extra)}>
              {t("restaurantMenu.deleteOption")}
            </Button>
          ) : null}
        </div>
      ))}
      {canEdit ? (
        <div className="grid min-w-0 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_8rem_auto]">
          <Field id="menu-extra-name" label={t("restaurantMenu.extraName")} error={nameError}>
            <Input
              id="menu-extra-name"
              value={name}
              placeholder={t("restaurantMenu.extraNamePlaceholder")}
              aria-invalid={Boolean(nameError)}
              onChange={(event) => {
                setName(event.target.value);
                if (nameError) setNameError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void addExtra();
                }
              }}
            />
          </Field>
          <Field id="menu-extra-price" label={t("restaurantMenu.extraPrice")} error={priceError}>
            <Input
              id="menu-extra-price"
              inputMode="decimal"
              value={price}
              aria-invalid={Boolean(priceError)}
              onChange={(event) => {
                setPrice(event.target.value);
                if (priceError) setPriceError(null);
              }}
            />
          </Field>
          <Button type="button" disabled={pending || action.isPending} onClick={() => void addExtra()}>
            {t("restaurantMenu.addExtra")}
          </Button>
        </div>
      ) : null}
    </div>
  );
});

function OptionGroupsSection({
  kind,
  companyId,
  item,
  canEdit,
}: {
  kind: OptionKind;
  companyId: string;
  item: RestaurantMenuItem;
  canEdit: boolean;
}) {
  const { t } = useTranslation("common");
  const action = useMenuAction();
  const isVariant = kind === "variant";
  const [name, setName] = useState("");
  const [min, setMin] = useState(isVariant ? "1" : "0");
  const [max, setMax] = useState("1");
  const groupsQuery = useQuery({
    queryKey: [MENU_KEY, companyId, "options", kind, item.id],
    queryFn: () => loadOptionGroups(companyId, item.id, kind),
  });
  const groups = groupsQuery.data ?? [];

  const addGroup = () => {
    const minSelect = Number(min);
    const maxSelect = Number(max);
    if (!name.trim()) return action.showError("invalid_name");
    if (!/^\d+$/.test(min.trim()) || !/^\d+$/.test(max.trim()) || maxSelect < 1 || maxSelect < minSelect) {
      return action.showError("invalid_select_range");
    }
    action.run([{
      name: isVariant ? "restaurant_variant_group_save" : "restaurant_modifier_group_save",
      args: {
        p_id: null,
        p_product_id: item.id,
        p_name: name.trim(),
        ...(isVariant ? { p_required: minSelect > 0 } : {}),
        p_min_select: minSelect,
        p_max_select: maxSelect,
        p_sort_order: groups.length,
      },
    }], { onSuccess: () => setName("") });
  };

  return (
    <div className="grid min-w-0 gap-3 border-b border-border/70 pb-5">
      <div>
        <h3 className="text-sm font-semibold">{t(isVariant ? "restaurantMenu.variants" : "restaurantMenu.modifiers")}</h3>
        <p className="text-sm text-muted-foreground">
          {t(isVariant ? "restaurantMenu.variantsHint" : "restaurantMenu.modifiersHint")}
        </p>
      </div>
      <ErrorAlert error={groupsQuery.error} />
      {groupsQuery.isSuccess && groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("restaurantMenu.groupsEmpty")}</p>
      ) : null}
      {groups.map((group) => (
        <OptionGroupCard
          key={group.id}
          kind={kind}
          group={group}
          productId={item.id}
          currency={item.currency}
          canEdit={canEdit}
        />
      ))}
      {canEdit && groupsQuery.isSuccess ? (
        <div className="grid min-w-0 items-end gap-3 sm:grid-cols-2">
          <Field id={`menu-${kind}-group`} label={t(isVariant ? "restaurantMenu.variantGroup" : "restaurantMenu.modifierGroup")}>
            <Input id={`menu-${kind}-group`} value={name} onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field id={`menu-${kind}-min`} label={t("restaurantMenu.minSelect")}>
            <Input id={`menu-${kind}-min`} inputMode="numeric" value={min} onChange={(event) => setMin(event.target.value)} />
          </Field>
          <Field id={`menu-${kind}-max`} label={t("restaurantMenu.maxSelect")}>
            <Input id={`menu-${kind}-max`} inputMode="numeric" value={max} onChange={(event) => setMax(event.target.value)} />
          </Field>
          <Button type="button" variant="outline" disabled={action.isPending} onClick={addGroup}>
            {t("restaurantMenu.addGroup")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function OptionGroupCard({
  kind,
  group,
  productId,
  currency,
  canEdit,
}: {
  kind: OptionKind;
  group: RestaurantOptionGroup;
  productId: string;
  currency: string;
  canEdit: boolean;
}) {
  const { t } = useTranslation("common");
  const action = useMenuAction();
  const isVariant = kind === "variant";
  const [groupName, setGroupName] = useState(group.name);
  const [name, setName] = useState("");
  const [price, setPrice] = useState("0");
  const [deleteGroupOpen, setDeleteGroupOpen] = useState(false);
  const [deleteOptionId, setDeleteOptionId] = useState<string | null>(null);

  const optionCall = (option: { id: string | null; name: string; price: number; isAvailable: boolean; sortOrder: number | null }): RpcCall => ({
    name: isVariant ? "restaurant_variant_save" : "restaurant_modifier_save",
    args: {
      p_id: option.id,
      p_group_id: group.id,
      p_name: option.name,
      [isVariant ? "p_price_delta" : "p_price"]: option.price,
      p_is_available: option.isAvailable,
      p_sort_order: option.sortOrder,
    },
  });

  const renameGroup = () => {
    if (!groupName.trim()) return action.showError("invalid_name");
    action.run([{
      name: isVariant ? "restaurant_variant_group_save" : "restaurant_modifier_group_save",
      args: {
        p_id: group.id,
        p_product_id: productId,
        p_name: groupName.trim(),
        ...(isVariant ? { p_required: group.minSelect > 0 } : {}),
        p_min_select: group.minSelect,
        p_max_select: group.maxSelect,
        p_sort_order: null,
      },
    }]);
  };

  const addOption = () => {
    const amount = parseRestaurantPrice(price, { allowNegative: isVariant });
    if (!name.trim()) return action.showError("invalid_name");
    if (amount == null) return action.showError("invalid_price");
    action.run(
      [optionCall({ id: null, name: name.trim(), price: amount, isAvailable: true, sortOrder: group.options.length })],
      { onSuccess: () => { setName(""); setPrice("0"); } },
    );
  };

  return (
    <div className="grid min-w-0 gap-3 rounded-lg border border-border/70 p-3">
      {canEdit ? (
        <div className="grid min-w-0 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
          <Field id={`menu-group-name-${group.id}`} label={t(isVariant ? "restaurantMenu.variantGroup" : "restaurantMenu.modifierGroup")}>
            <Input id={`menu-group-name-${group.id}`} value={groupName} onChange={(event) => setGroupName(event.target.value)} />
          </Field>
          <Button type="button" variant="outline" disabled={action.isPending || groupName.trim() === group.name} onClick={renameGroup}>
            {t("restaurantMenu.renameGroup")}
          </Button>
          <Button type="button" variant="outline" disabled={action.isPending} onClick={() => setDeleteGroupOpen(true)}>
            {t("restaurantMenu.deleteGroup")}
          </Button>
        </div>
      ) : (
        <p className="text-sm">
          <span className="font-medium">{group.name}</span>{" "}
          <span className="text-muted-foreground">
            {t("restaurantMenu.selectRange", { min: group.minSelect, max: group.maxSelect })}
          </span>
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        {t("restaurantMenu.selectRange", { min: group.minSelect, max: group.maxSelect })}
      </p>
      {group.options.map((option) => (
        <div key={option.id} className="flex min-w-0 flex-wrap items-center justify-between gap-3 text-sm">
          <span>
            {option.name} · {isVariant && option.price > 0 ? "+" : ""}{option.price.toFixed(2)} {currency}
          </span>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-2">
              {t("restaurantMenu.available")}
              <Switch
                checked={option.isAvailable}
                disabled={!canEdit || action.isPending}
                onCheckedChange={(isAvailable) => action.run([optionCall({ ...option, isAvailable, sortOrder: null })])}
              />
            </label>
            {canEdit ? (
              <Button type="button" variant="ghost" size="sm" disabled={action.isPending} onClick={() => setDeleteOptionId(option.id)}>
                {t("restaurantMenu.deleteOption")}
              </Button>
            ) : null}
          </div>
        </div>
      ))}
      {canEdit ? (
        <div className="grid min-w-0 items-end gap-3 sm:grid-cols-2">
          <Field id={`menu-option-name-${group.id}`} label={t(isVariant ? "restaurantMenu.variantOption" : "restaurantMenu.modifierOption")}>
            <Input id={`menu-option-name-${group.id}`} value={name} onChange={(event) => setName(event.target.value)} />
          </Field>
          <Field id={`menu-option-price-${group.id}`} label={t(isVariant ? "restaurantMenu.priceDelta" : "restaurantMenu.price")}>
            <Input id={`menu-option-price-${group.id}`} inputMode="decimal" value={price} onChange={(event) => setPrice(event.target.value)} />
          </Field>
          <Button type="button" variant="outline" disabled={action.isPending} onClick={addOption}>
            {t("restaurantMenu.addOption")}
          </Button>
        </div>
      ) : null}
      <DeleteDialog
        open={deleteGroupOpen}
        onClose={() => setDeleteGroupOpen(false)}
        isPending={action.isPending}
        title={t("restaurantMenu.deleteGroupTitle", { name: group.name })}
        description={t("restaurantMenu.deleteGroupDescription")}
        confirmLabel={t("restaurantMenu.deleteGroup")}
        onConfirm={() =>
          action.run([{
            name: isVariant ? "restaurant_variant_group_delete" : "restaurant_modifier_group_delete",
            args: { p_id: group.id },
          }], { onSuccess: () => setDeleteGroupOpen(false) })
        }
      />
      <DeleteDialog
        open={Boolean(deleteOptionId)}
        onClose={() => setDeleteOptionId(null)}
        isPending={action.isPending}
        title={t("restaurantMenu.deleteOptionTitle")}
        description={t("restaurantMenu.deleteOptionDescription")}
        confirmLabel={t("restaurantMenu.deleteOption")}
        onConfirm={() => {
          if (!deleteOptionId) return;
          action.run([{
            name: isVariant ? "restaurant_variant_delete" : "restaurant_modifier_delete",
            args: { p_id: deleteOptionId },
          }], { onSuccess: () => setDeleteOptionId(null) });
        }}
      />
    </div>
  );
}

function BranchOverridesSection({
  companyId,
  item,
  canEdit,
}: {
  companyId: string;
  item: RestaurantMenuItem;
  canEdit: boolean;
}) {
  const { t } = useTranslation("common");
  const [branchId, setBranchId] = useState("");
  const branchesQuery = useQuery({
    queryKey: [MENU_KEY, companyId, "branches"],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("restaurant_accessible_branches");
      if (error) throw new Error(error.message);
      return restaurantRpcRows<{ id: string; name: string }>(data);
    },
  });
  const overridesQuery = useQuery({
    queryKey: [MENU_KEY, companyId, "branch-overrides", item.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("restaurant_branch_item_overrides")
        .select("branch_id, price_override, is_available, is_listed")
        .eq("company_id", companyId)
        .eq("product_id", item.id);
      if (error) throw new Error(error.message);
      return (data ?? []) as RestaurantBranchItemOverrideRow[];
    },
  });
  const branches = branchesQuery.data ?? [];

  return (
    <div className="grid min-w-0 gap-3 border-b border-border/70 pb-5">
      <h3 className="text-sm font-semibold">{t("restaurantMenu.branchOverrides")}</h3>
      <ErrorAlert error={branchesQuery.error ?? overridesQuery.error} />
      {branchesQuery.isSuccess && branches.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("restaurantMenu.branchesEmpty")}</p>
      ) : (
        <Field id="menu-branch" label={t("restaurantMenu.branch")}>
          <select id="menu-branch" className={SELECT_CLASS} value={branchId} onChange={(event) => setBranchId(event.target.value)}>
            <option value="">{t("restaurantMenu.chooseBranch")}</option>
            {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
          </select>
        </Field>
      )}
      {branchId && overridesQuery.isSuccess ? (
        <BranchOverrideForm
          key={branchId}
          branchId={branchId}
          productId={item.id}
          override={overridesQuery.data.find((row) => row.branch_id === branchId) ?? null}
          canEdit={canEdit}
        />
      ) : null}
    </div>
  );
}

function BranchOverrideForm({
  branchId,
  productId,
  override,
  canEdit,
}: {
  branchId: string;
  productId: string;
  override: RestaurantBranchItemOverrideRow | null;
  canEdit: boolean;
}) {
  const { t } = useTranslation("common");
  const action = useMenuAction();
  const [price, setPrice] = useState(override?.price_override == null ? "" : String(override.price_override));
  const [available, setAvailable] = useState(override?.is_available ?? true);
  const [listed, setListed] = useState(override?.is_listed ?? true);

  const save = () => {
    const amount = price.trim() ? parseRestaurantPrice(price) : null;
    if (price.trim() && amount == null) return action.showError("invalid_price");
    action.run([{
      name: "restaurant_branch_item_override_save",
      args: {
        p_branch_id: branchId,
        p_product_id: productId,
        p_price_override: amount,
        p_is_available: available,
        p_is_listed: listed,
      },
    }]);
  };

  return (
    <div className="grid gap-3">
      <Field id="menu-branch-price" label={t("restaurantMenu.priceOverride")} hint={t("restaurantMenu.priceOverrideHint")}>
        <Input id="menu-branch-price" inputMode="decimal" value={price} disabled={!canEdit} onChange={(event) => setPrice(event.target.value)} />
      </Field>
      <label className="flex items-center justify-between gap-4">
        <span>{t("restaurantMenu.available")}</span>
        <Switch checked={available} disabled={!canEdit} onCheckedChange={setAvailable} />
      </label>
      <label className="flex items-center justify-between gap-4">
        <span>{t("restaurantMenu.listed")}</span>
        <Switch checked={listed} disabled={!canEdit} onCheckedChange={setListed} />
      </label>
      {canEdit ? (
        <Button type="button" disabled={action.isPending} onClick={save}>{t("restaurantMenu.save")}</Button>
      ) : null}
    </div>
  );
}

function TranslationsSection({
  companyId,
  item,
  defaultLanguage,
  canEdit,
}: {
  companyId: string;
  item: RestaurantMenuItem;
  defaultLanguage: RestaurantContentLanguage | null;
  canEdit: boolean;
}) {
  const { t } = useTranslation("common");
  const [language, setLanguage] = useState<RestaurantContentLanguage>(
    RESTAURANT_CONTENT_LANGUAGES.find((code) => code !== item.sourceLanguage) ?? "en",
  );
  const translationsQuery = useQuery({
    queryKey: [MENU_KEY, companyId, "translations", item.id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("restaurant_content_translations")
        .select("field_name, language, value")
        .eq("company_id", companyId)
        .eq("entity_type", "catalog_product")
        .eq("entity_id", item.id);
      if (error) throw new Error(error.message);
      return (data ?? []) as RestaurantTranslationRow[];
    },
  });

  return (
    <div className="grid min-w-0 gap-3">
      <div>
        <h3 className="text-sm font-semibold">{t("restaurantMenu.translations")}</h3>
        <p className="text-sm text-muted-foreground">{t("restaurantMenu.translationsHint")}</p>
      </div>
      <ErrorAlert error={translationsQuery.error} />
      <Field id="menu-translation-language" label={t("restaurantMenu.language")}>
        <LanguageSelect id="menu-translation-language" value={language} onChange={setLanguage} />
      </Field>
      {translationsQuery.isSuccess ? (
        <TranslationForm
          key={language}
          item={item}
          language={language}
          defaultLanguage={defaultLanguage}
          rows={translationsQuery.data}
          canEdit={canEdit}
        />
      ) : null}
    </div>
  );
}

function TranslationForm({
  item,
  language,
  defaultLanguage,
  rows,
  canEdit,
}: {
  item: RestaurantMenuItem;
  language: RestaurantContentLanguage;
  defaultLanguage: RestaurantContentLanguage | null;
  rows: RestaurantTranslationRow[];
  canEdit: boolean;
}) {
  const { t } = useTranslation("common");
  const action = useMenuAction();
  const names = restaurantTranslationsFor(rows, "name");
  const descriptions = restaurantTranslationsFor(rows, "description");
  const [name, setName] = useState(names[language] ?? "");
  const [description, setDescription] = useState(descriptions[language] ?? "");
  const changed = [
    { field: "name", value: name.trim(), saved: names[language] ?? "" },
    { field: "description", value: description.trim(), saved: descriptions[language] ?? "" },
  ].filter((entry) => entry.value !== entry.saved);
  const shownName = resolveRestaurantContentText(language, defaultLanguage, item.name, names);

  const save = () => {
    const calls: RpcCall[] = changed.map((entry) =>
      entry.value
        ? {
            name: "restaurant_content_translation_save",
            args: {
              p_entity_type: "catalog_product",
              p_entity_id: item.id,
              p_field_name: entry.field,
              p_language: language,
              p_value: entry.value,
            },
          }
        : {
            name: "restaurant_content_translation_clear",
            args: {
              p_entity_type: "catalog_product",
              p_entity_id: item.id,
              p_field_name: entry.field,
              p_language: language,
            },
          },
    );
    if (calls.length === 0) return;
    action.run(calls);
  };

  return (
    <div className="grid gap-3">
      <Field id="menu-translation-name" label={t("restaurantMenu.name")} hint={t("restaurantMenu.original", { text: item.name })}>
        <Input id="menu-translation-name" value={name} disabled={!canEdit} onChange={(event) => setName(event.target.value)} />
      </Field>
      <Field
        id="menu-translation-description"
        label={t("restaurantMenu.description")}
        hint={item.description ? t("restaurantMenu.original", { text: item.description }) : undefined}
      >
        <Textarea id="menu-translation-description" value={description} disabled={!canEdit} onChange={(event) => setDescription(event.target.value)} />
      </Field>
      {shownName ? (
        <p className="text-sm text-muted-foreground">{t("restaurantMenu.shownText", { text: shownName })}</p>
      ) : null}
      {canEdit ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={action.isPending || changed.length === 0} onClick={save}>
            {t("restaurantMenu.saveTranslation")}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={action.isPending || (!(names[language] ?? "") && !(descriptions[language] ?? ""))}
            onClick={() => {
              setName("");
              setDescription("");
              action.run([
                ...(names[language]
                  ? [{
                      name: "restaurant_content_translation_clear",
                      args: {
                        p_entity_type: "catalog_product",
                        p_entity_id: item.id,
                        p_field_name: "name",
                        p_language: language,
                      },
                    }]
                  : []),
                ...(descriptions[language]
                  ? [{
                      name: "restaurant_content_translation_clear",
                      args: {
                        p_entity_type: "catalog_product",
                        p_entity_id: item.id,
                        p_field_name: "description",
                        p_language: language,
                      },
                    }]
                  : []),
              ]);
            }}
          >
            {t("restaurantMenu.clearTranslation")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function PublishSection({
  draft,
  published,
  includedCount,
  canPublish,
  onPublished,
}: {
  draft: RestaurantMenuVersionRow;
  published: RestaurantMenuVersionRow | null;
  includedCount: number;
  canPublish: boolean;
  onPublished: () => void;
}) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const errorText = useMenuErrorText();
  const [preparing, setPreparing] = useState(false);

  const publishDraft = async () => {
    setPreparing(true);
    try {
      const { error } = await supabase.rpc("restaurant_menu_publish", { p_version_id: draft.id });
      if (error) throw new Error(error.message);
      toast({ title: t("restaurantMenu.published") });
      onPublished();
      await queryClient.invalidateQueries({ queryKey: [MENU_KEY] });
      await queryClient.invalidateQueries({ queryKey: ["restaurant-pos"] });
    } catch (error) {
      toast({
        title: t("restaurantMenu.publishFailed"),
        description: errorText(error instanceof Error ? error.message : "publish_failed"),
        variant: "destructive",
      });
    } finally {
      setPreparing(false);
    }
  };

  return (
    <section className="grid gap-3 rounded-2xl border border-border/50 bg-card/40 p-4 shadow-sm">
      <h2 className="text-lg font-semibold">{t("restaurantMenu.publishTitle")}</h2>
      <p className="text-sm text-muted-foreground">
        {includedCount > 0
          ? t("restaurantMenu.publishHint", { count: includedCount })
          : t("restaurantMenu.publishEmpty")}
      </p>
      {published ? (
        <Alert>
          <AlertDescription>
            {t("restaurantMenu.publishReplaces", { version: published.version_number })}
          </AlertDescription>
        </Alert>
      ) : null}
      {canPublish ? (
        <Button
          type="button"
          disabled={preparing || includedCount === 0}
          onClick={() => void publishDraft()}
        >
          {t("restaurantMenu.publish")}
        </Button>
      ) : (
        <p className="text-sm text-muted-foreground">{t("restaurantMenu.publishReadOnly")}</p>
      )}
    </section>
  );
}

export default RestaurantMenuPage;
