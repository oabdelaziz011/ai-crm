import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ProductImageEditor } from "@/components/products/product-image-editor";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { parseExtractedMenuPrice } from "@/lib/restaurants/restaurant-menu-import";
import type {
  RestaurantMenuImportCategoryDraft,
  RestaurantMenuImportGroupDraft,
  RestaurantMenuImportItemDraft,
} from "@/lib/restaurants/restaurant-menu-import";

const SELECT_CLASS = "h-10 rounded-md border bg-background px-3";

export type RestaurantMenuImportItemEdit = {
  name: string;
  description: string | null;
  itemNumber: string | null;
  basePrice: number | null;
  categoryId: string;
  imageUrl: string | null;
  imageCleared: boolean;
  variants: RestaurantMenuImportGroupDraft[];
  modifiers: RestaurantMenuImportGroupDraft[];
};

const SizeEditor = forwardRef<{ flush: () => RestaurantMenuImportGroupDraft[] | null }, {
  groups: RestaurantMenuImportGroupDraft[];
  basePrice: number | null;
  onChange: (groups: RestaurantMenuImportGroupDraft[]) => void;
}>(function SizeEditor({
  groups,
  basePrice,
  onChange,
}, ref) {
  const { t } = useTranslation("common");
  const [name, setName] = useState("");
  const [price, setPrice] = useState(basePrice == null ? "" : String(basePrice));
  const [nameError, setNameError] = useState<string | null>(null);
  const [priceDrafts, setPriceDrafts] = useState<Record<number, string>>({});
  const options = groups.flatMap((group) => group.options);

  const writeSizes = (nextOptions: RestaurantMenuImportGroupDraft["options"]) => {
    onChange(nextOptions.length === 0 ? [] : [{ group_name: t("restaurantMenu.sizesGroup"), options: nextOptions }]);
  };

  const addSize = (quietEmpty = false): RestaurantMenuImportGroupDraft[] | null => {
    const trimmed = name.trim();
    if (!trimmed) {
      if (quietEmpty) return groups;
      setNameError(t("restaurantMenu.sizeNameRequired"));
      return null;
    }
    const selling = price.trim() ? parseExtractedMenuPrice(price) : basePrice;
    if (selling == null) return null;
    const delta = Math.round((selling - (basePrice ?? 0)) * 100) / 100;
    const next = [{ group_name: t("restaurantMenu.sizesGroup"), options: [...options, { name: trimmed, confidence: "high" as const, price_delta: delta }] }];
    writeSizes(next[0]?.options ?? []);
    setName("");
    setNameError(null);
    setPrice(basePrice == null ? "" : String(basePrice));
    return next;
  };

  useImperativeHandle(ref, () => ({
    flush: () => addSize(true),
  }));

  return (
    <div className="grid gap-3">
      <div>
        <h3 className="text-sm font-semibold">{t("restaurantMenu.sizes")}</h3>
        <p className="text-sm text-muted-foreground">{t("restaurantMenu.sizesHint")}</p>
      </div>
      {options.length === 0 ? <p className="text-sm text-muted-foreground">{t("restaurantMenu.sizesEmpty")}</p> : null}
      {options.map((option, optionIndex) => (
        <div key={`${option.name}-${optionIndex}`} className="grid gap-2 rounded-lg border border-border/70 p-3 sm:grid-cols-[minmax(0,1fr)_8rem_auto]">
          <Input
            aria-label={t("restaurantMenu.sizeName")}
            value={option.name}
            onChange={(event) => {
              const nextName = event.target.value;
              writeSizes(options.map((candidate, index) => (index === optionIndex ? { ...candidate, name: nextName } : candidate)));
            }}
          />
          <Input
            aria-label={t("restaurantMenu.sizePrice")}
            inputMode="decimal"
            value={priceDrafts[optionIndex] ?? String(Math.round(((basePrice ?? 0) + (option.price_delta ?? option.price ?? 0)) * 100) / 100)}
            onChange={(event) => {
              const nextPrice = event.target.value;
              setPriceDrafts((current) => ({ ...current, [optionIndex]: nextPrice }));
              const selling = nextPrice.trim() ? parseExtractedMenuPrice(nextPrice) : null;
              if (selling == null) return;
              const delta = Math.round((selling - (basePrice ?? 0)) * 100) / 100;
              writeSizes(options.map((candidate, index) => (
                index === optionIndex ? { ...candidate, price_delta: delta, price: undefined } : candidate
              )));
            }}
          />
          <Button type="button" variant="ghost" onClick={() => writeSizes(options.filter((_, index) => index !== optionIndex))}>
            {t("restaurantMenu.deleteOption")}
          </Button>
        </div>
      ))}
      <div className="grid min-w-0 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_8rem_auto]">
        <div className="grid gap-2">
          <Label htmlFor="import-size-name">{t("restaurantMenu.sizeName")}</Label>
          <Input
            id="import-size-name"
            value={name}
            placeholder={t("restaurantMenu.sizeNamePlaceholder")}
            aria-invalid={Boolean(nameError)}
            onChange={(event) => {
              setName(event.target.value);
              if (nameError) setNameError(null);
            }}
          />
          {nameError ? <p className="text-xs text-destructive">{nameError}</p> : null}
        </div>
        <div className="grid gap-2">
          <Label htmlFor="import-size-price">{t("restaurantMenu.sizePrice")}</Label>
          <Input id="import-size-price" inputMode="decimal" value={price} onChange={(event) => setPrice(event.target.value)} />
        </div>
        <Button type="button" onClick={() => { addSize(); }}>{t("restaurantMenu.addSize")}</Button>
      </div>
    </div>
  );
});

