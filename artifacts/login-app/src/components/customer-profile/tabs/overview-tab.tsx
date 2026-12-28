import { formatDistanceToNow } from "date-fns";
import { useQuery } from "@tanstack/react-query";
import {
  CalendarPlus,
  FileText,
  Loader2,
  MessageCircle,
  Phone,
  StickyNote,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { CustomerFieldEditor } from "@/components/customer-profile/fields/customer-field-editor";
import type { CustomerProfileQuickAction } from "@/components/customer-profile/types";
import { useCustomerProfileMetrics } from "@/hooks/use-customer-timeline";
import { useHasPermission } from "@/hooks/use-rbac";
import type { Customer } from "@/lib/types";
import {
  buildGenderSelectOptions,
  genderDisplayLabel,
  normalizeGenderStorageValue,
} from "@/lib/customer-gender";
import {
  formatCustomerPhoneDisplay,
  localizedCountryName,
} from "@/lib/customers/customer-phone-form";
import {
  displayCustomerAge,
  normalizeCustomerAcquisitionSource,
  normalizeCustomerLifecycleStatus,
} from "@/lib/customers/customer-lifecycle";
import { pricingTypeLabel } from "@/lib/scheduling/pricing-type-label";
import { supabase } from "@/lib/supabase";

type Props = {
  customer: Customer;
  companyId?: string | null;
  canEdit: boolean;
  onQuickAction: (action: CustomerProfileQuickAction) => void;
  isQuickActionPending?: (action: CustomerProfileQuickAction) => boolean;
};

function InfoCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-white/10 bg-background/25 px-3 py-2.5">
      <p className="text-[11px] text-muted-foreground mb-0.5">{label}</p>
      <p className="text-sm font-medium truncate">{value}</p>
    </div>
  );
}

function MetricCard({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-white/10 bg-background/25 px-3 py-3 text-center">
      <p className="text-xl font-semibold tabular-nums leading-none">{value}</p>
      <p className="text-[11px] text-muted-foreground mt-1.5">{label}</p>
    </div>
  );
}

function QuickActionButton({
  icon: Icon,
  label,
  disabled,
  pending,
  onClick,
}: {
  icon: typeof Phone;
  label: string;
  disabled?: boolean;
  pending?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="h-8 gap-1.5 border-white/10"
      disabled={disabled || pending}
      onClick={onClick}
    >
      {pending ? (
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
      ) : (
        <Icon className="w-3.5 h-3.5" />
      )}
      {label}
    </Button>
  );
}

function relationName(value: { name?: string | null } | { name?: string | null }[] | null | undefined): string {
  if (!value) return "";
  const row = Array.isArray(value) ? value[0] : value;
  return row?.name?.trim() ?? "";
}

