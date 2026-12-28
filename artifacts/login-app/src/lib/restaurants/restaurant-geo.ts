export type RestaurantLatLng = { lat: number; lng: number };

export type RestaurantCoverage =
  | { kind: "circle"; lat: number; lng: number; radius_m: number }
  | { kind: "polygon"; points: RestaurantLatLng[] };

export const RESTAURANT_ISO_CURRENCIES = [
  "AED", "AFN", "ALL", "AMD", "ANG", "AOA", "ARS", "AUD", "AWG", "AZN",
  "BAM", "BBD", "BDT", "BGN", "BHD", "BIF", "BMD", "BND", "BOB", "BRL",
  "BSD", "BTN", "BWP", "BYN", "BZD", "CAD", "CDF", "CHF", "CLP", "CNY",
  "COP", "CRC", "CUP", "CVE", "CZK", "DJF", "DKK", "DOP", "DZD", "EGP",
  "ERN", "ETB", "EUR", "FJD", "FKP", "GBP", "GEL", "GHS", "GIP", "GMD",
  "GNF", "GTQ", "GYD", "HKD", "HNL", "HTG", "HUF", "IDR", "ILS", "INR",
  "IQD", "IRR", "ISK", "JMD", "JOD", "JPY", "KES", "KGS", "KHR", "KMF",
  "KRW", "KWD", "KYD", "KZT", "LAK", "LBP", "LKR", "LRD", "LSL", "LYD",
  "MAD", "MDL", "MGA", "MKD", "MMK", "MNT", "MOP", "MRU", "MUR", "MVR",
  "MWK", "MXN", "MYR", "MZN", "NAD", "NGN", "NIO", "NOK", "NPR", "NZD",
  "OMR", "PAB", "PEN", "PGK", "PHP", "PKR", "PLN", "PYG", "QAR", "RON",
  "RSD", "RUB", "RWF", "SAR", "SBD", "SCR", "SDG", "SEK", "SGD", "SHP",
  "SLE", "SOS", "SRD", "SSP", "STN", "SYP", "SZL", "THB", "TJS", "TMT",
  "TND", "TOP", "TRY", "TTD", "TWD", "TZS", "UAH", "UGX", "USD", "UYU",
  "UZS", "VES", "VND", "VUV", "WST", "XAF", "XCD", "XOF", "XPF", "YER",
  "ZAR", "ZMW", "ZWL",
] as const;

const IMPERIAL_COUNTRIES = new Set(["US", "LR", "MM"]);

export function restaurantDistanceUnit(country: string | null | undefined, stored?: string | null): "metric" | "imperial" {
  if (stored === "imperial" || stored === "metric") return stored;
  const code = (country ?? "").trim().toUpperCase();
  return IMPERIAL_COUNTRIES.has(code) ? "imperial" : "metric";
}

export function restaurantDisplayDistance(meters: number, unit: "metric" | "imperial"): { value: number; unit: "km" | "mi" } {
  if (unit === "imperial") return { value: Math.round((meters / 1609.344) * 100) / 100, unit: "mi" };
  return { value: Math.round((meters / 1000) * 100) / 100, unit: "km" };
}

export function restaurantMetersFromDisplay(value: number, unit: "metric" | "imperial"): number {
  return unit === "imperial" ? value * 1609.344 : value * 1000;
}

const restaurantCountryNameIndex = new Map<string, string>();

export function restaurantCountryCode(value: string | null | undefined): string {
  const raw = (value ?? "").trim();
  if (!raw) return "";
  const upper = raw.toUpperCase();
  if (/^[A-Z]{2}$/.test(upper)) {
    const name = new Intl.DisplayNames(["en"], { type: "region" }).of(upper);
    return name && name !== upper ? upper : "";
  }
  if (restaurantCountryNameIndex.size === 0) {
    for (const locale of ["en", "ar", "de"]) {
      for (const option of restaurantCountryOptions(locale)) {
        restaurantCountryNameIndex.set(normalizeRestaurantPlaceText(option.name), option.code);
      }
    }
    restaurantCountryNameIndex.set(normalizeRestaurantPlaceText("مصر"), "EG");
    restaurantCountryNameIndex.set(normalizeRestaurantPlaceText("Egypt"), "EG");
  }
  return restaurantCountryNameIndex.get(normalizeRestaurantPlaceText(raw)) ?? "";
}

