/** Company reminder time zones use IANA identifiers. Instants stay in UTC. */

export type AppointmentTimezoneMode = "automatic" | "manual";
export type AppointmentTimezoneDetectionSource =
  | "browser"
  | "company_location"
  | "browser_and_location"
  | "manual"
  | "unavailable";

export type LocalTimeResolution = "exact" | "gap" | "ambiguous";

export type ResolvedLocalDateTime = {
  instantIso: string;
  resolution: LocalTimeResolution;
  localDate: string;
  localTime: string;
};

const REGION_ORDER = [
  "Africa",
  "America",
  "Antarctica",
  "Arctic",
  "Asia",
  "Atlantic",
  "Australia",
  "Europe",
  "Indian",
  "Pacific",
  "UTC",
  "Other",
] as const;

const COUNTRY_TIMEZONES: Record<string, string> = {
  egypt: "Africa/Cairo",
  eg: "Africa/Cairo",
  "saudi arabia": "Asia/Riyadh",
  saudi: "Asia/Riyadh",
  sa: "Asia/Riyadh",
  "united arab emirates": "Asia/Dubai",
  uae: "Asia/Dubai",
  ae: "Asia/Dubai",
  qatar: "Asia/Qatar",
  kuwait: "Asia/Kuwait",
  bahrain: "Asia/Bahrain",
  oman: "Asia/Muscat",
  jordan: "Asia/Amman",
  lebanon: "Asia/Beirut",
  iraq: "Asia/Baghdad",
  germany: "Europe/Berlin",
  de: "Europe/Berlin",
  "united kingdom": "Europe/London",
  uk: "Europe/London",
  gb: "Europe/London",
  france: "Europe/Paris",
  italy: "Europe/Rome",
  spain: "Europe/Madrid",
  netherlands: "Europe/Amsterdam",
  japan: "Asia/Tokyo",
  jp: "Asia/Tokyo",
  india: "Asia/Kolkata",
  singapore: "Asia/Singapore",
  turkey: "Europe/Istanbul",
  "south africa": "Africa/Johannesburg",
  nigeria: "Africa/Lagos",
  kenya: "Africa/Nairobi",
  morocco: "Africa/Casablanca",
};

const COUNTRY_ZONE_LISTS: Record<string, string[]> = {
  "united states": [
    "America/New_York",
    "America/Chicago",
    "America/Denver",
    "America/Phoenix",
    "America/Los_Angeles",
    "America/Anchorage",
    "Pacific/Honolulu",
  ],
  usa: [
    "America/New_York",
    "America/Chicago",
    "America/Denver",
    "America/Phoenix",
    "America/Los_Angeles",
    "America/Anchorage",
    "Pacific/Honolulu",
  ],
  us: [
    "America/New_York",
    "America/Chicago",
    "America/Denver",
    "America/Phoenix",
    "America/Los_Angeles",
    "America/Anchorage",
    "Pacific/Honolulu",
  ],
  canada: ["America/Toronto", "America/Winnipeg", "America/Edmonton", "America/Vancouver", "America/Halifax"],
  australia: ["Australia/Sydney", "Australia/Melbourne", "Australia/Brisbane", "Australia/Adelaide", "Australia/Perth"],
};

const CITY_TIMEZONES: Record<string, string> = {
  cairo: "Africa/Cairo",
  "القاهره": "Africa/Cairo",
  "القاهرة": "Africa/Cairo",
  riyadh: "Asia/Riyadh",
  dubai: "Asia/Dubai",
  london: "Europe/London",
  berlin: "Europe/Berlin",
  "new york": "America/New_York",
  "los angeles": "America/Los_Angeles",
  tokyo: "Asia/Tokyo",
};

export function isSupportedIanaTimeZone(value: unknown): boolean {
  const timezone = String(value ?? "").trim();
  if (!timezone) return false;
  if (/^[+-]\d/.test(timezone) || /^(utc|gmt)[+-]/i.test(timezone)) return false;
  try {
    Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(new Date());
  } catch {
    return false;
  }
  if (typeof Intl.supportedValuesOf === "function") {
    return timezone === "UTC" || Intl.supportedValuesOf("timeZone").includes(timezone);
  }
  return timezone === "UTC" || timezone.includes("/");
}