export function OverviewTab({
  customer,
  companyId,
  canEdit,
  onQuickAction,
  isQuickActionPending,
}: Props) {
  const { t, i18n } = useTranslation("common");
  const canCreateBookings = useHasPermission("bookings.create");
  const canCreateInvoices = useHasPermission("invoices.create");
  const { data: metrics, isLoading: metricsLoading } = useCustomerProfileMetrics(
    customer.id,
    companyId,
  );
  const { data: lastBooking, isLoading: lastBookingLoading } = useQuery({
    queryKey: ["customer-last-booking", companyId, customer.id],
    enabled: Boolean(companyId && customer.id),
    queryFn: async () => {
      const { data, error } = await supabase
        .from("scheduling_bookings")
        .select("start_at, visit_type, branches(name), scheduling_services(name), scheduling_resources(name)")
        .eq("company_id", companyId!)
        .eq("customer_id", customer.id)
        .neq("status", "cancelled")
        .is("deleted_at", null)
        .order("start_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw new Error(error.message);
      return data;
    },
  });

  const genderOptionLabels = {
    male: t("forms.customer.genderOptions.male"),
    female: t("forms.customer.genderOptions.female"),
    other: t("forms.customer.genderOptions.other"),
    preferNotToSay: t("forms.customer.genderOptions.preferNotToSay"),
  };

  const genderOptions = buildGenderSelectOptions(genderOptionLabels, customer.gender);
  const normalizedGender = normalizeGenderStorageValue(customer.gender);
  const genderLabel = genderDisplayLabel(customer.gender, genderOptionLabels);
  const notSet = t("forms.customer.notSet");
  const phoneDisplay = formatCustomerPhoneDisplay(customer);
  const phoneShown = phoneDisplay.primary
    ? phoneDisplay.countryIso
      ? `${phoneDisplay.primary} · ${localizedCountryName(
          phoneDisplay.countryIso,
          i18n.language?.startsWith("ar") ? "ar" : "en",
        )}`
      : phoneDisplay.primary
    : notSet;
  const lastInteraction = metrics?.lastInteractionAt
    ? formatDistanceToNow(new Date(metrics.lastInteractionAt), { addSuffix: true })
    : notSet;

  const status = normalizeCustomerLifecycleStatus(customer.status);
  const statusLabel = t(`dashboard.customers.list.status.${status}`);
  const sourceKey = normalizeCustomerAcquisitionSource(customer.source) ?? "manual";
  const sourceLabel = t(`dashboard.customers.list.sources.${sourceKey}`);
  const derivedAge = displayCustomerAge({
    dateOfBirth: customer.date_of_birth,
    age: customer.age,
  });
  const dobValue = customer.date_of_birth?.trim() || "";
  const dobDisplay = dobValue
    ? derivedAge != null
      ? `${dobValue} (${derivedAge})`
      : dobValue
    : notSet;

  const isPending = (action: CustomerProfileQuickAction) =>
    isQuickActionPending?.(action) ?? false;

  return (
    <div className="space-y-5">
      <div className="flex items-center gap-4">
        <div className="w-14 h-14 rounded-full bg-primary/15 border border-primary/25 flex items-center justify-center text-primary text-xl font-bold shrink-0">
          {customer.name.charAt(0).toUpperCase()}
        </div>
        <div className="min-w-0">
          <h2 className="text-lg font-semibold truncate">{customer.name}</h2>
          <p className="text-sm text-muted-foreground truncate" dir="ltr">
            {phoneShown}
          </p>
        </div>
      </div>

      <div>
        <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-2">
          {t("dashboard.customerProfile.quickActions.title")}
        </p>
        <div className="flex flex-wrap gap-2">
          <QuickActionButton
            icon={Phone}
            label={t("dashboard.customerProfile.quickActions.call")}
            disabled={!customer.phone?.trim()}
            pending={isPending("call")}
            onClick={() => onQuickAction("call")}
          />
          <QuickActionButton
            icon={MessageCircle}
            label={t("dashboard.customerProfile.quickActions.whatsapp")}
            disabled={!customer.phone?.trim()}
            pending={isPending("whatsapp")}
            onClick={() => onQuickAction("whatsapp")}
          />
          {canCreateBookings && (
            <QuickActionButton
              icon={CalendarPlus}
              label={t("dashboard.customerProfile.quickActions.newBooking")}
              pending={isPending("new-booking")}
              onClick={() => onQuickAction("new-booking")}
            />
          )}
          {canCreateInvoices && (
            <QuickActionButton
              icon={FileText}
              label={t("dashboard.customerProfile.quickActions.newInvoice")}
              pending={isPending("new-invoice")}
              onClick={() => onQuickAction("new-invoice")}
            />
          )}
          <QuickActionButton
            icon={StickyNote}
            label={t("dashboard.customerProfile.quickActions.addNote")}
            pending={isPending("add-note")}
            onClick={() => onQuickAction("add-note")}
          />
        </div>
      </div>

      <div>
        <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-2">
          {t("dashboard.customerProfile.metrics.title")}
        </p>
        {metricsLoading ? (
          <div className="flex justify-center py-6">
            <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
          </div>
        ) : (
          <div className="grid grid-cols-3 gap-2.5">
            <MetricCard
              label={t("dashboard.customerProfile.metrics.bookings")}
              value={String(metrics?.bookingsCount ?? 0)}
            />
            <MetricCard
              label={t("dashboard.customerProfile.metrics.invoices")}
              value={String(metrics?.invoicesCount ?? 0)}
            />
            <MetricCard
              label={t("dashboard.customerProfile.metrics.lastInteraction")}
              value={lastInteraction}
            />
          </div>
        )}
      </div>

      <div>
        <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-2">
          {t("dashboard.customerProfile.sections.lastBooking")}
        </p>
        {lastBookingLoading ? (
          <div className="flex justify-center py-6">
            <Loader2 className="w-4 h-4 animate-spin text-muted-foreground" />
          </div>
        ) : lastBooking ? (
          <div className="grid sm:grid-cols-2 gap-2.5">
            <InfoCell
              label={t("dashboard.customerProfile.lastBooking.branch")}
              value={relationName(lastBooking.branches) || notSet}
            />
            <InfoCell
              label={t("dashboard.customerProfile.lastBooking.service")}
              value={relationName(lastBooking.scheduling_services) || notSet}
            />
            <InfoCell
              label={t("dashboard.customerProfile.lastBooking.resource")}
              value={relationName(lastBooking.scheduling_resources) || notSet}
            />
            <InfoCell
              label={t("dashboard.customerProfile.lastBooking.serviceType")}
              value={
                lastBooking.visit_type
                  ? pricingTypeLabel((key) => t(key), { code: lastBooking.visit_type, label: lastBooking.visit_type })
                  : notSet
              }
            />
            <InfoCell
              label={t("dashboard.customerProfile.lastBooking.date")}
              value={new Date(lastBooking.start_at).toLocaleString(i18n.language, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
            />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t("dashboard.customerProfile.lastBooking.empty")}</p>
        )}
      </div>

      <div>
        <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground mb-2">
          {t("dashboard.customerProfile.sections.contactDetails")}
        </p>
        <div className="grid sm:grid-cols-2 gap-2.5">
          <CustomerFieldEditor
            label={t("forms.customer.fullName")}
            field="name"
            customerId={customer.id}
            value={customer.name}
            canEdit={canEdit}
          />
          <CustomerFieldEditor
            label={t("forms.customer.phone")}
            field="phone"
            customerId={customer.id}
            customer={customer}
            value={customer.phone ?? ""}
            displayValue={phoneShown === notSet ? notSet : phoneDisplay.primary}
            inputType="tel"
            canEdit={canEdit}
          />
          <CustomerFieldEditor
            label={t("forms.customer.secondaryPhone")}
            field="secondary_phone"
            customerId={customer.id}
            value={customer.secondary_phone ?? ""}
            inputType="tel"
            canEdit={canEdit}
          />
          <CustomerFieldEditor
            label={t("forms.customer.detailedAddress")}
            field="delivery_address"
            customerId={customer.id}
            value={customer.delivery_address ?? ""}
            canEdit={canEdit}
          />
          <CustomerFieldEditor
            label={t("forms.customer.district")}
            field="delivery_city_area"
            customerId={customer.id}
            value={customer.delivery_city_area ?? ""}
            canEdit={canEdit}
          />
          <InfoCell label={t("forms.customer.country")} value={customer.delivery_country || customer.phone_country_iso || notSet} />
          <InfoCell label={t("forms.customer.governorate")} value={customer.delivery_governorate || notSet} />
          <InfoCell label={t("forms.customer.city")} value={customer.delivery_city || notSet} />
          <InfoCell
            label={t("forms.customer.latitude")}
            value={customer.delivery_lat == null ? notSet : String(customer.delivery_lat)}
          />
          <InfoCell
            label={t("forms.customer.longitude")}
            value={customer.delivery_lng == null ? notSet : String(customer.delivery_lng)}
          />
          <CustomerFieldEditor
            label={t("forms.customer.email")}
            field="email"
            customerId={customer.id}
            value={customer.email ?? ""}
            inputType="email"
            canEdit={canEdit}
          />
          <CustomerFieldEditor
            label={t("forms.customer.gender")}
            field="gender"
            customerId={customer.id}
            value={normalizedGender}
            displayValue={genderLabel}
            selectOptions={genderOptions}
            canEdit={canEdit}
          />
          <CustomerFieldEditor
            label={t("forms.customer.dateOfBirth")}
            field="date_of_birth"
            customerId={customer.id}
            value={dobValue}
            displayValue={dobDisplay}
            inputType="date"
            canEdit={canEdit}
          />
          <InfoCell
            label={t("dashboard.customerDetails.fields.status")}
            value={statusLabel}
          />
          <InfoCell
            label={t("dashboard.customerDetails.fields.source")}
            value={sourceLabel}
          />
        </div>
        <CustomerAddressList customerId={customer.id} notSet={notSet} />
      </div>
    </div>
  );
}

function CustomerAddressList({ customerId, notSet }: { customerId: string; notSet: string }) {
  const { t } = useTranslation("common");
  const addresses = useQuery({
    queryKey: ["customer-delivery-addresses", customerId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("customer_delivery_address_list", { p_customer_id: customerId });
      if (error) throw new Error(error.message);
      return Array.isArray(data) ? data as Array<Record<string, unknown>> : [];
    },
  });
  const rows = addresses.data ?? [];
  return (
    <div className="mt-3 grid gap-2">
      <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {t("restaurantPos.savedAddresses")}
      </p>
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">{notSet}</p> : rows.map((row) => {
        const line = [row.street, row.building_number, row.floor, row.apartment, row.landmark, row.address_line, row.district, row.city, row.governorate]
          .filter((part) => typeof part === "string" && part.trim())
          .join("، ");
        return (
          <div key={String(row.id)} className="rounded-lg border border-white/10 bg-background/25 px-3 py-2.5">
            <p className="text-sm font-medium">
              {typeof row.label === "string" && row.label ? row.label : row.is_default === true ? t("restaurantPos.defaultAddress") : t("restaurantPos.savedAddress")}
            </p>
            <p className="text-xs text-muted-foreground">{line || notSet}</p>
            {typeof row.latitude === "number" && typeof row.longitude === "number" ? (
              <p className="text-xs text-muted-foreground" dir="ltr">{row.latitude}, {row.longitude}</p>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
