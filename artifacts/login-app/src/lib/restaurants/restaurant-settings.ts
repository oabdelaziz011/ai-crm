export const RESTAURANT_FEATURE_CODE = "restaurants";
export const RESTAURANT_SETTINGS_VIEW = "restaurant.settings.view";
export const RESTAURANT_SETTINGS_MANAGE = "restaurant.settings.manage";

export const RESTAURANT_CONTENT_LANGUAGES = ["ar", "en", "de"] as const;
export type RestaurantContentLanguage = (typeof RESTAURANT_CONTENT_LANGUAGES)[number];

export const RESTAURANT_WEEKDAYS = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;

export type RestaurantWeekday = (typeof RESTAURANT_WEEKDAYS)[number];

export type RestaurantDayHours = {
  closed: boolean;
  open: string;
  close: string;
};

export type RestaurantHours = Partial<Record<RestaurantWeekday, RestaurantDayHours>>;

export type RestaurantSettingsRow = {
  company_id: string;
  enabled: boolean;
  business_type: "restaurant" | "cafe";
  default_currency: string | null;
  default_content_language: RestaurantContentLanguage | null;
  tax_mode: "inclusive" | "exclusive" | null;
  tax_percent: number;
  cart_ttl_minutes: number | null;
  description: string | null;
  ordering_instructions: string | null;
  status: "active" | "disabled";
};

export type RestaurantBranchSettingsRow = {
  branch_id: string;
  company_id: string;
  accepting_orders: boolean;
  hours: RestaurantHours;
  delivery_enabled: boolean;
  pickup_enabled: boolean;
  cod_enabled: boolean;
  online_payment_enabled: boolean;
  assignment_strategy: "manual" | "round_robin" | "quota";
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isRestaurantContentLanguage(value: string | null | undefined): value is RestaurantContentLanguage {
  return value === "ar" || value === "en" || value === "de";
}

export function readRestaurantHours(value: unknown): RestaurantHours {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  const hours: RestaurantHours = {};
  for (const day of RESTAURANT_WEEKDAYS) {
    const raw = source[day];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const row = raw as Record<string, unknown>;
    const open = typeof row.open === "string" ? row.open : "";
    const close = typeof row.close === "string" ? row.close : "";
    hours[day] = {
      closed: row.closed === true,
      open: TIME.test(open) ? open : "",
      close: TIME.test(close) ? close : "",
    };
  }
  return hours;
}

export function emptyRestaurantDay(): RestaurantDayHours {
  return { closed: true, open: "", close: "" };
}

export function restaurantHoursAreValid(hours: RestaurantHours): boolean {
  for (const day of RESTAURANT_WEEKDAYS) {
    const value = hours[day];
    if (!value) continue;
    if (value.closed) {
      if (value.open && !TIME.test(value.open)) return false;
      if (value.close && !TIME.test(value.close)) return false;
      continue;
    }
    if (!TIME.test(value.open) || !TIME.test(value.close)) return false;
  }
  return true;
}
