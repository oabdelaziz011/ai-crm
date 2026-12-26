import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  composePosCustomerAddress,
  type PosCustomerAddress,
  type PosCustomerRecord,
} from "@/lib/restaurants/restaurant-pos-customer";

export function RestaurantPosCustomerPanel({
  search,
  results,
  selected,
  creating,
  draft,
  saving,
  onSearch,
  onSelect,
  onClear,
  onStartCreate,
  onCancelCreate,
  onDraftChange,
  onSave,
}: {
  search: string;
  results: PosCustomerRecord[];
  selected: PosCustomerRecord | null;
  creating: boolean;
  draft: PosCustomerAddress & { name: string; phone: string };
  saving: boolean;
  onSearch: (value: string) => void;
  onSelect: (customer: PosCustomerRecord) => void;
  onClear: () => void;
  onStartCreate: () => void;
  onCancelCreate: () => void;
  onDraftChange: (patch: Partial<PosCustomerAddress & { name: string; phone: string }>) => void;
  onSave: () => void;
}) {
  const { t } = useTranslation("common");
  const selectedAddress = selected ? composePosCustomerAddress(selected) : "";
  const showResults = !selected && (results.length > 0 || search.trim().length >= 2);

  return (
    <div className={creating ? "grid w-full basis-full gap-1.5" : "grid min-w-[16rem] flex-1 gap-1.5"}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {selected ? (
          <div className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-primary/20 bg-background px-2 py-1">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">
                {selected.name}
                {selected.phone ? <span className="font-normal text-muted-foreground"> · {selected.phone}</span> : null}
              </p>
              {selectedAddress ? (
                <p className="truncate text-xs text-muted-foreground" title={selectedAddress}>{selectedAddress}</p>
              ) : null}
            </div>
            <Button type="button" size="sm" variant="outline" className="ms-auto h-8 shrink-0" onClick={onClear}>
              {t("restaurantPos.changeCustomer")}
            </Button>
          </div>
        ) : (
          <Input
            id="restaurant-pos-customer"
            className="h-9 min-w-[12rem] flex-1"
            value={search}
            onChange={(event) => onSearch(event.target.value)}
            placeholder={t("restaurantPos.customerSearchHint")}
            aria-label={t("restaurantPos.customerSearch")}
          />
        )}
        <Button
          type="button"
          size="sm"
          className="h-9"
          variant={creating ? "outline" : "default"}
          onClick={creating ? onCancelCreate : onStartCreate}
        >
          {creating ? t("restaurantPos.cancelNewCustomer") : t("restaurantPos.newCustomer")}
        </Button>
      </div>

      {showResults ? (
        <div className="grid max-h-28 gap-1 overflow-y-auto">
          {results.length === 0 ? (
            <p className="px-1 text-xs text-muted-foreground">{t("restaurantPos.customerSearchEmpty")}</p>
          ) : results.map((customer) => (
            <button
              key={customer.id}
              type="button"
              className="rounded-md border border-border/60 bg-background px-2 py-1 text-start text-sm transition hover:border-primary/40"
              onClick={() => onSelect(customer)}
            >
              <span className="font-medium">{customer.name}</span>
              {customer.phone ? <span className="text-muted-foreground"> · {customer.phone}</span> : null}
              {composePosCustomerAddress(customer) ? (
                <span className="block truncate text-xs text-muted-foreground">{composePosCustomerAddress(customer)}</span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}

      {creating ? (
        <div className="grid gap-2 rounded-lg border border-border/70 bg-background p-2">
          <p className="text-xs text-muted-foreground">{t("restaurantPos.newCustomerHint")}</p>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <div className="grid gap-1">
              <Label htmlFor="restaurant-pos-new-name">{t("restaurantPos.guestName")}</Label>
              <Input id="restaurant-pos-new-name" className="h-9" value={draft.name} onChange={(event) => onDraftChange({ name: event.target.value })} />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="restaurant-pos-new-phone">{t("restaurantPos.guestPhone")}</Label>
              <Input id="restaurant-pos-new-phone" className="h-9" inputMode="tel" value={draft.phone} onChange={(event) => onDraftChange({ phone: event.target.value })} />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="restaurant-pos-new-governorate">{t("restaurantPos.governorate")}</Label>
              <Input id="restaurant-pos-new-governorate" className="h-9" value={draft.governorate} onChange={(event) => onDraftChange({ governorate: event.target.value })} />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="restaurant-pos-new-area">{t("restaurantPos.cityArea")}</Label>
              <Input id="restaurant-pos-new-area" className="h-9" value={draft.cityArea} onChange={(event) => onDraftChange({ cityArea: event.target.value })} />
            </div>
          </div>
          <div className="grid gap-2 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] sm:items-end">
            <div className="grid gap-1">
              <Label htmlFor="restaurant-pos-new-address">{t("restaurantPos.detailedAddress")}</Label>
              <Textarea
                id="restaurant-pos-new-address"
                className="min-h-9"
                rows={1}
                value={draft.address}
                placeholder={t("restaurantPos.detailedAddressHint")}
                onChange={(event) => onDraftChange({ address: event.target.value })}
              />
            </div>
            <div className="grid gap-1">
              <Label htmlFor="restaurant-pos-new-notes">{t("restaurantPos.addressNotes")}</Label>
              <Input
                id="restaurant-pos-new-notes"
                className="h-9"
                value={draft.notes}
                placeholder={t("restaurantPos.addressNotesHint")}
                onChange={(event) => onDraftChange({ notes: event.target.value })}
              />
            </div>
            <Button type="button" className="h-9" disabled={saving} onClick={onSave}>
              {t("restaurantPos.saveCustomer")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
