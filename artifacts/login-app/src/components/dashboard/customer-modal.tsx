import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Loader2 } from "lucide-react";
import type { Customer } from "@/lib/types";
import {
  customerPhoneErrorI18nKey,
  useCreateCustomer,
  useUpdateCustomer,
} from "@/hooks/use-customers";
import { useTranslation } from "react-i18next";
import { CustomerPhoneInput } from "@/components/customers/customer-phone-input";
import { validateCustomerPhoneFormInput } from "@/lib/customers/customer-phone-form";
import { supabase } from "@/lib/supabase";
import { isValidDateOfBirthInput } from "@/lib/customers/customer-lifecycle";
import { fmtDate } from "@/lib/customer-workspace/customer-workspace-utils";

type FormValues = {
  name: string;
  company_name?: string;
  email?: string;
  phone?: string;
  phone_country_iso?: string;
  date_of_birth?: string;
  gender?: string;
  notes?: string;
  secondary_phone?: string;
  delivery_country?: string;
  delivery_governorate?: string;
  delivery_city?: string;
  delivery_district?: string;
  street?: string;
  building_number?: string;
  floor?: string;
  apartment?: string;
  landmark?: string;
  delivery_address?: string;
  delivery_lat?: string;
  delivery_lng?: string;
};

interface Props {
  open: boolean;
  onClose: () => void;
  customer?: Customer | null;
  defaultPhone?: string | null;
  onCreated?: (customer: Customer) => void;
  /** When creating from a known channel, stamps first-touch source. */
  defaultSource?: Customer["source"];
}