export function restaurantCountryOptions(locale: string): Array<{ code: string; name: string }> {
  const display = new Intl.DisplayNames([locale || "en"], { type: "region" });
  const codes: string[] = [];
  for (let first = 65; first <= 90; first += 1) {
    for (let second = 65; second <= 90; second += 1) {
      const code = String.fromCharCode(first, second);
      const name = display.of(code);
      if (name && name !== code) codes.push(code);
    }
  }
  return codes
    .map((code) => ({ code, name: display.of(code) ?? code }))
    .sort((left, right) => left.name.localeCompare(right.name, locale || "en"));
}

export function restaurantTimeZones(): string[] {
  const supported = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return supported.length > 0 ? supported : ["UTC"];
}

export function restaurantDistanceMeters(from: RestaurantLatLng, to: RestaurantLatLng): number {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const dLat = toRad(to.lat - from.lat);
  const dLng = toRad(to.lng - from.lng);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(from.lat)) * Math.cos(toRad(to.lat)) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function restaurantCoverageContains(coverage: RestaurantCoverage, point: RestaurantLatLng): boolean {
  if (coverage.kind === "circle") {
    return restaurantDistanceMeters(point, { lat: coverage.lat, lng: coverage.lng }) <= coverage.radius_m;
  }
  const points = coverage.points;
  if (points.length < 3) return false;
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const yi = points[i].lat;
    const xi = points[i].lng;
    const yj = points[j].lat;
    const xj = points[j].lng;
    const intersects = (yi > point.lat) !== (yj > point.lat)
      && point.lng < ((xj - xi) * (point.lat - yi)) / ((yj - yi) || Number.EPSILON) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

export function readRestaurantCoverage(kind: unknown, coverage: unknown): RestaurantCoverage | null {
  if (!coverage || typeof coverage !== "object" || Array.isArray(coverage)) return null;
  const row = coverage as Record<string, unknown>;
  if (kind === "circle") {
    const lat = Number(row.lat);
    const lng = Number(row.lng);
    const radius = Number(row.radius_m);
    if (![lat, lng, radius].every(Number.isFinite)) return null;
    return { kind: "circle", lat, lng, radius_m: radius };
  }
  if (kind === "polygon" && Array.isArray(row.points)) {
    const points = row.points.flatMap((point) => {
      if (!point || typeof point !== "object") return [];
      const item = point as Record<string, unknown>;
      const lat = Number(item.lat);
      const lng = Number(item.lng);
      return Number.isFinite(lat) && Number.isFinite(lng) ? [{ lat, lng }] : [];
    });
    return points.length >= 3 ? { kind: "polygon", points } : null;
  }
  return null;
}

export type RestaurantPlaceHit = {
  label: string;
  lat: number;
  lng: number;
  city: string;
  country: string;
  timezone: string;
};

export type RestaurantPlaceScope = {
  country?: string;
  city?: string;
};

export function normalizeRestaurantPlaceText(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/\s+/g, " ");
}

const RESTAURANT_CITY_ALIASES = [
  ["cairo", "القاهره", "cairo governorate", "محافظه القاهره"],
  ["giza", "الجيزه"],
  ["alexandria", "الاسكندريه"],
  ["nasr city", "مدينه نصر"],
  ["new cairo", "القاهره الجديده", "التجمع"],
  ["6th of october", "السادس من اكتوبر"],
  ["sheikh zayed", "الشيخ زايد"],
  ["riyadh", "الرياض"],
  ["jeddah", "جده"],
  ["dubai", "دبي"],
  ["berlin", "برلين"],
  ["munich", "munchen", "münchen", "ميونخ"],
].map((group) => group.map((item) => normalizeRestaurantPlaceText(item)));

export function restaurantCityNeedles(city: string): string[] {
  const wanted = normalizeRestaurantPlaceText(city);
  if (!wanted) return [];
  const group = RESTAURANT_CITY_ALIASES.find((items) => items.includes(wanted));
  return group ? [...new Set([wanted, ...group])] : [wanted];
}

