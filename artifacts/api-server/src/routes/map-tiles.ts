import { Router, type IRouter, type Request, type Response as ExpressResponse } from "express";
import { requireSupabaseAuth } from "../middleware/supabase-auth.js";
import { confineToPathPrefixes } from "../middleware/confine-router-paths.js";

const router: IRouter = Router();
router.use(confineToPathPrefixes("/maps"));
const TILE_TTL_MS = 24 * 60 * 60 * 1000;
const TILE_CACHE_LIMIT = 400;
const RATE_LIMIT = 800;
const RATE_WINDOW_MS = 60_000;
const cache = new Map<string, { body: Buffer; contentType: string; expires: number }>();
const hits = new Map<string, { count: number; reset: number }>();

export function parseOsmTile(zRaw: string, xRaw: string, yRaw: string): { z: number; x: number; y: number } | null {
  if (!/^\d+$/.test(zRaw) || !/^\d+$/.test(xRaw) || !/^\d+$/.test(yRaw)) return null;
  const z = Number(zRaw);
  const x = Number(xRaw);
  const y = Number(yRaw);
  if (z > 19) return null;
  const limit = 2 ** z;
  if (x >= limit || y >= limit) return null;
  return { z, x, y };
}

function clientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || "unknown";
}

function allowTileRequest(ip: string): boolean {
  const now = Date.now();
  const current = hits.get(ip);
  if (!current || current.reset <= now) {
    hits.set(ip, { count: 1, reset: now + RATE_WINDOW_MS });
    return true;
  }
  current.count += 1;
  return current.count <= RATE_LIMIT;
}

function rememberTile(key: string, body: Buffer, contentType: string): void {
  if (cache.size >= TILE_CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { body, contentType, expires: Date.now() + TILE_TTL_MS });
}

const SEARCH_CACHE_LIMIT = 200;
const searchCache = new Map<string, { expires: number; results: PlaceHit[] }>();
let nominatimChain = Promise.resolve();
let lastNominatimAt = 0;

type PlaceHit = {
  label: string;
  lat: number;
  lng: number;
  city: string;
  country: string;
  timezone: string;
};

const MAP_USER_AGENT = "ValueORRestaurantMap/1.0 (+https://valueor.org)";

export function restaurantSearchLanguages(_query: string, language: string): string[] {
  const requested = (language || "en").trim().slice(0, 2).toLowerCase() || "en";
  const supported = ["ar", "en", "de"];
  const preferred = supported.includes(requested) ? requested : "en";
  return [preferred, ...supported.filter((item) => item !== preferred)];
}

function readLanguage(raw: unknown): string {
  const value = String(raw ?? "en").trim().slice(0, 2).toLowerCase();
  return /^[a-z]{2}$/.test(value) ? value : "en";
}

function readCountry(raw: unknown): string {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  const upper = value.toUpperCase();
  if (/^[A-Z]{2}$/.test(upper)) {
    const name = new Intl.DisplayNames(["en"], { type: "region" }).of(upper);
    return name && name !== upper ? upper : "";
  }
  const needle = normalizePlaceText(value);
  if (needle === "egypt" || needle === "مصر") return "EG";
  for (const locale of ["en", "ar", "de"]) {
    const display = new Intl.DisplayNames([locale], { type: "region" });
    for (let first = 65; first <= 90; first += 1) {
      for (let second = 65; second <= 90; second += 1) {
        const code = String.fromCharCode(first, second);
        const name = display.of(code);
        if (name && name !== code && normalizePlaceText(name) === needle) return code;
      }
    }
  }
  return "";
}

function rememberSearch(key: string, results: PlaceHit[]): void {
  if (searchCache.size >= SEARCH_CACHE_LIMIT) {
    const oldest = searchCache.keys().next().value;
    if (oldest) searchCache.delete(oldest);
  }
  searchCache.set(key, { results, expires: Date.now() + 10 * 60_000 });
}

