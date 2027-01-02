import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RestaurantFilePicker } from "./restaurant-ui";
import { OfferPriceText } from "@/components/products/product-offer-fields";
import { catalogOfferOriginalPrice, catalogOfferSellingPrice } from "@workspace/product-platform";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { platformAiRestaurantMenuImportExtract } from "@/lib/platform-ai/platform-ai-api-client";
import { loadRestaurantMenuFoodImage } from "@/lib/restaurants/restaurant-menu-auto-image";
import {
  isStoredRestaurantMenuImageUrl,
  uploadRestaurantMenuFoodImage,
} from "@/lib/restaurants/restaurant-menu-save-food-images";
import {
  mergeRestaurantMenuItems,
  restaurantRpcRows,
  type RestaurantItemProfileRow,
  type RestaurantMenuCategoryRow,
  type RestaurantMenuItem,
  type RestaurantMenuProductRow,
} from "@/lib/restaurants/restaurant-menu";
import { isRestaurantContentLanguage } from "@/lib/restaurants/restaurant-settings";
import { MENU_ITEM_GRID_CLASS, menuPublicationCardClass } from "./restaurant-menu-card";
import { RestaurantMenuFoodImage } from "./restaurant-menu-food-image";
import { RestaurantMenuPager, restaurantMenuPageSlice } from "./restaurant-menu-pager";
import {
  loadRestaurantMenuExtras,
  loadRestaurantMenuSizes,
  RestaurantMenuExtras,
  RestaurantMenuSizeCarousel,
  RestaurantMenuSizePrices,
  saveMissingRestaurantMenuSizePhotos,
} from "./restaurant-menu-size-carousel";
import { RestaurantMenuImportItemEditor, type RestaurantMenuImportItemEdit } from "./restaurant-menu-import-item-editor";
import {
  markRestaurantMenuImportDuplicates,
  parseExtractedMenuPrice,
  restaurantMenuImportErrorKey,
  type RestaurantMenuImportCategoryDraft,
  type RestaurantMenuImportConfidence,
  type RestaurantMenuImportItemDraft,
  type RestaurantMenuImportReviewPayload,
  type RestaurantMenuImportStatus,
} from "@/lib/restaurants/restaurant-menu-import";
import { uploadRestaurantMenuImportFiles } from "@/lib/restaurants/restaurant-menu-import-upload";
import { supabase } from "@/lib/supabase";

const IMPORT_KEY = "restaurant-menu-import";
const MENU_KEY = "restaurant-menu";
const SELECT_CLASS = "h-10 rounded-md border bg-background px-3";

const STATUS_KEY: Record<RestaurantMenuImportStatus, string> = {
  pending: "restaurantMenu.import.pending",
  uploading: "restaurantMenu.import.uploading",
  processing: "restaurantMenu.import.processing",
  needs_review: "restaurantMenu.import.needsReview",
  importing: "restaurantMenu.import.importing",
  imported: "restaurantMenu.import.imported",
  failed: "restaurantMenu.import.failed",
  discarded: "restaurantMenu.import.discarded",
};

const CONFIDENCE_KEY: Record<RestaurantMenuImportConfidence, string> = {
  high: "restaurantMenu.import.confidence.high",
  low: "restaurantMenu.import.confidence.low",
  missing: "restaurantMenu.import.confidence.missing",
  ambiguous: "restaurantMenu.import.confidence.ambiguous",
};

type ImportJob = {
  id: string;
  status: RestaurantMenuImportStatus;
  error_code: string | null;
  error_message: string | null;
  review_payload: unknown;
  updated_at?: string;
};

function readReviewPayload(value: unknown): RestaurantMenuImportReviewPayload | null {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed) as unknown;
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const categories = (parsed as { categories?: unknown }).categories;
  if (!Array.isArray(categories)) return null;
  return parsed as RestaurantMenuImportReviewPayload;
}

function refreshDuplicates(payload: RestaurantMenuImportReviewPayload): RestaurantMenuImportReviewPayload {
  return markRestaurantMenuImportDuplicates({
    ...payload,
    categories: payload.categories.map((category) => ({
      ...category,
      items: category.items.map((item) => ({ ...item, duplicate_of: null })),
    })),
  });
}

function mapItems(
  payload: RestaurantMenuImportReviewPayload,
  map: (
    item: RestaurantMenuImportItemDraft,
    category: RestaurantMenuImportCategoryDraft,
  ) => RestaurantMenuImportItemDraft | null,
): RestaurantMenuImportReviewPayload {
  return refreshDuplicates({
    ...payload,
    categories: payload.categories.map((category) => {
      const items = category.items
        .map((item) => map(item, category))
        .filter((item): item is RestaurantMenuImportItemDraft => Boolean(item));
      return {
        ...category,
        items,
        confirmed: items.some((item) => item.confirmed),
      };
    }),
  });
}

function applyPrice(item: RestaurantMenuImportItemDraft, raw: string): RestaurantMenuImportItemDraft {
  const price = raw.trim() ? parseExtractedMenuPrice(raw) : null;
  if (price == null) {
    return {
      ...item,
      base_price: null,
      price_missing: true,
      confirmed: false,
      confidence: item.confidence === "ambiguous" ? "ambiguous" : "missing",
    };
  }
  return {
    ...item,
    base_price: price,
    price_missing: false,
    confidence: item.confidence === "missing" ? "low" : item.confidence,
  };
}

function payloadForSave(payload: RestaurantMenuImportReviewPayload): RestaurantMenuImportReviewPayload {
  return {
    ...payload,
    categories: payload.categories.map((category) => {
      const name = category.name.trim();
      const items = category.items.map((item) => {
        const itemName = item.name.trim();
        const priced = item.base_price != null && !item.price_missing;
        return {
          ...item,
          name: itemName,
          confirmed: item.confirmed && itemName.length > 0 && priced,
        };
      });
      return {
        ...category,
        name,
        items,
        confirmed: name.length > 0 && items.some((item) => item.confirmed),
      };
    }),
  };
}

function confirmedItemCount(payload: RestaurantMenuImportReviewPayload): number {
  return payload.categories.reduce(
    (count, category) => count + category.items.filter((item) => item.confirmed && item.base_price != null && !item.price_missing).length,
    0,
  );
}