export function normalizeIanaTimeZone(value: unknown): string | null {
  const timezone = String(value ?? "").trim();
  if (!isSupportedIanaTimeZone(timezone)) return null;
  return timezone;
}

export function listSupportedTimeZones(): string[] {
  const supported =
    typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  const zones = new Set<string>(["UTC", ...supported]);
  return [...zones].sort((left, right) => left.localeCompare(right));
}

export function timeZoneRegion(timezone: string): string {
  if (timezone === "UTC" || timezone.startsWith("Etc/")) return "UTC";
  const region = timezone.split("/")[0] ?? "Other";
  return REGION_ORDER.includes(region as (typeof REGION_ORDER)[number]) ? region : "Other";
}

export function timeZoneCity(timezone: string): string {
  const city = timezone.split("/").slice(1).join("/").replace(/_/g, " ");
  return city || timezone;
}

export function timeZoneSearchText(timezone: string): string {
  const extras: string[] = [timezone, timeZoneCity(timezone), timeZoneRegion(timezone)];
  for (const [name, zone] of Object.entries(CITY_TIMEZONES)) {
    if (zone === timezone) extras.push(name);
  }
  for (const [name, zone] of Object.entries(COUNTRY_TIMEZONES)) {
    if (zone === timezone) extras.push(name);
  }
  for (const [name, zones] of Object.entries(COUNTRY_ZONE_LISTS)) {
    if (zones.includes(timezone)) extras.push(name);
  }
  return extras.join(" ").toLowerCase();
}

export function groupTimeZonesByRegion(zones = listSupportedTimeZones()): Array<{ region: string; zones: string[] }> {
  const groups = new Map<string, string[]>();
  for (const zone of zones) {
    const region = timeZoneRegion(zone);
    const list = groups.get(region) ?? [];
    list.push(zone);
    groups.set(region, list);
  }
  return REGION_ORDER.filter((region) => groups.has(region)).map((region) => ({
    region,
    zones: groups.get(region) ?? [],
  }));
}

export function searchTimeZones(query: string, zones = listSupportedTimeZones()): string[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return zones;
  const listed = COUNTRY_ZONE_LISTS[needle];
  return zones.filter((zone) => {
    if (timeZoneSearchText(zone).includes(needle)) return true;
    if (listed?.includes(zone)) return true;
    const alias = CITY_TIMEZONES[needle] ?? COUNTRY_TIMEZONES[needle];
    return alias === zone;
  });
}

function part(parts: Intl.DateTimeFormatPart[], type: Intl.DateTimeFormatPartTypes): string {
  return parts.find((item) => item.type === type)?.value ?? "";
}

export function zonedDateTimeParts(instant: Date, timeZone: string): {
  date: string;
  time: string;
} {
  const zone = normalizeIanaTimeZone(timeZone) ?? "UTC";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  return {
    date: `${part(parts, "year")}-${part(parts, "month")}-${part(parts, "day")}`,
    time: `${part(parts, "hour")}:${part(parts, "minute")}`,
  };
}

export function getTimeZoneOffsetMinutes(instant: Date, timeZone: string): number {
  const zone = normalizeIanaTimeZone(timeZone) ?? "UTC";
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const asUtc = Date.UTC(
    Number(part(parts, "year")),
    Number(part(parts, "month")) - 1,
    Number(part(parts, "day")),
    Number(part(parts, "hour")),
    Number(part(parts, "minute")),
    Number(part(parts, "second")),
  );
  return Math.round((asUtc - instant.getTime()) / 60_000);
}

export function formatUtcOffset(offsetMinutes: number): string {
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absolute = Math.abs(offsetMinutes);
  const hours = String(Math.floor(absolute / 60)).padStart(2, "0");
  const minutes = String(absolute % 60).padStart(2, "0");
  return `UTC${sign}${hours}:${minutes}`;
}