function GroupEditor({
  title,
  priceLabel,
  priceField,
  groups,
  onChange,
}: {
  title: string;
  priceLabel: string;
  priceField: "price_delta" | "price";
  groups: RestaurantMenuImportGroupDraft[];
  onChange: (groups: RestaurantMenuImportGroupDraft[]) => void;
}) {
  const { t } = useTranslation("common");
  const [groupName, setGroupName] = useState("");
  const [optionName, setOptionName] = useState<Record<number, string>>({});
  const [optionPrice, setOptionPrice] = useState<Record<number, string>>({});

  const addGroup = () => {
    const name = groupName.trim();
    if (!name) return;
    onChange([...groups, { group_name: name, options: [] }]);
    setGroupName("");
  };

  const addOption = (groupIndex: number) => {
    const name = (optionName[groupIndex] ?? "").trim();
    if (!name) return;
    const parsed = (optionPrice[groupIndex] ?? "").trim() ? parseExtractedMenuPrice(optionPrice[groupIndex] ?? "") : 0;
    onChange(groups.map((entry, index) => (
      index === groupIndex
        ? {
            ...entry,
            options: [...entry.options, { name, confidence: "high", [priceField]: parsed ?? 0 }],
          }
        : entry
    )));
    setOptionName((current) => ({ ...current, [groupIndex]: "" }));
    setOptionPrice((current) => ({ ...current, [groupIndex]: "0" }));
  };

  return (
    <div className="grid gap-3">
      <h3 className="text-sm font-semibold">{title}</h3>
      {groups.length === 0 ? <p className="text-sm text-muted-foreground">{t("restaurantMenu.groupsEmpty")}</p> : null}
      {groups.map((group, groupIndex) => (
        <div key={`${group.group_name}-${groupIndex}`} className="grid gap-2 rounded-lg border border-border/70 p-3">
          <Input
            aria-label={title}
            value={group.group_name}
            onChange={(event) => {
              const nextName = event.target.value;
              onChange(groups.map((entry, index) => (index === groupIndex ? { ...entry, group_name: nextName } : entry)));
            }}
          />
          {group.options.map((option, optionIndex) => (
            <div key={`${option.name}-${optionIndex}`} className="grid gap-2 sm:grid-cols-2">
              <Input
                aria-label={t("restaurantMenu.name")}
                value={option.name}
                onChange={(event) => {
                  const name = event.target.value;
                  onChange(groups.map((entry, index) => (
                    index === groupIndex
                      ? {
                          ...entry,
                          options: entry.options.map((candidate, current) => (
                            current === optionIndex ? { ...candidate, name } : candidate
                          )),
                        }
                      : entry
                  )));
                }}
              />
              <Input
                aria-label={priceLabel}
                inputMode="decimal"
                value={option.price_delta ?? option.price ?? ""}
                onChange={(event) => {
                  const parsed = event.target.value.trim() ? parseExtractedMenuPrice(event.target.value) : null;
                  onChange(groups.map((entry, index) => (
                    index === groupIndex
                      ? {
                          ...entry,
                          options: entry.options.map((candidate, current) => (
                            current === optionIndex
                              ? {
                                  ...candidate,
                                  ...(candidate.price_delta !== undefined || candidate.price === undefined
                                    ? { price_delta: parsed }
                                    : { price: parsed }),
                                }
                              : candidate
                          )),
                        }
                      : entry
                  )));
                }}
              />
            </div>
          ))}
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_7rem_auto]">
            <Input
              aria-label={t("restaurantMenu.name")}
              value={optionName[groupIndex] ?? ""}
              onChange={(event) => setOptionName((current) => ({ ...current, [groupIndex]: event.target.value }))}
            />
            <Input
              aria-label={priceLabel}
              inputMode="decimal"
              value={optionPrice[groupIndex] ?? "0"}
              onChange={(event) => setOptionPrice((current) => ({ ...current, [groupIndex]: event.target.value }))}
            />
            <Button type="button" variant="outline" onClick={() => addOption(groupIndex)}>
              {t("restaurantMenu.addOption")}
            </Button>
          </div>
        </div>
      ))}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          aria-label={title}
          value={groupName}
          placeholder={title}
          onChange={(event) => setGroupName(event.target.value)}
        />
        <Button type="button" variant="outline" onClick={addGroup}>
          {t("restaurantMenu.addGroup")}
        </Button>
      </div>
    </div>
  );
}

