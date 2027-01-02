export const WEBSITE_BACKGROUND_CATEGORIES = ["restaurant", "retail", "services", "business", "abstract"] as const;

export type WebsiteBackgroundCategory = (typeof WEBSITE_BACKGROUND_CATEGORIES)[number];

export type WebsiteBackgroundTemplate = {
  id: string;
  category: WebsiteBackgroundCategory;
  nameKey: string;
  background: string;
  tone: "light" | "dark";
  image?: string;
};

/** CSS-only backgrounds so published sites stay self-contained and responsive. */
export const WEBSITE_BACKGROUNDS: WebsiteBackgroundTemplate[] = [
  { id: "ember-table", category: "restaurant", nameKey: "emberTable", tone: "dark", background: "radial-gradient(1200px 600px at 10% -10%, #7c2d12 0%, transparent 55%), linear-gradient(160deg, #1c1917 0%, #292524 48%, #44403c 100%)" },
  { id: "olive-linen", category: "restaurant", nameKey: "oliveLinen", tone: "dark", background: "linear-gradient(180deg, rgba(255,255,255,0.04) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.03) 1px, transparent 1px), linear-gradient(145deg, #1f2a24 0%, #3f4f46 55%, #d6d3c9 140%)" },
  { id: "saffron-night", category: "restaurant", nameKey: "saffronNight", tone: "dark", background: "radial-gradient(circle at 80% 20%, rgba(251, 191, 36, 0.28), transparent 32%), linear-gradient(135deg, #111827 0%, #1f2937 40%, #78350f 100%)" },
  { id: "gallery-retail", category: "retail", nameKey: "galleryRetail", tone: "light", background: "linear-gradient(180deg, #f8fafc 0%, #e2e8f0 100%)" },
  { id: "midnight-boutique", category: "retail", nameKey: "midnightBoutique", tone: "dark", background: "radial-gradient(circle at 20% 0%, rgba(45, 212, 191, 0.22), transparent 36%), linear-gradient(160deg, #020617 0%, #0f172a 60%, #134e4a 100%)" },
  { id: "soft-commerce", category: "retail", nameKey: "softCommerce", tone: "light", background: "linear-gradient(135deg, #fff7ed 0%, #ffedd5 42%, #fed7aa 100%)" },
  { id: "clinic-air", category: "services", nameKey: "clinicAir", tone: "light", background: "radial-gradient(circle at 0% 0%, #ccfbf1 0%, transparent 42%), linear-gradient(180deg, #f8fafc 0%, #ecfeff 100%)" },
  { id: "studio-stone", category: "services", nameKey: "studioStone", tone: "light", background: "linear-gradient(120deg, #f5f5f4 0%, #e7e5e4 50%, #d6d3d1 100%)" },
  { id: "boardroom", category: "business", nameKey: "boardroom", tone: "dark", background: "linear-gradient(160deg, #0b1220 0%, #111827 45%, #1e293b 100%)" },
  { id: "paper-grid", category: "business", nameKey: "paperGrid", tone: "light", background: "linear-gradient(rgba(15, 23, 42, 0.05) 1px, transparent 1px), linear-gradient(90deg, rgba(15, 23, 42, 0.05) 1px, transparent 1px), #f8fafc" },
  { id: "aurora-mesh", category: "abstract", nameKey: "auroraMesh", tone: "dark", background: "radial-gradient(circle at 15% 20%, rgba(45, 212, 191, 0.45), transparent 28%), radial-gradient(circle at 85% 10%, rgba(99, 102, 241, 0.35), transparent 30%), radial-gradient(circle at 50% 90%, rgba(244, 114, 182, 0.28), transparent 32%), #0f172a" },
  { id: "sand-wave", category: "abstract", nameKey: "sandWave", tone: "light", background: "radial-gradient(circle at 100% 0%, rgba(251, 191, 36, 0.35), transparent 30%), linear-gradient(180deg, #fffbeb 0%, #fef3c7 55%, #fde68a 100%)" },
];

const BY_ID = new Map(WEBSITE_BACKGROUNDS.map((item) => [item.id, item]));

function hexLuminance(value: string | null | undefined): number | null {
  const hex = value?.trim() ?? "";
  const raw = /^#([0-9a-f]{6})$/i.exec(hex)?.[1];
  if (!raw) return null;
  const channel = (start: number) => {
    const part = Number.parseInt(raw.slice(start, start + 2), 16) / 255;
    return part <= 0.03928 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

/** Keep text readable on a template without rewriting the saved colors. */
export function websiteReadableColor(color: string | null | undefined, backgroundId: string | null | undefined): string | undefined {
  const tone = websiteBackgroundById(backgroundId)?.tone;
  const luminance = hexLuminance(color);
  if (tone === "dark" && (luminance == null || luminance < 0.4)) return "#f8fafc";
  if (tone === "light" && luminance != null && luminance > 0.7) return "#0f172a";
  return color?.trim() || undefined;
}

export function websiteBackgroundById(id: string | null | undefined): WebsiteBackgroundTemplate | null {
  if (!id) return null;
  return BY_ID.get(id) ?? null;
}

export function websitePageBackground(input: {
  backgroundId?: string | null;
  background?: string | null;
  backgroundImageUrl?: string | null;
}): { backgroundColor?: string; background?: string } {
  const template = websiteBackgroundById(input.backgroundId);
  const image = input.backgroundImageUrl?.trim() || template?.image || "";
  const layers = [
    image ? `url("${image.replace(/"/g, "")}") center / cover no-repeat` : "",
    template?.background ?? "",
  ].filter(Boolean);
  if (layers.length === 0) {
    return input.background ? { backgroundColor: input.background } : {};
  }
  return {
    backgroundColor: input.background || undefined,
    background: layers.join(", "),
  };
}