export function isDaylightSavingTime(instant: Date, timeZone: string): boolean {
  const zone = normalizeIanaTimeZone(timeZone) ?? "UTC";
  const year = Number(
    new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric" }).format(instant),
  );
  const january = getTimeZoneOffsetMinutes(new Date(Date.UTC(year, 0, 15, 12)), zone);
  const july = getTimeZoneOffsetMinutes(new Date(Date.UTC(year, 6, 15, 12)), zone);
  if (january === july) return false;
  const standard = Math.min(january, july);
  return getTimeZoneOffsetMinutes(instant, zone) !== standard;
}

function matchingInstants(date: string, time: string, timeZone: string): Date[] {
  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  const utcGuess = Date.UTC(year, month - 1, day, hour || 0, minute || 0, 0, 0);
  const offset = getTimeZoneOffsetMinutes(new Date(utcGuess), timeZone);
  const center = utcGuess - offset * 60_000;
  const matches: Date[] = [];
  for (let delta = -180; delta <= 180; delta += 1) {
    const probe = new Date(center + delta * 60_000);
    const local = zonedDateTimeParts(probe, timeZone);
    if (local.date === date && local.time === time) matches.push(probe);
  }
  const unique = new Map(matches.map((item) => [item.toISOString(), item]));
  return [...unique.values()].sort((left, right) => left.getTime() - right.getTime());
}

/** Convert a local wall time to UTC. Gaps move forward; repeated times use the earlier instant. */
export function resolveLocalDateTime(date: string, time: string, timeZone: string): ResolvedLocalDateTime {
  const zone = normalizeIanaTimeZone(timeZone) ?? "UTC";
  const matches = matchingInstants(date, time, zone);
  if (matches.length === 1) {
    return { instantIso: matches[0]!.toISOString(), resolution: "exact", localDate: date, localTime: time };
  }
  if (matches.length > 1) {
    return { instantIso: matches[0]!.toISOString(), resolution: "ambiguous", localDate: date, localTime: time };
  }

  const [year, month, day] = date.split("-").map(Number);
  const [hour, minute] = time.split(":").map(Number);
  let probe = new Date(Date.UTC(year, month - 1, day, hour || 0, minute || 0, 0, 0) - 14 * 60 * 60_000);
  const limit = probe.getTime() + 48 * 60 * 60_000;
  while (probe.getTime() <= limit) {
    const local = zonedDateTimeParts(probe, zone);
    if (local.date > date || (local.date === date && local.time >= time)) {
      return {
        instantIso: probe.toISOString(),
        resolution: "gap",
        localDate: local.date,
        localTime: local.time,
      };
    }
    probe = new Date(probe.getTime() + 60_000);
  }
  return {
    instantIso: new Date(Date.UTC(year, month - 1, day, hour || 0, minute || 0, 0, 0)).toISOString(),
    resolution: "gap",
    localDate: date,
    localTime: time,
  };
}

export function reinterpretLocalInstant(
  instantIso: string,
  fromTimeZone: string,
  toTimeZone: string,
): ResolvedLocalDateTime {
  const local = zonedDateTimeParts(new Date(instantIso), fromTimeZone);
  return resolveLocalDateTime(local.date, local.time, toTimeZone);
}

export function bookingUsesCompanyTimeZone(bookingTimezone: string | null | undefined, companyTimezone: string): boolean {
  const booking = normalizeIanaTimeZone(bookingTimezone);
  const company = normalizeIanaTimeZone(companyTimezone) ?? "UTC";
  return !booking || booking === "UTC" || booking === company;
}

export function resolveAppointmentSchedulingTimezone(input: {
  bookingTimezone?: string | null;
  companyTimezone?: string | null;
}): string {
  const company = normalizeIanaTimeZone(input.companyTimezone) ?? "UTC";
  const booking = normalizeIanaTimeZone(input.bookingTimezone);
  if (booking && booking !== "UTC") return booking;
  return company;
}