export function RestaurantMenuImportItemEditor({
  item,
  categories,
  categoryId,
  priceText,
  open,
  onClose,
  onSave,
}: {
  item: RestaurantMenuImportItemDraft | null;
  categories: RestaurantMenuImportCategoryDraft[];
  categoryId: string;
  priceText: string;
  open: boolean;
  onClose: () => void;
  onSave: (edit: RestaurantMenuImportItemEdit) => void;
}) {
  const { t, i18n } = useTranslation("common");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [itemNumber, setItemNumber] = useState("");
  const [price, setPrice] = useState("");
  const [nextCategoryId, setNextCategoryId] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [imageCleared, setImageCleared] = useState(false);
  const [variants, setVariants] = useState<RestaurantMenuImportGroupDraft[]>([]);
  const [modifiers, setModifiers] = useState<RestaurantMenuImportGroupDraft[]>([]);
  const sizeEditorRef = useRef<{ flush: () => RestaurantMenuImportGroupDraft[] | null }>(null);

  useEffect(() => {
    if (!item) return;
    setName(item.name);
    setDescription(item.description ?? "");
    setItemNumber(item.item_number ?? "");
    setPrice(priceText);
    setNextCategoryId(categoryId);
    setImages(item.image_url ? [item.image_url] : []);
    setImageCleared(Boolean(item.image_cleared));
    setVariants(item.variants.map((group) => ({ ...group, options: group.options.map((option) => ({ ...option })) })));
    setModifiers(item.modifiers.map((group) => ({ ...group, options: group.options.map((option) => ({ ...option })) })));
  }, [categoryId, item, priceText]);

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <DialogContent
        dir={i18n.dir()}
        className="flex max-h-[90vh] w-[min(96vw,40rem)] max-w-none flex-col gap-0 overflow-clip p-0 sm:rounded-2xl"
        style={{ overflow: "clip" }}
        onScroll={(event) => {
          event.currentTarget.scrollTop = 0;
          event.currentTarget.scrollLeft = 0;
        }}
      >
        <DialogHeader className="shrink-0 space-y-1 border-b border-border/70 px-5 py-4 pe-12 text-start">
          <DialogTitle>{t("restaurantMenu.import.editItem")}</DialogTitle>
          <DialogDescription>{t("restaurantMenu.itemsEditorHint")}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <div className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="import-edit-name">{t("restaurantMenu.name")}</Label>
              <Input id="import-edit-name" value={name} onChange={(event) => setName(event.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="import-edit-description">{t("restaurantMenu.description")}</Label>
              <Textarea id="import-edit-description" value={description} onChange={(event) => setDescription(event.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="import-edit-item-number">{t("restaurantMenu.itemNumber")}</Label>
              <Input id="import-edit-item-number" value={itemNumber} onChange={(event) => setItemNumber(event.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="import-edit-price">{t("restaurantMenu.price")}</Label>
              <Input id="import-edit-price" inputMode="decimal" value={price} onChange={(event) => setPrice(event.target.value)} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="import-edit-category">{t("restaurantMenu.category")}</Label>
              <select
                id="import-edit-category"
                className={SELECT_CLASS}
                value={nextCategoryId}
                onChange={(event) => setNextCategoryId(event.target.value)}
              >
                {categories.map((category) => (
                  <option key={category.client_id} value={category.client_id}>{category.name}</option>
                ))}
              </select>
            </div>
            <div className="grid gap-2">
              <Label>{t("restaurantMenu.itemsSectionImage")}</Label>
              <ProductImageEditor
                urls={images}
                onChange={(urls) => {
                  setImages(urls.slice(0, 1));
                  setImageCleared(urls.length === 0);
                }}
              />
            </div>
            <SizeEditor
              ref={sizeEditorRef}
              groups={variants}
              basePrice={price.trim() ? parseExtractedMenuPrice(price) : null}
              onChange={setVariants}
            />
            <GroupEditor
              title={t("restaurantMenu.modifiers")}
              priceLabel={t("restaurantMenu.price")}
              priceField="price"
              groups={modifiers}
              onChange={setModifiers}
            />
          </div>
        </div>
        <DialogFooter className="shrink-0 border-t border-border/70 px-5 py-3">
          <Button type="button" variant="outline" onClick={onClose}>{t("restaurantMenu.cancel")}</Button>
          <Button
            type="button"
            onClick={() => {
              const nextVariants = sizeEditorRef.current ? sizeEditorRef.current.flush() : variants;
              if (!nextVariants) return;
              const parsed = price.trim() ? parseExtractedMenuPrice(price) : null;
              onSave({
                name: name.trim(),
                description: description.trim() ? description : null,
                itemNumber: itemNumber.trim() ? itemNumber.trim() : null,
                basePrice: parsed,
                categoryId: nextCategoryId,
                imageUrl: images[0] ?? null,
                imageCleared: images.length === 0 && (imageCleared || Boolean(item?.image_url) || Boolean(item?.image_cleared)),
                variants: nextVariants,
                modifiers,
              });
            }}
          >
            {t("restaurantMenu.import.saveItem")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
