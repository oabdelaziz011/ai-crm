import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { listPhoneCountryOptions } from "@workspace/ai-tool-router";
import { CustomerPhoneInput } from "@/components/customers/customer-phone-input";
import {
  applyDetailedAddressSplit,
  composePosCustomerAddress,
  composeSavedAddress,
  matchDeliveryZone,
  type PosCustomerAddress,
  type PosCustomerAddressRecord,
  type PosCustomerRecord,
  type PosDeliveryZoneChoice,
} from "@/lib/restaurants/restaurant-pos-customer";

type Draft = PosCustomerAddress & { name: string; phone: string; secondaryPhone: string };

function CustomerFields({
  draft,
  phoneRegion,
  saving,
  idPrefix,
  saveLabel,
  cancelLabel,
  hint,
  zones,
  onPhoneRegionChange,
  onDraftChange,
  onSave,
  onCancel,
}: {
  draft: Draft;
  phoneRegion: string | null;
  saving: boolean;
  idPrefix: string;
  saveLabel: string;
  cancelLabel?: string;
  hint?: string;
  zones: PosDeliveryZoneChoice[];
  onPhoneRegionChange: (region: string | null) => void;
  onDraftChange: (patch: Partial<Draft>) => void;
  onSave: () => void;
  onCancel?: () => void;
}) {
  const { t } = useTranslation("common");
  const activeZones = zones.filter((zone) => zone.is_active);
  const selectedZone = matchDeliveryZone(activeZones, {
    governorate: "",
    cityArea: draft.cityArea,
    address: "",
    notes: "",
  });
  return (
    <div className="grid gap-2 rounded-lg border border-border/70 bg-background p-2">
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        <div className="grid gap-1">
          <Label htmlFor={`${idPrefix}-name`}>{t("restaurantPos.guestName")}</Label>
          <Input id={`${idPrefix}-name`} className="h-9" value={draft.name} onChange={(event) => onDraftChange({ name: event.target.value })} />
        </div>
        <div className="grid gap-1">
          <Label htmlFor={`${idPrefix}-phone`}>{t("restaurantPos.guestPhone")}</Label>
          <CustomerPhoneInput
            id={`${idPrefix}-phone`}
            phone={draft.phone}
            region={phoneRegion}
            onPhoneChange={(phone) => onDraftChange({ phone })}
            onRegionChange={onPhoneRegionChange}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor={`${idPrefix}-secondary`}>{t("forms.customer.secondaryPhone")}</Label>
          <Input id={`${idPrefix}-secondary`} className="h-9" inputMode="tel" value={draft.secondaryPhone} onChange={(event) => onDraftChange({ secondaryPhone: event.target.value })} />
        </div>
        <div className="grid gap-1">
          <Label htmlFor={`${idPrefix}-governorate`}>{t("restaurantPos.governorate")}</Label>
          <Input id={`${idPrefix}-governorate`} className="h-9" value={draft.governorate} onChange={(event) => onDraftChange({ governorate: event.target.value })} />
        </div>
        <div className="grid gap-1">
          <Label htmlFor={`${idPrefix}-area`}>{t("restaurantPos.cityArea")}</Label>
          <SearchableSelect
            id={`${idPrefix}-area`}
            value={selectedZone?.id ?? ""}
            onValueChange={(zoneId) => {
              const zone = activeZones.find((item) => item.id === zoneId);
              onDraftChange({ cityArea: zone?.name ?? "", district: zone?.name ?? "" });
            }}
            placeholder={t("restaurantPos.chooseZone")}
            searchPlaceholder={t("restaurantPos.zoneSearch")}
            emptyLabel={t("restaurantPos.zoneEmpty")}
            className="h-9"
            options={activeZones.map((zone) => ({
              value: zone.id,
              label: zone.fee == null ? zone.name : `${zone.name} · ${zone.fee}`,
            }))}
          />
        </div>
        <div className="grid gap-1">
          <Label>{t("forms.customer.street")}</Label>
          <Input className="h-9" value={draft.street ?? ""} onChange={(event) => onDraftChange({ street: event.target.value })} />
        </div>
        <div className="grid gap-1">
          <Label>{t("forms.customer.buildingNumber")}</Label>
          <Input className="h-9" value={draft.buildingNumber ?? ""} onChange={(event) => onDraftChange({ buildingNumber: event.target.value })} />
        </div>
        <div className="grid gap-1">
          <Label>{t("forms.customer.floor")}</Label>
          <Input className="h-9" value={draft.floor ?? ""} onChange={(event) => onDraftChange({ floor: event.target.value })} />
        </div>
        <div className="grid gap-1">
          <Label>{t("forms.customer.apartment")}</Label>
          <Input className="h-9" value={draft.apartment ?? ""} onChange={(event) => onDraftChange({ apartment: event.target.value })} />
        </div>
        <div className="grid gap-1">
          <Label>{t("forms.customer.landmark")}</Label>
          <Input className="h-9" value={draft.landmark ?? ""} onChange={(event) => onDraftChange({ landmark: event.target.value })} />
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] sm:items-end">
        <div className="grid gap-1">
          <Label htmlFor={`${idPrefix}-address`}>{t("restaurantPos.detailedAddress")}</Label>
          <Textarea
            id={`${idPrefix}-address`}
            className="min-h-9 resize-none overflow-hidden"
            rows={2}
            value={draft.address}
            placeholder={t("restaurantPos.detailedAddressHint")}
            onChange={(event) => {
              const address = event.target.value;
              event.currentTarget.style.height = "auto";
              event.currentTarget.style.height = `${event.currentTarget.scrollHeight}px`;
              const split = applyDetailedAddressSplit({ ...draft, address: draft.address }, address);
              onDraftChange({ address, ...split, cityArea: draft.cityArea, district: draft.cityArea, governorate: draft.governorate });
            }}
            onBlur={(event) => {
              const address = event.currentTarget.value;
              const split = applyDetailedAddressSplit({ ...draft, address: draft.address }, address);
              onDraftChange({ address, ...split, cityArea: draft.cityArea, district: draft.cityArea, governorate: draft.governorate });
            }}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor={`${idPrefix}-notes`}>{t("restaurantPos.addressNotes")}</Label>
          <Input
            id={`${idPrefix}-notes`}
            className="h-9"
            value={draft.notes}
            placeholder={t("restaurantPos.addressNotesHint")}
            onChange={(event) => onDraftChange({ notes: event.target.value })}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          {onCancel ? (
            <Button type="button" variant="outline" className="h-9" disabled={saving} onClick={onCancel}>
              {cancelLabel}
            </Button>
          ) : null}
          <Button type="button" className="h-9" disabled={saving} onClick={onSave}>
            {saveLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function RestaurantPosCustomerPanel({
  search,
  phoneRegion,
  results,
  selected,
  addresses,
  selectedAddressId,
  creating,
  editing,
  addingAddress,
  draft,
  saving,
  zones,
  coverageMessage,
  onSearch,
  onPhoneRegionChange,
  onSelect,
  onClear,
  onSelectAddress,
  onStartCreate,
  onCancelCreate,
  onStartEdit,
  onCancelEdit,
  onDraftChange,
  onSave,
  onSaveEdit,
  onAddAddress,
}: {
  search: string;
  phoneRegion: string | null;
  results: PosCustomerRecord[];
  selected: PosCustomerRecord | null;
  addresses: PosCustomerAddressRecord[];
  selectedAddressId: string;
  creating: boolean;
  editing: boolean;
  addingAddress: boolean;
  draft: Draft;
  saving: boolean;
  zones: PosDeliveryZoneChoice[];
  coverageMessage: string | null;
  onSearch: (value: string) => void;
  onPhoneRegionChange: (region: string | null) => void;
  onSelect: (customer: PosCustomerRecord) => void;
  onClear: () => void;
  onSelectAddress: (address: PosCustomerAddressRecord) => void;
  onStartCreate: () => void;
  onCancelCreate: () => void;
  onStartEdit: () => void;
  onCancelEdit: () => void;
  onDraftChange: (patch: Partial<Draft>) => void;
  onSave: () => void;
  onSaveEdit: () => void;
  onAddAddress: () => void;
}) {
  const { t } = useTranslation("common");
  const selectedAddress = selected ? composePosCustomerAddress(selected) : "";
  const showResults = !selected && (results.length > 0 || search.trim().length >= 2);
  const selectedRecord = addresses.find((item) => item.id === selectedAddressId) ?? null;

  return (
    <div className={creating || selected ? "grid w-full basis-full gap-1.5" : "grid min-w-[16rem] flex-1 gap-1.5"}>
      <div className="flex min-w-0 flex-nowrap items-center gap-2">
        {selected ? (
          <div className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-primary/20 bg-background px-2 py-1">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">
                {selected.name}
                {selected.phone ? <span className="font-normal text-muted-foreground"> · {selected.phone}</span> : null}
                {selected.secondaryPhone ? <span className="font-normal text-muted-foreground"> · {selected.secondaryPhone}</span> : null}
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
          <>
            <Input
              id="restaurant-pos-customer"
              className="h-9 min-w-[10rem] flex-1"
              value={search}
              onChange={(event) => onSearch(event.target.value)}
              placeholder={t("restaurantPos.customerSearchHint")}
              aria-label={t("restaurantPos.customerSearch")}
            />
            <div className="w-[8.75rem] shrink-0">
              <SearchableSelect
                value={phoneRegion ?? ""}
                onValueChange={(value) => onPhoneRegionChange(value || null)}
                placeholder={t("forms.customer.phoneCountry")}
                searchPlaceholder={t("forms.customer.phoneCountrySearch")}
                emptyLabel={t("forms.customer.phoneCountryEmpty")}
                className="h-9"
                options={listPhoneCountryOptions().map((country) => ({
                  value: country.iso,
                  label: `${country.iso} · +${country.callingCode}`,
                }))}
              />
            </div>
          </>
        )}
        <Button
          type="button"
          size="sm"
          className="h-9 shrink-0"
          variant={creating ? "outline" : "default"}
          onClick={creating ? onCancelCreate : onStartCreate}
        >
          {creating ? t("restaurantPos.cancelNewCustomer") : t("restaurantPos.newCustomer")}
        </Button>
      </div>

      {showResults ? (
        <div className="grid gap-1">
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

      {selected && !editing ? (
        <div className="grid gap-2 rounded-lg border border-border/70 bg-background p-2">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="grid min-w-0 gap-0.5">
              <p className="text-sm font-medium">{selected.name}</p>
              <p className="text-xs text-muted-foreground">
                {[selected.phone, selected.secondaryPhone].filter(Boolean).join(" · ")}
              </p>
            </div>
            <Button type="button" size="sm" variant="outline" className="h-8" onClick={onStartEdit}>
              {t("restaurantPos.editCustomer")}
            </Button>
          </div>
          <dl className="grid gap-1 text-sm sm:grid-cols-2">
            <div>
              <dt className="text-xs text-muted-foreground">{t("restaurantPos.cityArea")}</dt>
              <dd>{selected.cityArea || "—"}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t("restaurantPos.governorate")}</dt>
              <dd>{selected.governorate || "—"}</dd>
            </div>
            <div className="sm:col-span-2">
              <dt className="text-xs text-muted-foreground">{t("restaurantPos.detailedAddress")}</dt>
              <dd>{selectedRecord ? (composeSavedAddress(selectedRecord) || selected.address || "—") : (selected.address || "—")}</dd>
            </div>
            {selected.notes ? (
              <div className="sm:col-span-2">
                <dt className="text-xs text-muted-foreground">{t("restaurantPos.addressNotes")}</dt>
                <dd>{selected.notes}</dd>
              </div>
            ) : null}
          </dl>
          {addresses.length > 1 ? (
            <div className="grid gap-1">
              <p className="text-xs text-muted-foreground">{t("restaurantPos.savedAddresses")}</p>
              {addresses.map((address) => (
                <button
                  key={address.id}
                  type="button"
                  className={`rounded-md border px-2 py-1 text-start text-sm ${selectedAddressId === address.id ? "border-primary" : "border-border/60"}`}
                  onClick={() => onSelectAddress(address)}
                >
                  <span className="font-medium">{address.label || (address.isDefault ? t("restaurantPos.defaultAddress") : t("restaurantPos.savedAddress"))}</span>
                  <span className="block truncate text-xs text-muted-foreground">{[address.district || address.city, composeSavedAddress(address)].filter(Boolean).join(" · ")}</span>
                </button>
              ))}
            </div>
          ) : null}
          {coverageMessage ? <p className="text-sm text-destructive">{coverageMessage}</p> : null}
        </div>
      ) : null}

      {selected && editing ? (
        <div className="grid gap-2">
          <CustomerFields
            draft={draft}
            phoneRegion={phoneRegion}
            saving={saving}
            idPrefix="restaurant-pos-edit"
            saveLabel={t("restaurantPos.saveCustomerEdit")}
            cancelLabel={t("restaurantPos.cancelCustomerEdit")}
            hint={addingAddress ? t("restaurantPos.addAddress") : undefined}
            zones={zones}
            onPhoneRegionChange={onPhoneRegionChange}
            onDraftChange={onDraftChange}
            onSave={onSaveEdit}
            onCancel={onCancelEdit}
          />
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" disabled={saving} onClick={onAddAddress}>
              {t("restaurantPos.addAddress")}
            </Button>
          </div>
          {coverageMessage ? <p className="text-sm text-destructive">{coverageMessage}</p> : null}
        </div>
      ) : null}

      {creating && !selected ? (
        <CustomerFields
          draft={draft}
          phoneRegion={phoneRegion}
          saving={saving}
          idPrefix="restaurant-pos-new"
          saveLabel={t("restaurantPos.saveCustomer")}
          hint={t("restaurantPos.newCustomerHint")}
          zones={zones}
          onPhoneRegionChange={onPhoneRegionChange}
          onDraftChange={onDraftChange}
          onSave={onSave}
        />
      ) : null}
    </div>
  );
}