export function detectTimeZoneFromLocation(input: {
  branchTimezone?: string | null;
  branchCity?: string | null;
  branchCountry?: string | null;
  bookingRulesTimezone?: string | null;
  billingAddress?: string | null;
}): { timezone: string | null; reliable: boolean; detail: string } {
  const branchTimezone = normalizeIanaTimeZone(input.branchTimezone);
  if (branchTimezone && branchTimezone !== "UTC") {
    return { timezone: branchTimezone, reliable: true, detail: "branch_timezone" };
  }
  const city = String(input.branchCity ?? "").trim().toLowerCase();
  if (city && CITY_TIMEZONES[city]) {
    return { timezone: CITY_TIMEZONES[city]!, reliable: true, detail: "branch_city" };
  }
  const country = String(input.branchCountry ?? "").trim().toLowerCase();
  if (country && COUNTRY_TIMEZONES[country]) {
    return { timezone: COUNTRY_TIMEZONES[country]!, reliable: true, detail: "branch_country" };
  }
  const rules = normalizeIanaTimeZone(input.bookingRulesTimezone);
  if (rules && rules !== "UTC") {
    return { timezone: rules, reliable: true, detail: "booking_rules" };
  }
  const address = String(input.billingAddress ?? "").trim().toLowerCase();
  if (address) {
    for (const [name, timezone] of Object.entries(CITY_TIMEZONES)) {
      if (address.includes(name)) return { timezone, reliable: true, detail: "billing_address_city" };
    }
    for (const [name, timezone] of Object.entries(COUNTRY_TIMEZONES)) {
      if (name.length > 2 && address.includes(name)) {
        return { timezone, reliable: true, detail: "billing_address_country" };
      }
    }
  }
  return { timezone: null, reliable: false, detail: "unavailable" };
}

export function reconcileDetectedTimeZones(input: {
  browserTimezone?: string | null;
  locationTimezone?: string | null;
}): {
  timezone: string | null;
  source: AppointmentTimezoneDetectionSource;
  conflict: boolean;
  browserTimezone: string | null;
  locationTimezone: string | null;
} {
  const browser = normalizeIanaTimeZone(input.browserTimezone);
  const location = normalizeIanaTimeZone(input.locationTimezone);
  if (browser && location && browser === location) {
    return {
      timezone: browser,
      source: "browser_and_location",
      conflict: false,
      browserTimezone: browser,
      locationTimezone: location,
    };
  }
  if (browser && location && browser !== location) {
    return {
      timezone: null,
      source: "unavailable",
      conflict: true,
      browserTimezone: browser,
      locationTimezone: location,
    };
  }
  if (browser) {
    return {
      timezone: browser,
      source: "browser",
      conflict: false,
      browserTimezone: browser,
      locationTimezone: location,
    };
  }
  if (location) {
    return {
      timezone: location,
      source: "company_location",
      conflict: false,
      browserTimezone: browser,
      locationTimezone: location,
    };
  }
  return {
    timezone: null,
    source: "unavailable",
    conflict: false,
    browserTimezone: null,
    locationTimezone: null,
  };
}

export function describeTimeZone(timezone: string, now = new Date()): {
  timezone: string;
  localTime: string;
  utcOffset: string;
  daylightSaving: boolean;
  region: string;
  city: string;
} {
  const zone = normalizeIanaTimeZone(timezone) ?? "UTC";
  const local = zonedDateTimeParts(now, zone);
  return {
    timezone: zone,
    localTime: `${local.date} ${local.time}`,
    utcOffset: formatUtcOffset(getTimeZoneOffsetMinutes(now, zone)),
    daylightSaving: isDaylightSavingTime(now, zone),
    region: timeZoneRegion(zone),
    city: timeZoneCity(zone),
  };
}

export function detectBrowserTimeZone(): string | null {
  try {
    return normalizeIanaTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return null;
  }
}