function nominatimFetch(url: string): Promise<Response> {
  const run = nominatimChain.then(async () => {
    const wait = Math.max(0, 1100 - (Date.now() - lastNominatimAt));
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    lastNominatimAt = Date.now();
    return fetch(url, {
      headers: { Accept: "application/json", "User-Agent": MAP_USER_AGENT },
      signal: AbortSignal.timeout(8000),
    });
  });
  nominatimChain = run.then(() => undefined, () => undefined);
  return run;
}

function hitKey(hit: PlaceHit): string {
  return `${hit.lat.toFixed(4)}:${hit.lng.toFixed(4)}`;
}

function normalizePlaceText(value: string): string {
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

const PLACE_CITY_ALIASES = [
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
].map((group) => group.map((item) => normalizePlaceText(item)));

function placeCityNeedles(city: string): string[] {
  const wanted = normalizePlaceText(city);
  if (!wanted) return [];
  const group = PLACE_CITY_ALIASES.find((items) => items.includes(wanted));
  return group ? [...new Set([wanted, ...group])] : [wanted];
}

function placeMatchesScope(hit: PlaceHit, country: string, city: string): boolean {
  if (country && hit.country && hit.country !== country) return false;
  const needles = placeCityNeedles(city);
  if (needles.length === 0) return true;
  const haystack = normalizePlaceText(`${hit.city} ${hit.label}`);
  return needles.some((needle) => haystack.includes(needle));
}

function scopedQuery(query: string, city: string): string {
  const wantedCity = city.trim();
  if (!wantedCity) return query;
  if (normalizePlaceText(query).includes(normalizePlaceText(wantedCity))) return query;
  return `${query}, ${wantedCity}`;
}

function mergeHits(groups: PlaceHit[][]): PlaceHit[] {
  const seen = new Set<string>();
  const merged: PlaceHit[] = [];
  for (const group of groups) {
    for (const hit of group) {
      const key = hitKey(hit);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(hit);
      if (merged.length >= 6) return merged;
    }
  }
  return merged;
}

async function searchOpenMeteo(query: string, language: string, country: string, city: string): Promise<PlaceHit[]> {
  const url = new URL("https://geocoding-api.open-meteo.com/v1/search");
  url.searchParams.set("name", scopedQuery(query, city));
  url.searchParams.set("count", "8");
  url.searchParams.set("language", language);
  url.searchParams.set("format", "json");
  if (country) url.searchParams.set("countryCode", country);
  const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!response.ok) return [];
  const body = await response.json() as { results?: Array<Record<string, unknown>> };
  return (body.results ?? []).flatMap((row) => {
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
}

async function searchNominatim(query: string, language: string, country: string, city: string): Promise<PlaceHit[]> {
  const url = new URL("https://nominatim.openstreetmap.org/search");
  url.searchParams.set("q", scopedQuery(query, city));
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("addressdetails", "1");
  url.searchParams.set("limit", "8");
  url.searchParams.set("accept-language", language);
  if (country) url.searchParams.set("countrycodes", country.toLowerCase());
  const response = await nominatimFetch(url.toString());
  if (!response.ok) return [];
  const body = await response.json() as Array<Record<string, unknown>>;
  if (!Array.isArray(body)) return [];
  return body.flatMap((row) => {
    const lat = Number(row.lat);
    const lng = Number(row.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return [];
    const address = row.address && typeof row.address === "object" ? row.address as Record<string, unknown> : {};
    const city = [address.city, address.town, address.village, address.municipality, address.state]
      .find((item) => typeof item === "string" && item.trim()) as string | undefined;
    const country = typeof address.country_code === "string" ? address.country_code.toUpperCase() : "";
    const label = typeof row.display_name === "string" ? row.display_name : [city, country].filter(Boolean).join(", ");
    if (!label) return [];
    return [{ label, lat, lng, city: city ?? "", country, timezone: "" }];
  });
}

// Staff geocoding stays authenticated. Public website checkout falls back to the
// browser geocoder when this proxy returns 401. Map tiles stay public because
// anonymous visitors load them through image requests, and tiles carry no tenant data.
router.get("/maps/search", requireSupabaseAuth, async (req: Request, res: ExpressResponse) => {
  const query = String(req.query.q ?? "").trim();
  if (query.length < 2 || query.length > 120) {
    res.status(400).json({ error: "invalid_query" });
    return;
  }
  if (!allowTileRequest(clientIp(req))) {
    res.status(429).json({ error: "search_rate_limited" });
    return;
  }
  const language = readLanguage(req.query.language);
  const country = readCountry(req.query.country);
  const city = String(req.query.city ?? "").trim().slice(0, 80);
  const cacheKey = `${language}:${country}:${city.toLowerCase()}:${query.toLowerCase()}`;
  const cached = searchCache.get(cacheKey);
  if (cached && cached.expires > Date.now()) {
    res.json({ results: cached.results });
    return;
  }
  try {
    const languages = restaurantSearchLanguages(query, language);
    const nominatim = (await searchNominatim(query, languages[0] ?? language, country, city))
      .filter((hit) => placeMatchesScope(hit, country, city));
    const meteoGroups: PlaceHit[][] = [];
    for (const item of languages) {
      const rows = (await searchOpenMeteo(query, item, country, city))
        .filter((hit) => placeMatchesScope(hit, country, city));
      if (rows.length > 0) {
        meteoGroups.push(rows);
        break;
      }
    }
    const results = mergeHits([nominatim, ...meteoGroups]);
    rememberSearch(cacheKey, results);
    res.json({ results });
  } catch {
    res.status(502).json({ error: "place_search_failed" });
  }
});

router.get("/maps/reverse", requireSupabaseAuth, async (req: Request, res: ExpressResponse) => {
  const lat = Number(req.query.lat);
  const lng = Number(req.query.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) {
    res.status(400).json({ error: "invalid_point" });
    return;
  }
  if (!allowTileRequest(clientIp(req))) {
    res.status(429).json({ error: "search_rate_limited" });
    return;
  }
  const language = readLanguage(req.query.language);
  try {
    const url = new URL("https://nominatim.openstreetmap.org/reverse");
    url.searchParams.set("lat", String(lat));
    url.searchParams.set("lon", String(lng));
    url.searchParams.set("format", "jsonv2");
    url.searchParams.set("accept-language", language);
    const response = await nominatimFetch(url.toString());
    if (!response.ok) {
      res.status(502).json({ error: "place_search_failed" });
      return;
    }
    const body = await response.json() as { display_name?: string; address?: Record<string, string | undefined> };
    const address = body.address ?? {};
    const city = address.city || address.town || address.village || address.municipality || address.state || "";
    const country = (address.country_code || "").toUpperCase();
    const label = body.display_name || [city, address.country].filter(Boolean).join(", ");
    res.json({
      result: label ? { label, lat, lng, city, country, timezone: "" } : null,
    });
  } catch {
    res.status(502).json({ error: "place_search_failed" });
  }
});

router.get("/maps/osm/:z/:x/:y", async (req: Request, res: ExpressResponse) => {
  const tile = parseOsmTile(String(req.params.z ?? ""), String(req.params.x ?? ""), String(req.params.y ?? ""));
  if (!tile) {
    res.status(400).json({ error: "invalid_tile" });
    return;
  }
  if (!allowTileRequest(clientIp(req))) {
    res.status(429).json({ error: "tile_rate_limited" });
    return;
  }

  const key = `${tile.z}/${tile.x}/${tile.y}`;
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) {
    res.setHeader("Content-Type", cached.contentType);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.send(cached.body);
    return;
  }

  try {
    const upstream = await fetch(`https://tile.openstreetmap.org/${key}.png`, {
      headers: {
        Accept: "image/png",
        "User-Agent": "ValueORRestaurantMap/1.0 (+https://valueor.org)",
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!upstream.ok) {
      res.status(502).json({ error: "tile_unavailable" });
      return;
    }
    const body = Buffer.from(await upstream.arrayBuffer());
    const contentType = upstream.headers.get("content-type") || "image/png";
    rememberTile(key, body, contentType);
    res.setHeader("Content-Type", contentType);
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.send(body);
  } catch {
    res.status(502).json({ error: "tile_unavailable" });
  }
});

export default router;
