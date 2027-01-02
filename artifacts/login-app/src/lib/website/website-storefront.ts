import { supabase } from "@/lib/supabase";
import {
  parsePublicWebsite,
  readWebsiteSections,
  reservedWebsiteHost,
  sanitizeWebsiteContent,
  sanitizeWebsiteGallery,
  type PublicWebsite,
  type WebsiteContent,
  type WebsiteSections,
} from "@/lib/website/website-model";

export const WEBSITE_STOREFRONT_PAGE_SIZE = 12;
export const WEBSITE_SHOP_CATALOG_LIMIT = 240;

export function websitePreviewRequested(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("preview") === "1";
}

export function websiteHomeHref(slug: string, preview = websitePreviewRequested()): string {
  return preview ? "/dashboard/website" : `/site/${slug}`;
}

export function websiteStorefrontHref(slug: string, page: "shop" | "order", preview = false): string {
  return preview ? `/site/${slug}/${page}?preview=1` : `/site/${slug}/${page}`;
}

const PREVIEW_SNAPSHOT_PREFIX = "valueor-website-preview:";

/** Builder preview keeps the unsaved homepage look, including the chosen background, for shop and order. */
export function rememberWebsitePreviewSnapshot(slug: string, content: WebsiteContent, sections: WebsiteSections): void {
  if (typeof window === "undefined" || !slug) return;
  sessionStorage.setItem(`${PREVIEW_SNAPSHOT_PREFIX}${slug}`, JSON.stringify({ content, sections }));
}

function readWebsitePreviewSnapshot(slug: string): { content: WebsiteContent; sections: WebsiteSections } | null {
  if (typeof window === "undefined" || !slug) return null;
  try {
    const raw = sessionStorage.getItem(`${PREVIEW_SNAPSHOT_PREFIX}${slug}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { content?: unknown; sections?: unknown };
    return {
      content: sanitizeWebsiteContent(parsed.content),
      sections: readWebsiteSections(parsed.sections),
    };
  } catch {
    return null;
  }
}

export type WebsiteCommerceAccess = {
  restaurants: boolean;
  products: boolean;
  bookings: boolean;
};

export type WebsiteStorefrontSite = {
  site: PublicWebsite;
  companyId: string | null;
  preview: boolean;
  access: WebsiteCommerceAccess;
};

const NO_COMMERCE_ACCESS: WebsiteCommerceAccess = { restaurants: false, products: false, bookings: false };

export async function loadWebsiteCommerceAccess(slug: string): Promise<WebsiteCommerceAccess> {
  const { data, error } = await supabase.rpc("website_public_commerce_access", { p_slug: slug });
  if (error || !data || typeof data !== "object") return NO_COMMERCE_ACCESS;
  const row = data as Record<string, unknown>;
  return {
    restaurants: row.restaurants === true,
    products: row.products === true,
    bookings: row.bookings === true,
  };
}

async function loadPublishedSite(slug: string): Promise<PublicWebsite | null> {
  const { data, error } = await supabase.rpc("website_public_resolve", { p_slug: slug });
  if (error) throw new Error(error.message);
  return parsePublicWebsite(data);
}

async function loadDraftSite(slug: string): Promise<WebsiteStorefrontSite | null> {
  const { data: sessionData } = await supabase.auth.getSession();
  if (!sessionData.session) return null;
  const { data: portal, error: portalError } = await supabase
    .from("customer_portal_settings")
    .select("company_id, slug")
    .eq("slug", slug)
    .maybeSingle();
  if (portalError) throw new Error(portalError.message);
  if (!portal?.company_id) return null;
  const companyId = String(portal.company_id);
  const [{ data: page, error: pageError }, { data: company, error: companyError }] = await Promise.all([
    supabase
      .from("web_presence_pages")
      .select("sections, headline_override, description_override, gallery, content")
      .eq("company_id", companyId)
      .maybeSingle(),
    supabase.from("companies").select("name, logo_url, branding").eq("id", companyId).maybeSingle(),
  ]);
  if (pageError) throw new Error(pageError.message);
  if (companyError) throw new Error(companyError.message);
  if (!page) return null;
  const branding = company?.branding && typeof company.branding === "object" ? company.branding as { colors?: { primary?: string } } : {};
  const content = sanitizeWebsiteContent(page.content);
  return {
    preview: true,
    access: NO_COMMERCE_ACCESS,
    companyId,
    site: {
      slug,
      name: String(company?.name || slug),
      headline: String(page.headline_override || company?.name || slug),
      description: String(page.description_override || ""),
      coverImageUrl: content.hero.imageUrl,
      sections: readWebsiteSections(page.sections),
      branding: {
        logoUrl: typeof company?.logo_url === "string" ? company.logo_url : null,
        primaryColor: typeof branding.colors?.primary === "string" ? branding.colors.primary : null,
        coverImageUrl: content.hero.imageUrl,
      },
      location: { address: null, city: null },
      services: [],
      reservedHost: reservedWebsiteHost(slug),
      bookingPath: `/book/${slug}`,
      gallery: sanitizeWebsiteGallery(page.gallery),
      content,
      workingHours: {},
      chat: null,
    },
  };
}

/** Published visitors see the live site. A signed-in manager can open the draft with ?preview=1. */
export async function loadWebsiteStorefront(slug: string): Promise<WebsiteStorefrontSite | null> {
  const published = await loadPublishedSite(slug);
  const access = await loadWebsiteCommerceAccess(slug);
  if (published) return { site: published, companyId: null, preview: false, access };
  if (!websitePreviewRequested()) return null;
  const draft = await loadDraftSite(slug);
  if (!draft) return null;
  const live = readWebsitePreviewSnapshot(slug);
  const site = live ? {
    ...draft.site,
    content: live.content,
    sections: live.sections,
    coverImageUrl: live.content.hero.imageUrl || draft.site.coverImageUrl,
  } : draft.site;
  return { ...draft, site, access };
}

export function paginateWebsiteItems<T>(items: T[], page: number, pageSize = WEBSITE_STOREFRONT_PAGE_SIZE): { page: number; pages: number; rows: T[] } {
  const pages = Math.max(1, Math.ceil(items.length / pageSize));
  const current = Math.min(Math.max(1, page), pages);
  const start = (current - 1) * pageSize;
  return { page: current, pages, rows: items.slice(start, start + pageSize) };
}