export function restaurantPlaceMatchesScope(hit: Pick<RestaurantPlaceHit, "label" | "city" | "country">, scope: RestaurantPlaceScope = {}): boolean {
  const country = restaurantCountryCode(scope.country);
  if (country && hit.country && hit.country.toUpperCase() !== country) return false;
  const needles = restaurantCityNeedles(scope.city ?? "");
  if (needles.length === 0) return true;
  const haystack = normalizeRestaurantPlaceText(`${hit.city} ${hit.label}`);
  return needles.some((needle) => haystack.includes(needle));
}

export function restaurantScopedPlaceQuery(query: string, scope: RestaurantPlaceScope = {}): string {
  const text = query.trim();
  const city = (scope.city ?? "").trim();
  if (!city) return text;
  if (normalizeRestaurantPlaceText(text).includes(normalizeRestaurantPlaceText(city))) return text;
  return `${text}, ${city}`;
}

export async function restaurantTimezoneAt(point: RestaurantLatLng): Promise<string> {
  const url = new URL("https://api.open-meteo.com/v1/forecast");
  url.searchParams.set("latitude", String(point.lat));
  url.searchParams.set("longitude", String(point.lng));
  url.searchParams.set("timezone", "auto");
  url.searchParams.set("forecast_days", "1");
  const response = await fetch(url);
  if (!response.ok) return "";
  const body = await response.json() as { timezone?: string };
  return typeof body.timezone === "string" ? body.timezone : "";
}

function mapsApiOrigin(): string {
  const fromVite = import.meta.env?.VITE_API_SERVER_URL;
  return String(fromVite ?? "").replace(/\/$/, "");
}