export function RestaurantMenuImportPanel({
  companyId,
  draftId,
  items,
  categories,
  canEdit,
  canPublish,
  publishedVersion,
  onEditItem,
}: {
  companyId: string;
  draftId: string | null;
  items: RestaurantMenuItem[];
  categories: RestaurantMenuCategoryRow[];
  canEdit: boolean;
  canPublish: boolean;
  publishedVersion: number | null;
  onEditItem?: (id: string) => void;
}) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [files, setFiles] = useState<File[]>([]);
  const [draft, setDraft] = useState<RestaurantMenuImportReviewPayload | null>(null);
  const [priceText, setPriceText] = useState<Record<string, string>>({});
  const [publishPendingId, setPublishPendingId] = useState<string | null>(null);
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [reviewPage, setReviewPage] = useState(1);
  const [publishPage, setPublishPage] = useState(1);
  const [selectedPublishIds, setSelectedPublishIds] = useState<string[]>([]);
  const imageSaveRef = useRef("");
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

  const errorText = (message: string) => {
    const key = restaurantMenuImportErrorKey(message);
    return key ? t(key) : message;
  };
  const showError = (title: string, message: string) => {
    toast({ title: t(title), description: errorText(message), variant: "destructive" });
  };

  const jobsQuery = useQuery({
    queryKey: [IMPORT_KEY, companyId],
    enabled: Boolean(companyId),
    queryFn: async () => {
      const { data, error } = await supabase.rpc("restaurant_menu_import_list");
      if (error) throw new Error(error.message);
      return restaurantRpcRows<ImportJob>(data);
    },
  });

  const latest = jobsQuery.data?.[0] ?? null;
  const job = latest && latest.status !== "discarded" && latest.status !== "imported" ? latest : null;

  useEffect(() => {
    const payload = job?.status === "needs_review" ? readReviewPayload(job.review_payload) : null;
    setDraft(payload);
    const nextPrices: Record<string, string> = {};
    for (const category of payload?.categories ?? []) {
      for (const item of category.items) {
        nextPrices[item.client_id] = item.base_price == null ? "" : String(item.base_price);
      }
    }
    setPriceText(nextPrices);
  }, [job?.id, job?.status]);

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: [IMPORT_KEY, companyId] });
  };

  const reusableJob = job && (job.status === "pending" || job.status === "uploading" || job.status === "failed")
    ? job
    : null;
  const reviewOpen = Boolean(job && !reusableJob);

  const start = useMutation({
    mutationFn: async () => {
      if (files.length === 0) throw new Error("no_files");
      let jobId = reusableJob?.id ?? "";
      if (reusableJob?.status === "failed") {
        const retried = await supabase.rpc("restaurant_menu_import_retry", { p_job_id: reusableJob.id });
        if (retried.error) throw new Error(retried.error.message);
      }
      if (!jobId && job && reviewOpen) {
        const discarded = await supabase.rpc("restaurant_menu_import_discard", { p_job_id: job.id });
        if (discarded.error) throw new Error(discarded.error.message);
      }
      if (!jobId) {
        const created = await supabase.rpc("restaurant_menu_import_create");
        if (created.error) throw new Error(created.error.message);
        const createdJob = restaurantRpcRows<ImportJob>(created.data)[0];
        if (!createdJob?.id) throw new Error("import_forbidden");
        jobId = createdJob.id;
      }
      await uploadRestaurantMenuImportFiles({ companyId, jobId, files });
      return platformAiRestaurantMenuImportExtract({ companyId, jobId });
    },
    onSuccess: async () => {
      setFiles([]);
      await refresh();
    },
    onError: (error: Error) => showError("restaurantMenu.import.extractFailed", error.message),
    onSettled: () => {
      void refresh();
    },
  });

  const retry = useMutation({
    mutationFn: async () => {
      if (!job) throw new Error("job_forbidden");
      if (job.status === "failed") {
        const retried = await supabase.rpc("restaurant_menu_import_retry", { p_job_id: job.id });
        if (retried.error) throw new Error(retried.error.message);
      }
      if (files.length > 0) {
        await uploadRestaurantMenuImportFiles({ companyId, jobId: job.id, files });
      }
      return platformAiRestaurantMenuImportExtract({ companyId, jobId: job.id });
    },
    onSuccess: () => {
      void refresh();
    },
    onError: (error: Error) => showError("restaurantMenu.import.extractFailed", error.message),
  });

  const loadDraftItems = async (): Promise<RestaurantMenuItem[]> => {
    if (!draftId) return [];
    const { data, error } = await supabase.rpc("restaurant_menu_list_items", { p_menu_version_id: draftId });
    if (error) throw new Error(error.message);
    const rows = (Array.isArray(data) ? data : data ? [data] : []) as Array<{
      product?: RestaurantMenuProductRow;
      profile?: RestaurantItemProfileRow;
    }>;
    return mergeRestaurantMenuItems(
      rows.map((row) => row.profile).filter((row): row is RestaurantItemProfileRow => Boolean(row?.product_id)),
      rows.map((row) => row.product).filter((row): row is RestaurantMenuProductRow => Boolean(row?.id)),
    );
  };

  const includeConfirmedItems = async (names: Set<string>) => {
    const draftItems = await loadDraftItems();
    const ids = draftItems.filter((item) => names.has(item.name) && !item.isPublished).map((item) => item.id);
    if (ids.length > 0) await setItemsPublished(ids, true);
  };

  const persistReviewImages = async (payload: RestaurantMenuImportReviewPayload) => {
    if (!job) return payload;
    const saved = await supabase.rpc("restaurant_menu_import_save_review", {
      p_job_id: job.id,
      p_review_payload: payloadForSave(payload),
    });
    if (saved.error) throw new Error(saved.error.message);
    return payload;
  };

  const saveConfirmedImages = async (payload: RestaurantMenuImportReviewPayload) => {
    if (!draftId) return;
    const draftItems = await loadDraftItems();
    const used = new Set<string>();
    for (const category of payload.categories) {
      for (const reviewItem of category.items) {
        if (!reviewItem.confirmed) continue;
        const match = draftItems.find((item) => item.name === reviewItem.name && !used.has(item.id));
        if (!match) continue;
        used.add(match.id);
        const imageUrls = reviewItem.image_cleared
          ? []
          : isStoredRestaurantMenuImageUrl(reviewItem.image_url)
            ? [reviewItem.image_url!]
            : null;
        if (imageUrls == null) continue;
        const { error } = await supabase.rpc("restaurant_menu_item_image_save", {
          p_product_id: match.id,
          p_image_urls: imageUrls,
        });
        if (error) throw new Error(error.message);
      }
    }
  };

  const setItemsPublished = async (productIds: string[] | null, included: boolean) => {
    if (!draftId) throw new Error("invalid_status");
    const { error } = await supabase.rpc("restaurant_menu_items_set_published", {
      p_menu_version_id: draftId,
      p_product_ids: productIds,
      p_is_published: included,
    });
    if (error) throw new Error(error.message);
  };

  const publishLiveMenu = async () => {
    if (!draftId) throw new Error("invalid_status");
    const { error } = await supabase.rpc("restaurant_menu_publish", { p_version_id: draftId });
    if (error) throw new Error(error.message);
  };

  const confirm = useMutation({
    mutationFn: async () => {
      if (!job || !draft) throw new Error("invalid_status");
      const payload = payloadForSave(draft);
      if (confirmedItemCount(payload) === 0) throw new Error("invalid_price");
      const names = new Set(
        payload.categories.flatMap((category) => category.items.filter((item) => item.confirmed).map((item) => item.name)),
      );
      const saved = await supabase.rpc("restaurant_menu_import_save_review", {
        p_job_id: job.id,
        p_review_payload: payload,
      });
      if (saved.error) throw new Error(saved.error.message);
      const { error } = await supabase.rpc("restaurant_menu_import_confirm", {
        p_job_id: job.id,
        p_confirmation_token: crypto.randomUUID(),
      });
      if (error) throw new Error(error.message);
      await includeConfirmedItems(names);
      await saveConfirmedImages(payload);
    },
    onSuccess: async () => {
      toast({ title: t("restaurantMenu.import.confirmed") });
      await queryClient.invalidateQueries({ queryKey: [MENU_KEY, companyId] });
      await refresh();
    },
    onError: (error: Error) => showError("restaurantMenu.import.confirmFailed", error.message),
  });

  const discard = useMutation({
    mutationFn: async () => {
      if (!job) throw new Error("job_forbidden");
      const { error } = await supabase.rpc("restaurant_menu_import_discard", { p_job_id: job.id });
      if (error) throw new Error(error.message);
    },
    onSuccess: () => {
      toast({ title: t("restaurantMenu.import.discardedDone") });
      void refresh();
    },
    onError: (error: Error) => showError("restaurantMenu.import.saveFailed", error.message),
  });

  const publish = useMutation({
    mutationFn: async () => {
      if (!draftId) throw new Error("invalid_status");
      if (job?.status === "needs_review" && draft) {
        const payload = payloadForSave(draft);
        if (confirmedItemCount(payload) === 0 && items.filter((item) => item.isPublished).length === 0) {
          throw new Error("invalid_price");
        }
        if (confirmedItemCount(payload) > 0) {
          const names = new Set(
            payload.categories.flatMap((category) => category.items.filter((item) => item.confirmed).map((item) => item.name)),
          );
          const saved = await supabase.rpc("restaurant_menu_import_save_review", {
            p_job_id: job.id,
            p_review_payload: payload,
          });
          if (saved.error) throw new Error(saved.error.message);
          const confirmed = await supabase.rpc("restaurant_menu_import_confirm", {
            p_job_id: job.id,
            p_confirmation_token: crypto.randomUUID(),
          });
          if (confirmed.error) throw new Error(confirmed.error.message);
          await includeConfirmedItems(names);
          await saveConfirmedImages(payload);
        }
      }
      if (selectedPublishIds.length > 0) {
        await setItemsPublished(selectedPublishIds, true);
      }
      const draftItems = await loadDraftItems();
      if (draftItems.filter((item) => item.isPublished).length === 0) throw new Error("invalid_price");
      await publishLiveMenu();
    },
    onSuccess: async () => {
      toast({ title: t("restaurantMenu.published") });
      setSelectedPublishIds([]);
      await queryClient.invalidateQueries({ queryKey: [MENU_KEY, companyId] });
      await queryClient.invalidateQueries({ queryKey: ["restaurant-pos"] });
    },
    onError: (error: Error) => showError("restaurantMenu.publishFailed", error.message),
  });

  const setItemIncluded = async (item: RestaurantMenuItem, included: boolean) => {
    if (!draftId || !canEdit) return;
    setPublishPendingId(item.id);
    try {
      await setItemsPublished([item.id], included);
      if (canPublish) await publishLiveMenu();
      await queryClient.invalidateQueries({ queryKey: [MENU_KEY, companyId] });
      await queryClient.invalidateQueries({ queryKey: ["restaurant-pos"] });
    } catch (error) {
      showError("restaurantMenu.saveFailed", error instanceof Error ? error.message : "save_failed");
    } finally {
      setPublishPendingId(null);
    }
  };

  const deleteDraftItem = async (item: RestaurantMenuItem) => {
    if (!canEdit || item.isPublished) return;
    setPublishPendingId(item.id);
    const { error } = await supabase.rpc("restaurant_menu_item_archive", { p_product_id: item.id });
    setPublishPendingId(null);
    if (error) {
      showError("restaurantMenu.saveFailed", error.message);
      return;
    }
    const remaining = await loadDraftItems();
    if (canPublish && remaining.some((item) => item.isPublished)) await publishLiveMenu();
    await queryClient.invalidateQueries({ queryKey: [MENU_KEY, companyId] });
    await queryClient.invalidateQueries({ queryKey: ["restaurant-pos"] });
  };

  const deleteSelectedUnpublished = async () => {
    if (!canEdit) return;
    const selected = items.filter((item) => selectedPublishIds.includes(item.id));
    if (selected.some((item) => item.isPublished)) return;
    const targets = selected.filter((item) => !item.isPublished);
    if (targets.length === 0) return;
    setPublishPendingId(targets[0]?.id ?? null);
    try {
      for (const item of targets) {
        const { error } = await supabase.rpc("restaurant_menu_item_archive", { p_product_id: item.id });
        if (error) throw new Error(error.message);
      }
      setSelectedPublishIds((current) => current.filter((id) => !targets.some((item) => item.id === id)));
      const remaining = await loadDraftItems();
      if (canPublish && remaining.some((item) => item.isPublished)) await publishLiveMenu();
      await queryClient.invalidateQueries({ queryKey: [MENU_KEY, companyId] });
      await queryClient.invalidateQueries({ queryKey: ["restaurant-pos"] });
    } catch (error) {
      showError("restaurantMenu.saveFailed", error instanceof Error ? error.message : "save_failed");
    } finally {
      setPublishPendingId(null);
    }
  };

  const busy = start.isPending || retry.isPending || confirm.isPending || discard.isPending || publish.isPending || Boolean(publishPendingId);
  const canRetry = job?.status === "failed" || job?.status === "pending" || job?.status === "uploading";
  const includedCount = items.filter((item) => item.isPublished).length;
  const reviewCategories = draft?.categories ?? [];
  const visibleReviewCategories = reviewCategories.filter((category) => categoryFilter === "all" || category.name === categoryFilter);
  const visiblePublishItems = (() => {
    const filtered = items.filter((item) => {
      if (categoryFilter === "all") return true;
      const categoryName = categories.find((category) => category.id === item.categoryId)?.name ?? "";
      return categoryName === categoryFilter;
    });
    const ordered: RestaurantMenuItem[] = [];
    for (const category of categories) {
      ordered.push(...filtered.filter((item) => item.categoryId === category.id));
    }
    ordered.push(...filtered.filter((item) => !item.categoryId || !categories.some((category) => category.id === item.categoryId)));
    return ordered;
  })();
  const categoryChips = [...new Set((reviewCategories.length > 0 ? reviewCategories.map((category) => category.name) : categories.map((category) => category.name)).filter(Boolean))];
  const publishedCount = items.filter((item) => item.isPublished).length;
  const unpublishedCount = items.length - publishedCount;
  const visiblePublishSelectionCount = visiblePublishItems.filter((item) => selectedPublishIds.includes(item.id)).length;
  const visibleReviewSelectionCount = job?.status === "needs_review"
    ? visibleReviewCategories.reduce((count, category) => count + category.items.filter((item) => item.confirmed).length, 0)
    : 0;
  const visibleSelectionCount = visiblePublishSelectionCount + visibleReviewSelectionCount;

  useEffect(() => {
    setReviewPage(1);
    setPublishPage(1);
  }, [categoryFilter]);

  const missingSizeSignature = items.flatMap((item) => (
    (sizesByItem[item.id] ?? []).filter((size) => !size.imageUrl).map((size) => `${item.id}:${size.id}`)
  )).join("|");

  useEffect(() => {
    if (!canEdit || !companyId || !missingSizeSignature) return;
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
  }, [canEdit, companyId, missingSizeSignature]);

  const reviewEntries = useMemo(() => (
    visibleReviewCategories.flatMap((category) => category.items.map((item) => ({ category, item })))
  ), [visibleReviewCategories]);
  const pagedReviewEntries = restaurantMenuPageSlice(reviewEntries, reviewPage);
  const pagedReviewCategories = useMemo(() => {
    const groups: Array<{ category: RestaurantMenuImportCategoryDraft; items: RestaurantMenuImportItemDraft[] }> = [];
    for (const entry of pagedReviewEntries) {
      const last = groups[groups.length - 1];
      if (!last || last.category.client_id !== entry.category.client_id) {
        groups.push({ category: entry.category, items: [entry.item] });
      } else {
        last.items.push(entry.item);
      }
    }
    return groups;
  }, [pagedReviewEntries]);

  const pagedPublishItems = restaurantMenuPageSlice(visiblePublishItems, publishPage);
  const groupedPublishItems = useMemo(() => {
    const groups: Array<{ id: string; name: string; items: RestaurantMenuItem[] }> = [];
    for (const category of categories) {
      const categoryItems = pagedPublishItems.filter((item) => item.categoryId === category.id);
      if (categoryItems.length > 0) groups.push({ id: category.id, name: category.name, items: categoryItems });
    }
    const uncategorized = pagedPublishItems.filter((item) => !item.categoryId || !categories.some((category) => category.id === item.categoryId));
    if (uncategorized.length > 0) {
      groups.push({ id: "none", name: t("restaurantMenu.noCategory"), items: uncategorized });
    }
    return groups;
  }, [categories, pagedPublishItems, t]);

  const selectVisibleReview = (confirmed: boolean) => {
    if (!draft) return;
    setDraft(mapItems(draft, (item, owner) => {
      if (categoryFilter !== "all" && owner.name !== categoryFilter) return item;
      return {
        ...item,
        confirmed: confirmed && item.base_price != null && !item.price_missing,
      };
    }));
  };

  const selectVisiblePublishItems = (selected: boolean) => {
    const visibleIds = new Set(visiblePublishItems.map((item) => item.id));
    setSelectedPublishIds((current) => {
      if (!selected) return current.filter((id) => !visibleIds.has(id));
      const next = [...current];
      for (const id of visibleIds) {
        if (!next.includes(id)) next.push(id);
      }
      return next;
    });
  };

  const markFilteredCategoryOnly = async () => {
    if (draft) {
      setDraft(mapItems(draft, (item, owner) => ({
        ...item,
        confirmed: (categoryFilter === "all" || owner.name === categoryFilter) && item.base_price != null && !item.price_missing,
      })));
    }
    if (!canEdit || !draftId) return;
    const includeIds = items.filter((item) => {
      const categoryName = categories.find((category) => category.id === item.categoryId)?.name ?? "";
      return (categoryFilter === "all" || categoryName === categoryFilter) && !item.isPublished;
    }).map((item) => item.id);
    const excludeIds = items.filter((item) => {
      const categoryName = categories.find((category) => category.id === item.categoryId)?.name ?? "";
      return categoryFilter !== "all" && categoryName !== categoryFilter && item.isPublished;
    }).map((item) => item.id);
    setPublishPendingId(includeIds[0] ?? excludeIds[0] ?? null);
    try {
      if (includeIds.length > 0) await setItemsPublished(includeIds, true);
      if (excludeIds.length > 0) await setItemsPublished(excludeIds, false);
      await queryClient.invalidateQueries({ queryKey: [MENU_KEY, companyId] });
    } catch (error) {
      showError("restaurantMenu.saveFailed", error instanceof Error ? error.message : "save_failed");
    } finally {
      setPublishPendingId(null);
    }
  };

  const reviewImageSignature = draft?.categories.flatMap((category) => (
    category.items.map((item) => `${item.client_id}:${item.name}:${item.image_url ?? ""}:${item.image_cleared ? "1" : "0"}`)
  )).join("|") ?? "";

  useEffect(() => {
    if (!canEdit || !draft || job?.status !== "needs_review") return;
    const signature = `${job.id}:${reviewImageSignature}`;
    if (imageSaveRef.current === signature) return;
    imageSaveRef.current = signature;
    let active = true;
    const pending = draft.categories.flatMap((category) => (
      category.items
        .filter((item) => item.name.trim() && !item.image_cleared && !item.image_url)
        .map((item) => ({ clientId: item.client_id, name: item.name.trim(), category: category.name }))
    ));
    void (async () => {
      for (const item of pending) {
        try {
          const dataUrl = await loadRestaurantMenuFoodImage(companyId, item.name, item.category, item.clientId);
          const imageUrl = await uploadRestaurantMenuFoodImage(companyId, dataUrl, item.name, item.clientId);
          if (!active) return;
          let saved: RestaurantMenuImportReviewPayload | null = null;
          setDraft((current) => {
            if (!current) return current;
            saved = mapItems(current, (entry) => (
              entry.client_id === item.clientId ? { ...entry, image_url: imageUrl, image_cleared: false } : entry
            ));
            return saved;
          });
          if (saved) await persistReviewImages(saved).catch(() => undefined);
        } catch {
          // Keep the loading card on the fallback image and try again on the next review load.
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [canEdit, companyId, job?.id, job?.status, reviewImageSignature]);

  useEffect(() => {
    if (!canEdit || !draft || !job || job.status !== "needs_review") return;
    const timer = window.setTimeout(() => {
      void persistReviewImages(draft).catch(() => undefined);
    }, 700);
    return () => window.clearTimeout(timer);
  }, [canEdit, draft, job?.id, job?.status]);

  const editingCategory = draft?.categories.find((category) => category.items.some((item) => item.client_id === editingItemId)) ?? null;
  const editingItem = editingCategory?.items.find((item) => item.client_id === editingItemId) ?? null;

  const applyImportEdit = async (edit: RestaurantMenuImportItemEdit) => {
    if (!draft || !editingItem || !editingCategory) return;
    const priced = edit.basePrice != null;
    let next = mapItems(draft, (entry) => (
      entry.client_id === editingItem.client_id
        ? {
            ...entry,
            name: edit.name || entry.name,
            description: edit.description,
            item_number: edit.itemNumber,
            base_price: edit.basePrice,
            price_missing: !priced,
            confirmed: entry.confirmed && priced,
            image_url: edit.imageUrl,
            image_cleared: edit.imageCleared,
            variants: edit.variants,
            modifiers: edit.modifiers,
          }
        : entry
    ));
    if (edit.categoryId && edit.categoryId !== editingCategory.client_id) {
      let moving: RestaurantMenuImportItemDraft | null = null;
      const stripped = next.categories.map((entry) => ({
        ...entry,
        items: entry.items.filter((candidate) => {
          if (candidate.client_id !== editingItem.client_id) return true;
          moving = { ...candidate, duplicate_of: null };
          return false;
        }),
      }));
      if (moving) {
        const moved = moving;
        next = refreshDuplicates({
          ...next,
          categories: stripped.map((entry) => (
            entry.client_id === edit.categoryId ? { ...entry, items: [...entry.items, moved] } : entry
          )),
        });
      }
    }
    setDraft(next);
    setPriceText((current) => ({
      ...current,
      [editingItem.client_id]: edit.basePrice == null ? "" : String(edit.basePrice),
    }));
    setEditingItemId(null);
    await persistReviewImages(next).catch((error: Error) => showError("restaurantMenu.import.saveFailed", error.message));
  };

  return (
    <section className="grid gap-2">
      <div className="grid gap-2 rounded-lg border border-border/70 bg-card px-3 py-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <h2 className="text-sm font-semibold">{t("restaurantMenu.import.title")}</h2>
          <dl className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <div className="flex items-baseline gap-1.5">
              <dd className="text-sm font-semibold tabular-nums">{items.length}</dd>
              <dt className="text-xs text-muted-foreground">{t("restaurantMenu.import.summary.total")}</dt>
            </div>
            <div className="flex items-baseline gap-1.5">
              <dd className="text-sm font-semibold tabular-nums">{publishedCount}</dd>
              <dt className="text-xs text-muted-foreground">{t("restaurantMenu.import.summary.published")}</dt>
            </div>
            <div className="flex items-baseline gap-1.5">
              <dd className="text-sm font-semibold tabular-nums">{unpublishedCount}</dd>
              <dt className="text-xs text-muted-foreground">{t("restaurantMenu.import.summary.unpublished")}</dt>
            </div>
          </dl>
          {job ? (
            <p className="text-xs text-muted-foreground">
              {t("restaurantMenu.import.statusLabel")}: {t(STATUS_KEY[job.status])}
            </p>
          ) : null}
          <div className="ms-auto flex min-w-0 flex-wrap items-center gap-2">
            <Label htmlFor="restaurant-menu-import-files" className="sr-only w-px">{t("restaurantMenu.import.chooseFiles")}</Label>
            <RestaurantFilePicker
              id="restaurant-menu-import-files"
              compact
              multiple
              accept="image/jpeg,image/png,image/webp,application/pdf,.jpg,.jpeg,.png,.webp,.pdf"
              disabled={busy}
              files={files}
              onFiles={setFiles}
            />
            <Button type="button" className="h-8" disabled={busy || files.length === 0} onClick={() => start.mutate()}>
              {t("restaurantMenu.import.start")}
            </Button>
            {job && job.status !== "needs_review" && canRetry ? (
              <Button type="button" variant="outline" className="h-8" disabled={busy} onClick={() => retry.mutate()}>
                {t("restaurantMenu.import.retry")}
              </Button>
            ) : null}
            {job && job.status !== "needs_review" ? (
              <Button type="button" variant="outline" className="h-8" disabled={busy} onClick={() => discard.mutate()}>
                {t("restaurantMenu.import.discard")}
              </Button>
            ) : null}
            {job?.status === "needs_review" && !draft ? (
              <Button type="button" variant="outline" className="h-8" disabled={busy} onClick={() => discard.mutate()}>
                {t("restaurantMenu.import.discard")}
              </Button>
            ) : null}
          </div>
        </div>
        {reviewOpen ? (
          <p className="text-xs text-muted-foreground">{t("restaurantMenu.import.uploadLocked")}</p>
        ) : null}
      </div>

      {jobsQuery.error ? (
        <Alert variant="destructive">
          <AlertDescription>{errorText((jobsQuery.error as Error).message)}</AlertDescription>
        </Alert>
      ) : null}

      {latest?.status === "imported" && !job ? (
        <p className="text-xs text-muted-foreground">{t("restaurantMenu.import.imported")}</p>
      ) : null}

      {job?.status === "failed" && (job.error_code || job.error_message) ? (
        <Alert variant="destructive">
          <AlertDescription>{errorText(job.error_message || job.error_code || "")}</AlertDescription>
        </Alert>
      ) : null}
      {job && (job.status === "processing" || start.isPending || retry.isPending) ? (
        <p className="text-xs text-muted-foreground">{t("restaurantMenu.import.processing")}</p>
      ) : null}

      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-background/95 px-2 py-1.5 backdrop-blur">
        <div className="flex min-w-0 flex-1 flex-wrap gap-1.5">
          <button
            type="button"
            className={`h-8 shrink-0 rounded-full border px-3 text-sm ${categoryFilter === "all" ? "border-primary bg-primary text-primary-foreground" : "border-border/80 bg-background"}`}
            onClick={() => setCategoryFilter("all")}
          >
            {t("restaurantMenu.import.allCategories")}
          </button>
          {categoryChips.map((categoryName) => (
            <button
              key={categoryName}
              type="button"
              className={`h-8 shrink-0 rounded-full border px-3 text-sm ${categoryFilter === categoryName ? "border-primary bg-primary text-primary-foreground" : "border-border/80 bg-background"}`}
              onClick={() => setCategoryFilter(categoryName)}
            >
              {categoryName}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" className="h-8" disabled={busy} onClick={() => {
            if (draft) selectVisibleReview(true);
            selectVisiblePublishItems(true);
          }}>
            {t("restaurantMenu.import.selectAll")}
          </Button>
          {visibleReviewSelectionCount > 0 && visiblePublishSelectionCount === 0 ? (
            <Button type="button" variant="outline" className="h-8" disabled={busy} onClick={() => selectVisibleReview(false)}>
              {t("restaurantMenu.import.clearSelection")}
            </Button>
          ) : null}
          {canEdit && visiblePublishItems.some((item) => selectedPublishIds.includes(item.id) && !item.isPublished) && !items.some((item) => selectedPublishIds.includes(item.id) && item.isPublished) ? (
            <Button type="button" variant="outline" className="h-8 text-destructive" disabled={busy} onClick={() => void deleteSelectedUnpublished()}>
              {t(categoryFilter === "all" ? "restaurantMenu.import.clearAll" : "restaurantMenu.import.clearCategory")}
            </Button>
          ) : null}
          {items.some((item) => selectedPublishIds.includes(item.id) && item.isPublished) ? (
            <p className="text-xs text-muted-foreground">{t("restaurantMenu.import.deleteNeedsUnpublish")}</p>
          ) : null}
          {categoryFilter !== "all" ? (
            <Button type="button" variant="outline" className="h-8" disabled={busy} onClick={() => void markFilteredCategoryOnly()}>
              {t("restaurantMenu.import.markCategoryOnly")}
            </Button>
          ) : null}
          {job?.status === "needs_review" && draft ? (
            <Button type="button" className="h-8" disabled={busy || confirmedItemCount(draft) === 0} onClick={() => confirm.mutate()}>
              {t("restaurantMenu.import.confirm")}
            </Button>
          ) : null}
          {canEdit && selectedPublishIds.some((id) => items.some((item) => item.id === id && item.isPublished)) ? (
            <Button
              type="button"
              variant="outline"
              className="h-8"
              disabled={busy}
              onClick={() => {
                void (async () => {
                  const ids = items.filter((item) => selectedPublishIds.includes(item.id) && item.isPublished).map((item) => item.id);
                  if (ids.length === 0) return;
                  setPublishPendingId(ids[0] ?? null);
                  try {
                    await setItemsPublished(ids, false);
                    if (canPublish) await publishLiveMenu();
                    await queryClient.invalidateQueries({ queryKey: [MENU_KEY, companyId] });
                    await queryClient.invalidateQueries({ queryKey: ["restaurant-pos"] });
                  } catch (error) {
                    showError("restaurantMenu.saveFailed", error instanceof Error ? error.message : "save_failed");
                  } finally {
                    setPublishPendingId(null);
                  }
                })();
              }}
            >
              {t("restaurantMenu.import.stopPublishing")}
            </Button>
          ) : null}
          {canPublish ? (
            <Button
              type="button"
              className="h-8"
              title={publishedVersion ? t("restaurantMenu.publishReplaces", { version: publishedVersion }) : undefined}
              disabled={busy || !draftId || (includedCount === 0 && selectedPublishIds.length === 0 && (!draft || confirmedItemCount(draft) === 0))}
              onClick={() => publish.mutate()}
            >
              {t("restaurantMenu.publish")}
            </Button>
          ) : null}
        </div>
      </div>

      {job?.status === "needs_review" && draft ? (
        <div className="grid gap-3">
          <p className="text-xs text-muted-foreground">{t("restaurantMenu.import.reviewHint")} {t("restaurantMenu.import.confirmHint")}</p>
          {draft.categories.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("restaurantMenu.import.reviewEmpty")}</p>
          ) : null}
          {pagedReviewCategories.map(({ category, items: categoryItems }) => (
            <div key={category.client_id} className="grid gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Checkbox
                  id={`import-category-${category.client_id}`}
                  checked={category.confirmed}
                  disabled={busy}
                  onCheckedChange={(checked) => {
                    const next = checked === true;
                    setDraft(mapItems(draft, (item, owner) => (
                      owner.client_id === category.client_id
                        ? {
                            ...item,
                            confirmed: next && item.base_price != null && !item.price_missing,
                          }
                        : item
                    )));
                  }}
                />
                <Label htmlFor={`import-category-${category.client_id}`} className="sr-only w-px">{t("restaurantMenu.import.confirmCategory")}</Label>
                <Button
                  type="button"
                  variant="outline"
                  className="h-8"
                  disabled={busy}
                  onClick={() => {
                    setDraft(mapItems(draft, (item, owner) => ({
                      ...item,
                      confirmed: owner.client_id === category.client_id && item.base_price != null && !item.price_missing,
                    })));
                  }}
                >
                  {t("restaurantMenu.import.markCategoryOnly")}
                </Button>
                <Input
                  aria-label={t("restaurantMenu.name")}
                  className="h-9 max-w-xs"
                  value={category.name}
                  disabled={busy}
                  onChange={(event) => {
                    const name = event.target.value;
                    setDraft({
                      ...draft,
                      categories: draft.categories.map((entry) => (
                        entry.client_id === category.client_id ? { ...entry, name } : entry
                      )),
                    });
                  }}
                />
              </div>
              <div className={MENU_ITEM_GRID_CLASS}>
              {categoryItems.map((item) => (
                <article key={item.client_id} className={`flex h-full w-full min-w-0 flex-col overflow-hidden rounded-xl border bg-card md:max-w-[18.75rem] ${menuPublicationCardClass(item.confirmed)}`}>
                  <div className="relative aspect-[4/3] w-full bg-muted/45">
                    <RestaurantMenuFoodImage
                      companyId={companyId}
                      name={item.name}
                      category={category.name}
                      productId={item.client_id}
                      uploadedSrc={item.image_url}
                      cleared={Boolean(item.image_cleared)}
                      enabled={canEdit}
                    />
                    <label className="absolute start-2 top-2 flex items-center gap-2 rounded-full bg-background/90 px-2 py-1 text-xs shadow-sm">
                      <Checkbox
                        id={`import-item-${item.client_id}`}
                        checked={item.confirmed}
                        disabled={busy || item.base_price == null || item.price_missing}
                        onCheckedChange={(checked) => {
                          const next = checked === true && item.base_price != null && !item.price_missing;
                          setDraft(mapItems(draft, (entry) => (
                            entry.client_id === item.client_id ? { ...entry, confirmed: next } : entry
                          )));
                        }}
                      />
                      <span>{t(item.confirmed ? "restaurantMenu.import.selectedToAdd" : "restaurantMenu.import.confirmItem")}</span>
                    </label>
                  </div>
                  <div className="grid min-w-0 flex-1 gap-2 p-3">
                    <div className="flex flex-wrap items-center gap-1">
                      <Badge variant={item.confidence === "high" ? "secondary" : "outline"}>
                        {t(CONFIDENCE_KEY[item.confidence])}
                      </Badge>
                      {item.price_missing ? <Badge variant="destructive">{t("restaurantMenu.import.missingPrice")}</Badge> : null}
                      {item.duplicate_of ? <Badge variant="outline">{t("restaurantMenu.import.duplicate")}</Badge> : null}
                    </div>
                    <Input
                      id={`import-name-${item.client_id}`}
                      aria-label={t("restaurantMenu.name")}
                      className="h-9"
                      value={item.name}
                      disabled={busy}
                      onChange={(event) => {
                        const name = event.target.value;
                        setDraft(mapItems(draft, (entry) => (
                          entry.client_id === item.client_id ? { ...entry, name } : entry
                        )));
                      }}
                    />
                    <Input
                      id={`import-price-${item.client_id}`}
                      aria-label={t("restaurantMenu.price")}
                      className="h-9"
                      inputMode="decimal"
                      value={priceText[item.client_id] ?? ""}
                      disabled={busy}
                      onChange={(event) => {
                        const text = event.target.value;
                        setPriceText((current) => ({ ...current, [item.client_id]: text }));
                        setDraft(mapItems(draft, (entry) => (
                          entry.client_id === item.client_id ? applyPrice(entry, text) : entry
                        )));
                      }}
                    />
                    {item.price_missing ? (
                      <p className="text-xs text-muted-foreground">{t("restaurantMenu.import.noPriceConfirm")}</p>
                    ) : null}
                    <Textarea
                      id={`import-description-${item.client_id}`}
                      aria-label={t("restaurantMenu.description")}
                      className="min-h-16"
                      value={item.description ?? ""}
                      disabled={busy}
                      onChange={(event) => {
                        const description = event.target.value.trim() ? event.target.value : null;
                        setDraft(mapItems(draft, (entry) => (
                          entry.client_id === item.client_id ? { ...entry, description } : entry
                        )));
                      }}
                    />
                    <select
                      id={`import-move-${item.client_id}`}
                      aria-label={t("restaurantMenu.import.moveCategory")}
                      className={`${SELECT_CLASS} h-9`}
                      value={category.client_id}
                      disabled={busy || draft.categories.length < 2}
                      onChange={(event) => {
                        const targetId = event.target.value;
                        if (targetId === category.client_id) return;
                        let moving: RestaurantMenuImportItemDraft | null = null;
                        const stripped = draft.categories.map((entry) => ({
                          ...entry,
                          items: entry.items.filter((candidate) => {
                            if (candidate.client_id !== item.client_id) return true;
                            moving = { ...candidate, duplicate_of: null };
                            return false;
                          }),
                        }));
                        if (!moving) return;
                        const moved = moving;
                        setDraft(refreshDuplicates({
                          ...draft,
                          categories: stripped.map((entry) => (
                            entry.client_id === targetId
                              ? { ...entry, items: [...entry.items, moved] }
                              : entry
                          )),
                        }));
                      }}
                    >
                      {draft.categories.map((entry) => (
                        <option key={entry.client_id} value={entry.client_id}>{entry.name}</option>
                      ))}
                    </select>
                    {item.variants.length > 0 ? (
                      <p className="text-xs text-muted-foreground">
                        {t("restaurantMenu.import.variants")}: {item.variants.map((group) => group.group_name).join(", ")}
                      </p>
                    ) : null}
                    {item.modifiers.length > 0 ? (
                      <p className="text-xs text-muted-foreground">
                        {t("restaurantMenu.import.modifiers")}: {item.modifiers.map((group) => group.group_name).join(", ")}
                      </p>
                    ) : null}
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        className="h-8 flex-1"
                        disabled={busy}
                        onClick={() => setEditingItemId(item.client_id)}
                      >
                        {t("restaurantMenu.import.editItem")}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        className="h-8"
                        disabled={busy}
                        onClick={() => {
                          setDraft(mapItems(draft, (entry) => (entry.client_id === item.client_id ? null : entry)));
                        }}
                      >
                        {t("restaurantMenu.import.removeItem")}
                      </Button>
                    </div>
                  </div>
                </article>
              ))}
              </div>
            </div>
          ))}
          <RestaurantMenuPager page={reviewPage} total={reviewEntries.length} onPageChange={setReviewPage} />
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={busy || confirmedItemCount(draft) === 0} onClick={() => confirm.mutate()}>
              {t("restaurantMenu.import.confirm")}
            </Button>
            <Button type="button" variant="outline" disabled={busy} onClick={() => discard.mutate()}>
              {t("restaurantMenu.import.discard")}
            </Button>
          </div>
          {confirmedItemCount(draft) === 0 ? (
            <p className="text-xs text-muted-foreground">{t("restaurantMenu.import.noneConfirmed")}</p>
          ) : null}
        </div>
      ) : null}

      {draftId ? (
        <div className="grid gap-2">
          {canPublish ? null : (
            <p className="text-xs text-muted-foreground">{t("restaurantMenu.publishReadOnly")}</p>
          )}
          {items.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("restaurantMenu.itemsEmpty")}</p>
          ) : (
            <div className="grid gap-3">
              {groupedPublishItems.map((group) => (
                <section key={group.id} className="grid gap-2">
                  <h2 className="text-sm font-semibold">{group.name}</h2>
                  <div className={MENU_ITEM_GRID_CLASS}>
                    {group.items.map((item) => (
                      <article key={item.id} className={`flex h-full w-full min-w-0 flex-col overflow-hidden rounded-xl border bg-card md:max-w-[18.75rem] ${menuPublicationCardClass(item.isPublished)}`}>
                        <div className="relative aspect-[4/3] w-full bg-muted/45">
                          <RestaurantMenuSizeCarousel
                            companyId={companyId}
                            itemName={item.name}
                            category={group.id === "none" ? "" : group.name}
                            uploadedSrc={item.imageUrls[0]}
                            cleared={item.imageCleared}
                            enabled={canEdit}
                            sizes={sizesByItem[item.id] ?? []}
                            basePrice={catalogOfferSellingPrice(item.basePrice, item)}
                            currency={item.currency}
                          />
                          <label className="absolute start-2 top-2 flex items-center gap-2 rounded-full bg-background/90 px-2 py-1 text-xs shadow-sm">
                            <Checkbox
                              checked={selectedPublishIds.includes(item.id)}
                              disabled={!canEdit || busy}
                              onCheckedChange={(checked) => {
                                setSelectedPublishIds((current) => (
                                  checked === true
                                    ? [...current.filter((id) => id !== item.id), item.id]
                                    : current.filter((id) => id !== item.id)
                                ));
                              }}
                            />
                            <span>{t("restaurantMenu.import.markItem")}</span>
                          </label>
                        </div>
                        <div className="grid gap-2 p-3">
                          <h4 className="line-clamp-2 text-base font-semibold">{item.name}</h4>
                          {item.description.trim() ? (
                            <p className="line-clamp-2 text-sm text-muted-foreground">{item.description}</p>
                          ) : null}
                          <p className="text-lg font-semibold tabular-nums" dir="ltr">
                            <OfferPriceText
                              price={catalogOfferSellingPrice(item.basePrice, item)}
                              originalPrice={catalogOfferOriginalPrice(item.basePrice, item)}
                              offerEnabled={item.offerEnabled}
                              format={(amount) => `${amount.toFixed(2)} ${item.currency}`.trim()}
                            />
                          </p>
                          {(sizesByItem[item.id] ?? []).length > 0 ? (
                            <RestaurantMenuSizePrices
                              sizes={sizesByItem[item.id] ?? []}
                              basePrice={catalogOfferSellingPrice(item.basePrice, item)}
                              currency={item.currency}
                            />
                          ) : null}
                          <RestaurantMenuExtras extras={extrasByItem[item.id] ?? []} currency={item.currency} />
                          <p className="truncate text-xs text-muted-foreground">{group.name}</p>
                          <button
                            type="button"
                            disabled={!canEdit || busy}
                            onClick={() => void setItemIncluded(item, !item.isPublished)}
                            className={`h-8 rounded-md text-sm font-medium ${item.isPublished ? "bg-emerald-600 text-white" : "bg-zinc-700 text-white"}`}
                          >
                            {t(item.isPublished ? "restaurantMenu.import.stopPublishing" : "restaurantMenu.import.publishItem")}
                          </button>
                          {canEdit && onEditItem ? (
                            <Button type="button" variant="outline" className="h-8" onClick={() => onEditItem(item.id)}>
                              {t("restaurantMenu.edit")}
                            </Button>
                          ) : null}
                          {canEdit && !item.isPublished ? (
                            <Button
                              type="button"
                              variant="outline"
                              className="h-8 text-destructive"
                              disabled={busy}
                              onClick={() => void deleteDraftItem(item)}
                            >
                              {t("restaurantMenu.deleteItem")}
                            </Button>
                          ) : null}
                        </div>
                      </article>
                    ))}
                  </div>
                </section>
              ))}
              <RestaurantMenuPager page={publishPage} total={visiblePublishItems.length} onPageChange={setPublishPage} />
            </div>
          )}
        </div>
      ) : null}
      <RestaurantMenuImportItemEditor
        item={editingItem}
        categories={draft?.categories ?? []}
        categoryId={editingCategory?.client_id ?? ""}
        priceText={editingItem ? (priceText[editingItem.client_id] ?? "") : ""}
        open={Boolean(editingItem)}
        onClose={() => setEditingItemId(null)}
        onSave={(edit) => void applyImportEdit(edit)}
      />
    </section>
  );
}