export function CustomerModal({ open, onClose, customer, defaultPhone, onCreated, defaultSource }: Props) {
  const { t, i18n } = useTranslation("common");
  const isEdit = !!customer;
  const create = useCreateCustomer();
  const update = useUpdateCustomer();
  const isPending = create.isPending || update.isPending;
  const [phoneRegion, setPhoneRegion] = useState<string | null>(null);
  const [defaultAddressId, setDefaultAddressId] = useState<string | null>(null);
  const [secondaryRegion, setSecondaryRegion] = useState<string | null>(null);

  const schema = z.object({
    name: z.string().min(1, t("forms.customer.nameRequired")),
    company_name: z.string().optional(),
    email: z.string().email(t("forms.customer.invalidEmail")).or(z.literal("")).optional(),
    phone: z.string().optional(),
    phone_country_iso: z.string().optional(),
    date_of_birth: z.string().optional().refine(
      (value) => isValidDateOfBirthInput(value),
      t("forms.customer.invalidDateOfBirth"),
    ),
    gender: z.string().optional(),
    notes: z.string().optional(),
    secondary_phone: z.string().optional(),
    delivery_country: z.string().optional(),
    delivery_governorate: z.string().optional(),
    delivery_city: z.string().optional(),
    delivery_district: z.string().optional(),
    street: z.string().optional(),
    building_number: z.string().optional(),
    floor: z.string().optional(),
    apartment: z.string().optional(),
    landmark: z.string().optional(),
    delivery_address: z.string().optional(),
    delivery_lat: z.string().optional(),
    delivery_lng: z.string().optional(),
  });

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: "",
      company_name: "",
      email: "",
      phone: "",
      phone_country_iso: "",
      date_of_birth: "",
      gender: "",
      notes: "",
      secondary_phone: "",
      delivery_country: "",
      delivery_governorate: "",
      delivery_city: "",
      delivery_district: "",
      street: "",
      building_number: "",
      floor: "",
      apartment: "",
      landmark: "",
      delivery_address: "",
      delivery_lat: "",
      delivery_lng: "",
    },
  });

  useEffect(() => {
    if (open) {
      const region = customer?.phone_country_iso ?? "";
      setPhoneRegion(region || null);
      form.reset({
        name: customer?.name ?? "",
        company_name: customer?.company_name ?? "",
        email: customer?.email ?? "",
        phone: customer?.phone ?? defaultPhone ?? "",
        phone_country_iso: region,
        date_of_birth: customer?.date_of_birth ?? "",
        gender: customer?.gender ?? "",
        notes: customer?.notes ?? "",
        secondary_phone: customer?.secondary_phone ?? "",
        delivery_country: customer?.delivery_country ?? "",
        delivery_governorate: customer?.delivery_governorate ?? "",
        delivery_city: customer?.delivery_city ?? "",
        delivery_district: customer?.delivery_district ?? customer?.delivery_city_area ?? "",
        street: "",
        building_number: "",
        floor: "",
        apartment: "",
        landmark: "",
        delivery_address: customer?.delivery_address ?? "",
        delivery_lat: customer?.delivery_lat == null ? "" : String(customer.delivery_lat),
        delivery_lng: customer?.delivery_lng == null ? "" : String(customer.delivery_lng),
      });
      setSecondaryRegion(customer?.phone_country_iso ?? null);
      setDefaultAddressId(null);
      if (customer?.id) {
        void supabase.rpc("customer_delivery_address_list", { p_customer_id: customer.id }).then(({ data }) => {
          const rows = Array.isArray(data) ? data as Array<Record<string, unknown>> : [];
          const preferred = rows.find((row) => row.is_default === true) ?? rows[0];
          if (!preferred) return;
          setDefaultAddressId(typeof preferred.id === "string" ? preferred.id : null);
          form.setValue("street", typeof preferred.street === "string" ? preferred.street : "");
          form.setValue("building_number", typeof preferred.building_number === "string" ? preferred.building_number : "");
          form.setValue("floor", typeof preferred.floor === "string" ? preferred.floor : "");
          form.setValue("apartment", typeof preferred.apartment === "string" ? preferred.apartment : "");
          form.setValue("landmark", typeof preferred.landmark === "string" ? preferred.landmark : "");
          if (typeof preferred.country === "string" && preferred.country) form.setValue("delivery_country", preferred.country);
          if (typeof preferred.governorate === "string" && preferred.governorate) form.setValue("delivery_governorate", preferred.governorate);
          if (typeof preferred.city === "string" && preferred.city) form.setValue("delivery_city", preferred.city);
          if (typeof preferred.district === "string" && preferred.district) form.setValue("delivery_district", preferred.district);
          if (typeof preferred.latitude === "number") form.setValue("delivery_lat", String(preferred.latitude));
          if (typeof preferred.longitude === "number") form.setValue("delivery_lng", String(preferred.longitude));
          if (typeof preferred.address_line === "string" && preferred.address_line) form.setValue("delivery_address", preferred.address_line);
        });
      }
    }
  }, [open, customer, defaultPhone, form]);

  const mapError = (error: unknown) => {
    const key = customerPhoneErrorI18nKey(error);
    return key ? t(key) : error instanceof Error ? error.message : String(error);
  };

  const onSubmit = (values: FormValues) => {
    const phone = values.phone?.trim() || null;
    const region = phoneRegion;
    const phoneValidation = validateCustomerPhoneFormInput({ phone, region });
    if (phoneValidation.code === "phone_region_required") {
      form.setError("phone", { message: t("forms.customer.phoneRegionRequired") });
      return;
    }
    if (phoneValidation.code === "invalid_phone") {
      form.setError("phone", { message: t("forms.customer.invalidPhone") });
      return;
    }

    const secondary = values.secondary_phone?.trim() || null;
    let secondaryE164: string | null = null;
    if (secondary) {
      const secondaryValidation = validateCustomerPhoneFormInput({ phone: secondary, region: secondaryRegion ?? region });
      if (secondaryValidation.code !== "ok" || !secondaryValidation.identity?.phone_e164) {
        form.setError("secondary_phone", { message: t("forms.customer.invalidPhone") });
        return;
      }
      secondaryE164 = secondaryValidation.identity.phone_e164;
    }
    const latitude = values.delivery_lat?.trim() ? Number(values.delivery_lat) : null;
    const longitude = values.delivery_lng?.trim() ? Number(values.delivery_lng) : null;
    if ((latitude == null) !== (longitude == null) || (latitude != null && (!Number.isFinite(latitude) || !Number.isFinite(longitude)))) {
      form.setError("delivery_lat", { message: t("forms.customer.invalidLocation") });
      return;
    }

    const payload = {
      name: values.name,
      company_name: values.company_name?.trim() || null,
      email: values.email || null,
      phone,
      phone_country_iso: region,
      secondary_phone: secondaryE164 ?? secondary,
      secondary_phone_e164: secondaryE164,
      date_of_birth: values.date_of_birth?.trim() || null,
      gender: values.gender?.trim() || null,
      notes: values.notes || null,
      delivery_country: values.delivery_country?.trim() || null,
      delivery_governorate: values.delivery_governorate?.trim() || null,
      delivery_city: values.delivery_city?.trim() || null,
      delivery_district: values.delivery_district?.trim() || null,
      delivery_city_area: values.delivery_district?.trim() || values.delivery_city?.trim() || null,
      delivery_address: values.delivery_address?.trim() || values.street?.trim() || null,
      delivery_lat: latitude,
      delivery_lng: longitude,
      age: null as number | null,
      ...(isEdit ? {} : { source: defaultSource ?? ("manual" as const) }),
    };

    const saveAddress = async (customerId: string) => {
      if (!payload.delivery_address && !payload.delivery_district && !payload.delivery_city && !values.street?.trim()) return;
      let addressId = defaultAddressId;
      if (!addressId) {
        const listed = await supabase.rpc("customer_delivery_address_list", { p_customer_id: customerId });
        const rows = Array.isArray(listed.data) ? listed.data as Array<Record<string, unknown>> : [];
        const preferred = rows.find((row) => row.is_default === true) ?? rows[0];
        addressId = typeof preferred?.id === "string" ? preferred.id : null;
      }
      const { error } = await supabase.rpc("customer_delivery_address_save", {
        p_customer_id: customerId,
        p_id: addressId,
        p_is_default: true,
        p_country: payload.delivery_country,
        p_governorate: payload.delivery_governorate,
        p_city: payload.delivery_city,
        p_district: payload.delivery_district,
        p_street: values.street?.trim() || null,
        p_building_number: values.building_number?.trim() || null,
        p_floor: values.floor?.trim() || null,
        p_apartment: values.apartment?.trim() || null,
        p_landmark: values.landmark?.trim() || null,
        p_address_line: payload.delivery_address,
        p_latitude: latitude,
        p_longitude: longitude,
      });
      if (error) throw new Error(error.message);
    };

    if (isEdit && customer) {
      update.mutate(
        {
          id: customer.id,
          values: payload,
          previous: {
            phone: customer.phone,
            phone_country_iso: customer.phone_country_iso,
            phone_e164: customer.phone_e164,
          },
        },
        {
          onSuccess: () => {
            void saveAddress(customer.id).then(() => {
              onClose();
              form.reset();
            }).catch((error: unknown) => form.setError("root", { message: mapError(error) }));
          },
          onError: (e) => form.setError("root", { message: mapError(e) }),
        },
      );
    } else {
      create.mutate(payload, {
        onSuccess: (created) => {
          void saveAddress(created.id).then(() => {
            onCreated?.(created);
            onClose();
            form.reset();
          }).catch((error: unknown) => form.setError("root", { message: mapError(error) }));
        },
        onError: (e) => form.setError("root", { message: mapError(e) }),
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="flex max-h-[min(92vh,880px)] w-[min(96vw,44rem)] max-w-2xl flex-col gap-0 overflow-hidden bg-card p-0 text-foreground sm:rounded-2xl">
        <DialogHeader className="shrink-0 space-y-1 border-b border-border/60 px-6 py-4 text-start">
          <DialogTitle className="text-lg">
            {isEdit ? t("forms.customer.editTitle") : t("forms.customer.newTitle")}
          </DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {isEdit ? t("forms.customer.editSubtitle") : t("forms.customer.newSubtitle")}
          </DialogDescription>
        </DialogHeader>

        <Form {...form}>
          <form
            onSubmit={form.handleSubmit(onSubmit)}
            className="flex min-h-0 flex-1 flex-col"
          >
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
              {form.formState.errors.root && (
                <p className="rounded-lg border border-destructive/20 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                  {form.formState.errors.root.message}
                </p>
              )}

              <section className="space-y-3">
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                  {t("forms.customer.sections.identity")}
                </p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField control={form.control} name="name" render={({ field }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel>{t("forms.customer.name")}</FormLabel>
                      <FormControl>
                        <Input placeholder={t("forms.customer.fullName")} className="bg-background/50 border-border/70" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={form.control} name="company_name" render={({ field }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel>{t("forms.customer.companyName")}</FormLabel>
                      <FormControl>
                        <Input
                          placeholder={t("forms.customer.companyNamePlaceholder")}
                          className="bg-background/50 border-border/70"
                          {...field}
                        />
                      </FormControl>
                      <p className="text-xs text-muted-foreground">{t("forms.customer.companyNameHint")}</p>
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={form.control} name="date_of_birth" render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("forms.customer.dateOfBirth")}</FormLabel>
                      <FormControl>
                        <Input type="date" className="bg-background/50 border-border/70" dir="ltr" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField control={form.control} name="gender" render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("forms.customer.gender")}</FormLabel>
                      <Select value={field.value || "__empty__"} onValueChange={(value) => field.onChange(value === "__empty__" ? "" : value)}>
                        <FormControl>
                          <SelectTrigger className="bg-background/50 border-border/70">
                            <SelectValue placeholder={t("forms.customer.genderPlaceholder")} />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent>
                          <SelectItem value="__empty__">{t("forms.customer.notSet")}</SelectItem>
                          <SelectItem value="Male">{t("forms.customer.genderOptions.male")}</SelectItem>
                          <SelectItem value="Female">{t("forms.customer.genderOptions.female")}</SelectItem>
                          <SelectItem value="Other">{t("forms.customer.genderOptions.other")}</SelectItem>
                          <SelectItem value="Prefer not to say">{t("forms.customer.genderOptions.preferNotToSay")}</SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )} />
                </div>
              </section>

              <section className="space-y-3">
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                  {t("forms.customer.sections.contact")}
                </p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField control={form.control} name="email" render={({ field }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel>{t("forms.customer.email")}</FormLabel>
                      <FormControl>
                        <Input type="email" placeholder={t("forms.customer.emailPlaceholder")} className="bg-background/50 border-border/70" dir="ltr" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                  <FormField
                    control={form.control}
                    name="phone"
                    render={({ field }) => (
                      <FormItem className="sm:col-span-2">
                        <FormLabel>{t("forms.customer.phone")}</FormLabel>
                        <FormControl>
                          <CustomerPhoneInput
                            phone={field.value ?? ""}
                            region={phoneRegion}
                            onPhoneChange={field.onChange}
                            onRegionChange={(next) => {
                              setPhoneRegion(next);
                              form.setValue("phone_country_iso", next ?? "");
                            }}
                            disabled={isPending}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="secondary_phone"
                    render={({ field }) => (
                      <FormItem className="sm:col-span-2">
                        <FormLabel>{t("forms.customer.secondaryPhone")}</FormLabel>
                        <FormControl>
                          <CustomerPhoneInput
                            phone={field.value ?? ""}
                            region={secondaryRegion}
                            onPhoneChange={field.onChange}
                            onRegionChange={setSecondaryRegion}
                            disabled={isPending}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                </div>
              </section>

              <section className="space-y-3">
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                  {t("forms.customer.sections.delivery")}
                </p>
                <div className="grid gap-4 sm:grid-cols-2">
                  {([
                    ["delivery_country", "forms.customer.country"],
                    ["delivery_governorate", "forms.customer.governorate"],
                    ["delivery_city", "forms.customer.city"],
                    ["delivery_district", "forms.customer.district"],
                    ["street", "forms.customer.street"],
                    ["building_number", "forms.customer.buildingNumber"],
                    ["floor", "forms.customer.floor"],
                    ["apartment", "forms.customer.apartment"],
                    ["landmark", "forms.customer.landmark"],
                    ["delivery_lat", "forms.customer.latitude"],
                    ["delivery_lng", "forms.customer.longitude"],
                  ] as const).map(([name, label]) => (
                    <FormField key={name} control={form.control} name={name} render={({ field }) => (
                      <FormItem>
                        <FormLabel>{t(label)}</FormLabel>
                        <FormControl>
                          <Input className="bg-background/50 border-border/70" dir={name.includes("lat") || name.includes("lng") ? "ltr" : undefined} {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )} />
                  ))}
                  <FormField control={form.control} name="delivery_address" render={({ field }) => (
                    <FormItem className="sm:col-span-2">
                      <FormLabel>{t("forms.customer.detailedAddress")}</FormLabel>
                      <FormControl>
                        <Input className="bg-background/50 border-border/70" {...field} />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )} />
                </div>
              </section>

              <section className="space-y-3">
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                  {t("forms.customer.sections.notes")}
                </p>
                <FormField control={form.control} name="notes" render={({ field }) => (
                  <FormItem>
                    <FormLabel>{t("forms.customer.notes")}</FormLabel>
                    <FormControl>
                      <textarea
                        placeholder={t("forms.customer.optionalNotes")}
                        rows={5}
                        className="w-full rounded-xl border border-border/70 bg-background/50 px-3 py-2.5 text-sm outline-none transition-colors placeholder:text-muted-foreground focus:border-primary/40 resize-y min-h-[7.5rem]"
                        {...field}
                      />
                    </FormControl>
                    <p className="text-xs text-muted-foreground">{t("forms.customer.notesHint")}</p>
                    <FormMessage />
                  </FormItem>
                )} />
              </section>

              {isEdit && customer ? (
                <section className="grid gap-3 rounded-xl border border-border/60 bg-muted/20 px-4 py-3 text-xs text-muted-foreground sm:grid-cols-2">
                  <div>
                    <p className="font-medium text-foreground/80">{t("forms.customer.meta.created")}</p>
                    <p className="mt-0.5 tabular-nums">{fmtDate(customer.created_at, i18n.language)}</p>
                  </div>
                  <div>
                    <p className="font-medium text-foreground/80">{t("forms.customer.meta.updated")}</p>
                    <p className="mt-0.5 tabular-nums">{fmtDate(customer.updated_at, i18n.language)}</p>
                  </div>
                </section>
              ) : null}
            </div>

            <DialogFooter className="shrink-0 gap-2 border-t border-border/60 bg-card px-6 py-4 sm:justify-end">
              <Button type="button" variant="outline" onClick={onClose} className="border-border/70">
                {t("buttons.cancel")}
              </Button>
              <Button type="submit" disabled={isPending}>
                {isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : isEdit ? t("buttons.saveChanges") : t("forms.customer.add")}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