async function mapsAuthHeaders(): Promise<Record<string, string>> {
  try {
    const { supabase } = await import("@/lib/supabase");
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

export function restaurantSearchLanguages(_query: string, language: string): string[] {
  const requested = (language || "en").trim().slice(0, 2).toLowerCase() || "en";
  const supported = ["ar", "en", "de"];
  const preferred = supported.includes(requested) ? requested : "en";
  return [preferred, ...supported.filter((item) => item !== preferred)];
}

async function withTimezone(hit: RestaurantPlaceHit): Promise<RestaurantPlaceHit> {
  if (hit.timezone) return hit;
  try {
    return { ...hit, timezone: await restaurantTimezoneAt(hit) };
  } catch {
    return hit;
  }
}

async function searchOpenMeteoPlaces(query: string, language: string, scope: RestaurantPlaceScope = {}): Promise<RestaurantPlaceHit[]> {
  const country = restaurantCountryCode(scope.country);
  for (const item of restaurantSearchLanguages(query, language)) {
    const url = new URL("https://geocoding-api.open-meteo.com/v1/search");
    url.searchParams.set("name", restaurantScopedPlaceQuery(query, scope));
    url.searchParams.set("count", "8");
    url.searchParams.set("language", item);
    url.searchParams.set("format", "json");
    if (/^[A-Z]{2}$/.test(country)) url.searchParams.set("countryCode", country);
    const response = await fetch(url);
    if (!response.ok) continue;
    const body = await response.json() as { results?: Array<Record<string, unknown>> };
    const rows = (body.results ?? []).flatMap((row) => {
      const lat = Number(row.latitude);
      const lng = Number(row.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
      const city = typeof row.name === "string" ? row.name : "";
      const country = typeof row.country_code === "string" ? row.country_code.toUpperCase() : "";
      const timezone = typeof row.timezone === "string" ? row.timezone : "";
      const admin = typeof row.admin1 === "string" ? row.admin1 : "";
      const countryName = typeof row.country === "string" ? row.country : country;
      return [{
        label: [city, admin, countryName].filter(Boolean).join(", "),
        lat,
        lng,
        city,
        country,
        timezone,
      }];
    });
    const scoped = rows.filter((row) => restaurantPlaceMatchesScope(row, scope));
    if (scoped.length > 0) return scoped;
  }
  return [];
}

export async function reverseRestaurantPlace(point: RestaurantLatLng, language: string): Promise<RestaurantPlaceHit | null> {
  const params = new URLSearchParams({
    lat: String(point.lat),
    lon: String(point.lng),
    language: language || "en",
  });
  let hit: RestaurantPlaceHit | null = null;
  try {
    const response = await fetch(`${mapsApiOrigin()}/api/maps/reverse?${params.toString()}`, {
      headers: await mapsAuthHeaders(),
    });
    if (response.ok) {
      const body = await response.json() as { result?: RestaurantPlaceHit | null };
      hit = body.result ?? null;
    }
  } catch {
    hit = null;
  }
  if (!hit) {
    const url = new URL("https://nominatim.openstreetmap.org/reverse");
    url.searchParams.set("lat", String(point.lat));
    url.searchParams.set("lon", String(point.lng));
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("accept-language", language || "en");
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    if (!response.ok) throw new Error("place_search_failed");
    const body = await response.json() as {
      display_name?: string;
      address?: Record<string, string | undefined>;
    };
    const address = body.address ?? {};
    const city = address.city || address.town || address.village || address.municipality || address.state || "";
    const country = (address.country_code || "").toUpperCase();
    const label = body.display_name || [city, address.country].filter(Boolean).join(", ");
    if (!label) return null;
    hit = { label, lat: point.lat, lng: point.lng, city, country, timezone: "" };
  }
  return withTimezone({ ...hit, lat: point.lat, lng: point.lng });
}

export async function searchRestaurantPlaces(
  query: string,
  language: string,
  scope: RestaurantPlaceScope = {},
  signal?: AbortSignal,
): Promise<RestaurantPlaceHit[]> {
  const text = query.trim();
  if (text.length < 2) return [];
  const params = new URLSearchParams({ q: text, language: language || "en" });
  const country = restaurantCountryCode(scope.country);
  const city = (scope.city ?? "").trim();
  if (country) params.set("country", country);
  if (city) params.set("city", city);
  try {
    const response = await fetch(`${mapsApiOrigin()}/api/maps/search?${params.toString()}`, {
      headers: await mapsAuthHeaders(),
      signal,
    });
    if (response.ok) {
      const body = await response.json() as { results?: RestaurantPlaceHit[] };
      const results = Array.isArray(body.results) ? body.results.filter((row) => restaurantPlaceMatchesScope(row, scope)) : [];
      if (results.length > 0) return results;
    }
  } catch (error) {
    if (signal?.aborted) throw error;
    /* Fall through to the public geocoder when the local proxy is unavailable. */
  }
  return searchOpenMeteoPlaces(text, language, scope);
}

export async function searchRestaurantAddressPlaces(query: string, language: string): Promise<RestaurantPlaceHit[]> {
  const hits = await searchRestaurantPlaces(query, language);
  if (hits.length > 0) return hits;
  const text = query.trim();
  if (text.length < 2) return [];
  try {
    const url = new URL("https://nominatim.openstreetmap.org/search");
    url.searchParams.set("q", text);
    url.searchParams.set("format", "json");
    url.searchParams.set("limit", "3");
    url.searchParams.set("accept-language", language || "en");
    const response = await fetch(url, { headers: { Accept: "application/json" } });
    if (!response.ok) return [];
    const body = await response.json() as Array<{ lat?: string; lon?: string; display_name?: string }>;
    if (!Array.isArray(body)) return [];
    return body.flatMap((row) => {
      const lat = Number(row.lat);
      const lng = Number(row.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
      return [{
        label: row.display_name ?? text,
        lat,
        lng,
        city: "",
        country: "",
        timezone: "",
      }];
    });
  } catch {
    return [];
  }
}

export async function geocodeRestaurantAddress(
  parts: { governorate?: string; cityArea?: string; address?: string },
  language: string,
): Promise<RestaurantPlaceHit[]> {
  const queries = [
    [parts.address, parts.cityArea, parts.governorate],
    [parts.cityArea, parts.governorate],
    [parts.address, parts.cityArea],
    [parts.cityArea],
    [parts.governorate],
  ]
    .map((row) => row.map((part) => (part ?? "").trim()).filter(Boolean).join("، "))
    .filter((query, index, all) => query.length >= 2 && all.indexOf(query) === index);
  for (const query of queries) {
    const hits = await searchRestaurantAddressPlaces(query, language);
    if (hits.length > 0) return hits;
  }
  return [];
}
