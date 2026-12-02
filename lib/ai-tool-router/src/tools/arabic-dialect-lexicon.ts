/**
 * Shared colloquial Arabic commerce lexicon (Egyptian, Gulf, Levantine, Maghrebi).
 * Used so intent fillers never become catalog search terms, and so want/have/help
 * gates recognize the same speech across dialects.
 */

/** Want / need verbs across dialects — folded forms preferred for stopword sets. */
export const ARABIC_DIALECT_WANT_TERMS = [
  // Egyptian
  "عايز",
  "عايزه",
  "عايزة",
  "عايزين",
  "عاوز",
  "عاوزه",
  "عاوزة",
  "عاوزين",
  "محتاج",
  "محتاجة",
  "محتاجين",
  // Gulf
  "ابي",
  "أبي",
  "ابغى",
  "أبغى",
  "ابغي",
  "أبغي",
  "ابغا",
  "أبغا",
  "ودي",
  "اود",
  "أود",
  "احتاج",
  "أحتاج",
  // Levantine
  "بدي",
  "بدك",
  "بدنا",
  "بدو",
  "بدها",
  // Formal / Maghrebi-adjacent
  "اريد",
  "أريد",
  "بغيت",
  "نبغي",
  "نحتاج",
] as const;

/** Have / availability cues. */
export const ARABIC_DIALECT_HAVE_TERMS = [
  "عندك",
  "عندكم",
  "عندكو",
  "عندكوا",
  "عندكن",
  "فيكم",
  "فيكو",
  "فيه",
  "فى",
  "في",
  "موجود",
  "موجودة",
  "متاح",
  "متاحة",
  "متوفر",
  "متوفرة",
] as const;

/** How / what meta words for help & capability asks. */
export const ARABIC_DIALECT_HOW_WHAT_TERMS = [
  "ايه",
  "إيه",
  "اية",
  "اي",
  "ايش",
  "وش",
  "وشو",
  "شنو",
  "شو",
  "مين",
  "منو",
  "ليه",
  "ليش",
  "فين",
  "وين",
  "امتى",
  "امتي",
  "متى",
  "ازاي",
  "إزاي",
  "اذاي",
  "ازاى",
  "ازين",
  "كيف",
  "كيفك",
  "شلون",
  "شلونك",
  "كيفين",
] as const;

/** Courtesy / browse fillers that must not become product queries. */
export const ARABIC_DIALECT_FILLER_TERMS = [
  "لو",
  "سمحت",
  "من فضلك",
  "منفضلك",
  "لو سمحت",
  "الله يخليك",
  "جزاك الله",
  "ممكن",
  "طيب",
  "طب",
  "او",
  "أو",
  "يا خوي",
  "يا اخوي",
  "يا أخي",
  "يا اختي",
  "يا أختي",
  "حبيبي",
  "حبيبتي",
  "طال عمرك",
  "تقدر",
  "بتقدر",
  "تقدرون",
  "تقدرو",
  "تعرف",
  "وريني",
  "ورّيني",
  "ورجيني",
  "فرجيني",
  "شوفلي",
  "شوف",
  "هات",
  "جيب",
  "قولي",
  "قولّي",
  "قلي",
] as const;

/** Buy verbs. */
export const ARABIC_DIALECT_BUY_TERMS = [
  "اشتري",
  "أشتري",
  "نشتري",
  "هشتري",
  "هاشتري",
  "حشتري",
  "بشتري",
  "أشتري",
  "شراء",
  "ابتاع",
] as const;

export function arabicDialectWantAlternation(): string {
  return ARABIC_DIALECT_WANT_TERMS.join("|");
}

export function arabicDialectHaveAlternation(): string {
  return ARABIC_DIALECT_HAVE_TERMS.join("|");
}

export function arabicDialectHowWhatAlternation(): string {
  return ARABIC_DIALECT_HOW_WHAT_TERMS.join("|");
}

/** All filler tokens for catalog stopword sets (raw, not folded). */
export function arabicDialectCatalogStopwords(): readonly string[] {
  return [
    ...ARABIC_DIALECT_WANT_TERMS,
    ...ARABIC_DIALECT_HAVE_TERMS,
    ...ARABIC_DIALECT_HOW_WHAT_TERMS,
    ...ARABIC_DIALECT_FILLER_TERMS,
    ...ARABIC_DIALECT_BUY_TERMS,
  ];
}
