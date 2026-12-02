/**
 * Search-only folding for catalog lookup.
 * Never write the folded form back into the conversation transcript.
 * Letter-class swaps (أ/ا, ة/ه, ى/ي) and stuttered repeats stay reversible variants.
 */

import { arabicDialectCatalogStopwords } from "./arabic-dialect-lexicon.js";

const ARABIC_LETTER = /[\u0600-\u06FF]/u;

export function foldCatalogText(value: string): string {
  return value
    .normalize("NFKC")
    .replace(/[\p{M}\u0640]+/gu, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/([\u0600-\u06FF])\1{2,}/gu, "$1")
    .toLocaleLowerCase();
}

export function foldCatalogToken(value: string): string {
  return foldCatalogText(value).replace(/[^\p{L}\p{N}-]+/gu, "");
}

/**
 * Query-only: strip Arabic conjunction + definite article clitics so
 * "والجزمة" / "الجزمة" hit جزمة stems. Never write folded forms back to transcripts.
 */
export function stripArabicDefiniteArticle(token: string): string {
  let folded = foldCatalogToken(token);
  // Optional leading و- before article or bare noun ("والجزمه" / "وجزمه").
  if (folded.startsWith("و") && folded.length >= 4) {
    const withoutWaw = folded.slice(1);
    if (withoutWaw.startsWith("ال") || withoutWaw.length >= 3) folded = withoutWaw;
  }
  if (folded.startsWith("ال") && folded.length >= 4) return folded.slice(2);
  return folded;
}

/** At most six PostgREST-safe spellings of one token. */
export function catalogSearchVariants(term: string): string[] {
  const folded = foldCatalogToken(term);
  if (folded.length < 2) return [];
  const variants = new Set<string>([folded]);
  if (folded.endsWith("ه")) variants.add(`${folded.slice(0, -1)}ة`);
  if (folded.endsWith("ي")) variants.add(`${folded.slice(0, -1)}ى`);
  if (ARABIC_LETTER.test(folded)) {
    let collapsed = folded;
    for (let pass = 0; pass < 2; pass += 1) {
      const next = collapsed.replace(/([\u0600-\u06FF])\1/u, "$1");
      if (next === collapsed || next.length < 4) break;
      collapsed = next;
      variants.add(collapsed);
      if (collapsed.endsWith("ه")) variants.add(`${collapsed.slice(0, -1)}ة`);
    }
  }
  const alef = folded.indexOf("ا");
  if (alef >= 0 && variants.size < 8) variants.add(`${folded.slice(0, alef)}أ${folded.slice(alef + 1)}`);
  return [...variants].slice(0, 8);
}

/**
 * Bounded typo probes used only after an exact/variant search misses.
 * Vowel insertion plus a few adjacent swaps — not an open edit-distance expansion.
 */

type CatalogClusterKind = "category" | "brand" | "domain";

type CatalogSynonymCluster = {
  kind: CatalogClusterKind;
  /** Canonical members expanded into the search query when any member/stem hits. */
  members: readonly string[];
  /**
   * Optional safe stems (prefix match). Prefer exact membership when a stem would
   * collide with unrelated words (e.g. never use "جز" alone — جزء / جزيرة).
   */
  stems?: readonly string[];
};

/**
 * Bounded EG/MSA/EN retail + domain synonym clusters.
 * Any hit expands the whole cluster (still capped by PRODUCT_SEARCH_MAX_TERMS upstream).
 * - category: retail generics — never match on description alone (avoids software "mobile" hits)
 * - brand: discriminative (ايفون) — used as required AND filters
 * - domain: software/clinic — description matches allowed
 */
const CATALOG_SYNONYM_CLUSTERS: readonly CatalogSynonymCluster[] = [
  {
    kind: "category",
    members: [
      "جزه",
      "جزمه",
      "جزمة",
      "جزم",
      "جزوات",
      "حذاء",
      "احذيه",
      "أحذية",
      "كوتشي",
      "كوتشيه",
      "shoe",
      "shoes",
      "sneaker",
      "sneakers",
      "footwear",
    ],
    stems: ["جزم", "جزه", "جزو", "حذا", "كوتش", "shoe", "sneaker"],
  },
  {
    kind: "category",
    members: ["كرسي", "كراسي", "chair", "chairs", "seat", "seats"],
    stems: ["كرسي", "كراسي", "chair", "seat"],
  },
  {
    kind: "category",
    members: ["بيتزا", "pizza", "pizzas"],
    stems: ["بيتزا", "pizza"],
  },
  {
    kind: "category",
    members: [
      "سماعه",
      "سماعة",
      "سماعات",
      "هيدفون",
      "هيدفونه",
      "headphones",
      "headphone",
      "earphone",
      "earphones",
      "earbuds",
    ],
    stems: ["سماع", "هيدفون", "headphone", "earphone", "earbud"],
  },
  {
    kind: "category",
    members: [
      "موبايل",
      "موبيل",
      "تليفون",
      "تلفون",
      "جوال",
      "هاتف",
      "phone",
      "phones",
      "mobile",
      "smartphone",
      "smartphones",
    ],
    // Do not stem bare "phone" — keeps "iphone" out of the phone category stem set.
    stems: ["موبايل", "موبيل", "تليفون", "تلفون", "جوال", "هاتف", "mobile", "smartphone"],
  },
  {
    kind: "brand",
    members: ["ايفون", "آيفون", "iphone", "iphones"],
    stems: ["ايفون", "iphone"],
  },
  {
    kind: "brand",
    members: ["سامسونج", "سامسونغ", "samsung", "galaxy"],
    stems: ["سامسونج", "سامسونغ", "samsung", "galaxy"],
  },
  {
    kind: "brand",
    members: ["هواوي", "huawei", "honor"],
    stems: ["هواوي", "huawei", "honor"],
  },
  {
    kind: "brand",
    members: ["شاومي", "شياومي", "xiaomi", "redmi", "poco"],
    stems: ["شاومي", "شياومي", "xiaomi", "redmi", "poco"],
  },
  {
    kind: "brand",
    members: ["اوبو", "oppo", "realme"],
    stems: ["اوبو", "oppo", "realme"],
  },
  {
    kind: "category",
    members: [
      "لابتوب",
      "لابتوبات",
      "كمبيوتر",
      "حاسوب",
      "نوتبوك",
      "laptop",
      "laptops",
      "notebook",
      "notebooks",
      "computer",
      "computers",
    ],
    stems: ["لابتوب", "كمبيوتر", "حاسوب", "نوتبوك", "laptop", "notebook", "computer"],
  },
  {
    kind: "category",
    members: ["عطر", "عطور", "برفان", "برفيوم", "perfume", "perfumes", "fragrance", "cologne"],
    stems: ["عطر", "برفان", "برفيوم", "perfume", "fragrance", "cologne"],
  },
  {
    kind: "category",
    members: ["شنتطه", "شنطة", "شنط", "حقيبه", "حقيبة", "bag", "bags", "handbag", "handbags", "tote"],
    stems: ["شنط", "حقيبه", "حقيبة", "bag", "handbag", "tote"],
  },
  {
    kind: "category",
    members: [
      "هدوم",
      "هدم",
      "ملابس",
      "لبس",
      "تيشيرت",
      "تيشرت",
      "قميص",
      "بنطلون",
      "clothes",
      "clothing",
      "apparel",
      "shirt",
      "shirts",
      "pants",
      "tshirt",
      "t-shirt",
    ],
    stems: ["هدوم", "ملابس", "تيشيرت", "تيشرت", "قميص", "بنطلون", "clothes", "clothing", "apparel", "shirt", "pants", "tshirt", "t-shirt"],
  },
  {
    kind: "category",
    // Exact Arabic forms only — stem "ساع" would falsely match ساعد.
    members: ["ساعه", "ساعة", "ساعات", "watch", "watches", "smartwatch", "smartwatches"],
    stems: ["watch", "smartwatch"],
  },
  {
    kind: "category",
    members: [
      "نظاره",
      "نظارة",
      "نظارات",
      "شمسيه",
      "شمسية",
      "glasses",
      "sunglasses",
      "eyewear",
      "spectacles",
    ],
    stems: ["نظار", "شمسي", "glasses", "sunglasses", "eyewear", "spectacle"],
  },
  {
    kind: "domain",
    members: ["سيستم", "نظام", "برنامج", "منصه", "منصة", "software", "system", "platform", "erp", "crm"],
    stems: ["سيستم", "نظام", "برنامج", "منصه", "منصة", "software", "system", "platform"],
  },
  {
    kind: "domain",
    members: ["عياد", "عياده", "عيادة", "عيادات", "clinic", "clinics", "hospital", "hospitals"],
    stems: ["عياد", "clinic", "hospital"],
  },
];

const FOLDED_CLUSTERS: ReadonlyArray<{
  kind: CatalogClusterKind;
  members: readonly string[];
  memberSet: ReadonlySet<string>;
  stems: readonly string[];
}> = CATALOG_SYNONYM_CLUSTERS.map((cluster) => {
  const members = cluster.members.map((token) => foldCatalogToken(token)).filter((token) => token.length >= 2);
  return {
    kind: cluster.kind,
    members,
    memberSet: new Set(members),
    stems: (cluster.stems ?? []).map((token) => foldCatalogToken(token)).filter((token) => token.length >= 2),
  };
});

const CATEGORY_TERM_SET = new Set(
  FOLDED_CLUSTERS.filter((cluster) => cluster.kind === "category").flatMap((cluster) => [...cluster.memberSet]),
);

export function isCatalogBrandTerm(term: string): boolean {
  const folded = foldCatalogToken(term);
  if (folded.length < 2) return false;
  return FOLDED_CLUSTERS.some((cluster) => cluster.kind === "brand" && termMatchesCluster(folded, cluster));
}

/** True when the token belongs to any synonym cluster (category/brand/domain). */
export function isCatalogClusterTerm(term: string): boolean {
  const folded = foldCatalogToken(term);
  if (folded.length < 2) return false;
  return FOLDED_CLUSTERS.some((cluster) => termMatchesCluster(folded, cluster));
}

function catalogClusterKindForTerm(term: string): CatalogClusterKind | null {
  const folded = foldCatalogToken(term);
  if (folded.length < 2) return null;
  const hit = FOLDED_CLUSTERS.find((cluster) => termMatchesCluster(folded, cluster));
  return hit?.kind ?? null;
}

function isCategorySynonymTerm(term: string): boolean {
  return CATEGORY_TERM_SET.has(foldCatalogToken(term));
}

/** True when the token is a retail category synonym (لبس / موبايل / جزمة…). */
export function isCatalogCategoryTerm(term: string): boolean {
  const folded = foldCatalogToken(term);
  if (folded.length < 2) return false;
  if (isCategorySynonymTerm(term)) return true;
  return FOLDED_CLUSTERS.some(
    (cluster) => cluster.kind === "category" && termMatchesCluster(folded, cluster),
  );
}

/**
 * Intent / filler words that must not become catalog search terms.
 * "عايز اشتري جزه" / "ابي جزمة" should search footwear, not dialect want-verbs.
 */
const CATALOG_QUERY_STOPWORDS = new Set(
  [
    ...arabicDialectCatalogStopwords(),
    // English / extra meta
    "buy",
    "purchase",
    "want",
    "need",
    "please",
    "بليز",
    // Greetings / chit-chat (must not become catalog searches)
    "مرحبا",
    "مرحباً",
    "اهلا",
    "أهلا",
    "اهلاً",
    "السلام",
    "عليكم",
    "ازيك",
    "ازيكو",
    "عامل",
    "هاي",
    "hello",
    "hi",
    "hey",
    "thanks",
    "thank",
    "ok",
    "okay",
    "تمام",
    "شكرا",
    "شكراً",
    "انت",
    "أنت",
    "انتي",
    "أنتي",
    "ذكي",
    "ذكية",
    "ذكى",
    "جامد",
    "عظيم",
    "تحفة",
    "برافو",
    "bravo",
    "smart",
    "clever",
    "are",
    "youre",
    // Browse / meta words without a product concept
    "منتجات",
    "منتج",
    "products",
    "product",
    "catalog",
    "كتالوج",
    "سعر",
    "السعر",
    "price",
    "كام",
    "بكام",
    "تكلفة",
    "something",
    "anything",
    "any",
    "some",
    "حاجه",
    "حاجة",
    "حاجات",
    "do",
    "you",
    "have",
    "got",
    "now",
    "the",
    "a",
    "an",
    "i",
    "to",
    "for",
    "me",
    "رجالي",
    "حريمي",
    "نسائي",
    "اطفال",
    "أطفال",
    "كبير",
    "صغير",
    "cheap",
    "expensive",
    "رخيص",
    "غالي",
  ].map((token) => foldCatalogToken(token)),
);

export function isCatalogQueryStopword(term: string): boolean {
  const key = foldCatalogToken(term);
  return key.length > 0 && CATALOG_QUERY_STOPWORDS.has(key);
}

function termMatchesCluster(
  term: string,
  cluster: { memberSet: ReadonlySet<string>; stems: readonly string[] },
): boolean {
  if (cluster.memberSet.has(term)) return true;
  return cluster.stems.some((stem) => term === stem || term.startsWith(stem));
}

/** Synonym group for one customer token (itself + cluster members when known). */
export function catalogSynonymsForTerm(term: string): string[] {
  const folded = foldCatalogToken(term);
  if (folded.length < 2 || CATALOG_QUERY_STOPWORDS.has(folded)) return [];
  const seen = new Set<string>([folded]);
  const out = [folded];
  for (const cluster of FOLDED_CLUSTERS) {
    if (!termMatchesCluster(folded, cluster)) continue;
    for (const member of cluster.members) {
      if (member.length < 2 || seen.has(member) || CATALOG_QUERY_STOPWORDS.has(member)) continue;
      seen.add(member);
      out.push(member);
    }
  }
  return out;
}

/**
 * Expand colloquial product phrases via synonym clusters so Egyptian/MSA/EN
 * nicknames still hit catalog name/description/alias rows (جزه→جزمة/shoes,
 * موبايل→phone, سيستم عيادات→نظام/عياده, …).
 */
export function expandCatalogQueryTerms(terms: readonly string[]): string[] {
  const folded = terms
    .map((term) => foldCatalogToken(term))
    .filter((term) => term.length >= 2 && !CATALOG_QUERY_STOPWORDS.has(term));
  if (folded.length === 0) return [];
  const seen = new Set<string>(folded);
  const out = [...folded];
  const push = (value: string) => {
    const key = foldCatalogToken(value);
    if (key.length < 2 || seen.has(key) || CATALOG_QUERY_STOPWORDS.has(key)) return;
    seen.add(key);
    out.push(key);
  };

  // Expand each base token's own cluster first so brand terms (ايفون→iphone)
  // are not starved by large category clusters (موبايل→phone…).
  for (const term of folded) {
    for (const synonym of catalogSynonymsForTerm(term)) push(synonym);
  }

  const matchedClusters = FOLDED_CLUSTERS.filter((cluster) =>
    folded.some((term) => termMatchesCluster(term, cluster)),
  );

  // Clinic + software together: keep the legacy cross-expansion so
  // "سيستم عيادات" still ranks "نظام إدارة العيادات".
  const hasSoftware = matchedClusters.some(
    (cluster) => cluster.memberSet.has(foldCatalogToken("software")) || cluster.memberSet.has(foldCatalogToken("سيستم")),
  );
  const hasClinic = matchedClusters.some(
    (cluster) => cluster.memberSet.has(foldCatalogToken("clinic")) || cluster.memberSet.has(foldCatalogToken("عياده")),
  );
  if (hasSoftware && hasClinic) {
    for (const token of ["سيستم", "نظام", "برنامج", "عياده", "عيادات", "clinic"]) push(token);
  }

  return out;
}

export function catalogTypoProbes(term: string): string[] {
  const base = foldCatalogToken(term);
  if (base.length < 5 || base.length > 14) return [];
  const probes = new Set<string>();
  const mid = Math.floor(base.length / 2);
  for (const index of [mid - 1, mid, 1, base.length - 2]) {
    if (index < 0 || index + 1 >= base.length) continue;
    const chars = [...base];
    const swap = chars[index]!;
    chars[index] = chars[index + 1]!;
    chars[index + 1] = swap;
    const next = chars.join("");
    if (next !== base) probes.add(next);
  }
  const vowels = ARABIC_LETTER.test(base) ? ["ا"] : ["a", "e"];
  for (let index = 1; index < base.length && probes.size < 10; index += 1) {
    for (const vowel of vowels) {
      if (probes.size >= 10) break;
      probes.add(`${base.slice(0, index)}${vowel}${base.slice(index)}`);
    }
  }
  probes.delete(base);
  return [...probes].slice(0, 10);
}

function levenshtein(left: string, right: string): number {
  if (left === right) return 0;
  if (left.length > 40 || right.length > 40) return Math.max(left.length, right.length);
  const rows = Array.from({ length: left.length + 1 }, (_, index) => index);
  for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
    let previous = rows[0]!;
    rows[0] = rightIndex;
    for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
      const current = rows[leftIndex]!;
      const cost = left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1;
      rows[leftIndex] = Math.min(current + 1, rows[leftIndex - 1]! + 1, previous + cost);
      previous = current;
    }
  }
  return rows[left.length]!;
}

export function catalogTokenSimilarity(left: string, right: string): number {
  const a = foldCatalogToken(left);
  const b = foldCatalogToken(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const distance = levenshtein(a, b);
  return 1 - distance / Math.max(a.length, b.length);
}

export type CatalogRankRecord = {
  name: string;
  sku: string;
  brand: string;
  description: string;
  categoryName: string | null;
  tags: string[];
  /** Optional synonyms used when alias search is enabled. */
  aliases?: string[];
};

const FUZZY_MIN = 0.84;

function fieldTokens(value: string): string[] {
  return foldCatalogText(value)
    .split(/[^\p{L}\p{N}-]+/u)
    .map((token) => token.trim())
    .filter((token) => token.length >= 2);
}

function catalogRecordHaystack(record: CatalogRankRecord): {
  name: string;
  sku: string;
  brand: string;
  category: string;
  description: string;
  tags: string[];
  aliases: string[];
  aliasTokens: string[];
  nameTokens: string[];
} {
  return {
    name: foldCatalogText(record.name),
    sku: foldCatalogToken(record.sku),
    brand: foldCatalogText(record.brand),
    category: foldCatalogText(record.categoryName ?? ""),
    description: foldCatalogText(record.description),
    tags: record.tags.map((tag) => foldCatalogToken(tag)),
    aliases: (record.aliases ?? []).map((alias) => foldCatalogText(alias)),
    aliasTokens: (record.aliases ?? []).flatMap((alias) => fieldTokens(alias)),
    nameTokens: fieldTokens(record.name),
  };
}

/** Whole-token / field match — avoids "phone" hitting inside "iphone". */
function fieldContainsTerm(field: string, term: string): boolean {
  if (!field || !term) return false;
  if (field === term) return true;
  if (field.includes(term)) {
    // Require term boundaries so short stems do not match inside longer tokens.
    const pattern = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegex(term)}(?:$|[^\\p{L}\\p{N}])`, "u");
    if (pattern.test(field)) return true;
    // Multi-word fields still allow spaced phrase membership.
    if (field.split(/[^\p{L}\p{N}-]+/u).includes(term)) return true;
  }
  return false;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function skuMatchesTerm(sku: string, term: string): boolean {
  if (!sku || !term) return false;
  if (sku === term || sku.startsWith(term)) return true;
  return fieldContainsTerm(sku, term);
}

function recordMatchesSynonym(haystack: ReturnType<typeof catalogRecordHaystack>, term: string): boolean {
  if (fieldContainsTerm(haystack.name, term) || haystack.nameTokens.includes(term)) return true;
  if (skuMatchesTerm(haystack.sku, term)) return true;
  if (fieldContainsTerm(haystack.brand, term)) return true;
  if (fieldContainsTerm(haystack.category, term)) return true;
  if (haystack.tags.some((tag) => tag === term || fieldContainsTerm(tag, term))) return true;
  if (haystack.aliases.some((alias) => alias === term || fieldContainsTerm(alias, term))) return true;
  if (haystack.aliasTokens.includes(term)) return true;
  // Category generics (موبايل/phone/shoes) must not match noise inside product descriptions
  // ("mobile notifications" on a clinic system). Brand/domain terms may use description.
  if (!isCategorySynonymTerm(term) && fieldContainsTerm(haystack.description, term)) return true;
  const fuzzy = Math.max(
    0,
    ...haystack.nameTokens.map((token) => catalogTokenSimilarity(token, term)),
    ...haystack.aliasTokens.map((token) => catalogTokenSimilarity(token, term)),
    catalogTokenSimilarity(haystack.sku, term),
    catalogTokenSimilarity(haystack.brand, term),
  );
  return fuzzy >= FUZZY_MIN;
}

function recordMatchesRequiredGroup(
  haystack: ReturnType<typeof catalogRecordHaystack>,
  group: readonly string[],
): boolean {
  return group.some((term) => recordMatchesSynonym(haystack, term));
}

function isArabicToken(term: string): boolean {
  return ARABIC_LETTER.test(term);
}

function recordMatchesBaseTerm(
  haystack: ReturnType<typeof catalogRecordHaystack>,
  base: string,
): boolean {
  if (isCatalogBrandTerm(base)) {
    return recordMatchesRequiredGroup(haystack, catalogSynonymsForTerm(base));
  }
  if (isCatalogClusterTerm(base)) {
    const kind = catalogClusterKindForTerm(base);
    // Category/domain: cross-script synonyms may hit category/tags/aliases, but name hits
    // must stay same-script so سماعات does not rank English "Headphones" above Arabic rows.
    // Domain (software/clinic) may also match description — that is where product copy lives.
    return catalogSynonymsForTerm(base).some((term) => {
      if (
        haystack.category === term ||
        haystack.category.startsWith(term) ||
        fieldContainsTerm(haystack.category, term)
      ) {
        return true;
      }
      if (haystack.tags.some((tag) => tag === term || tag.startsWith(term) || fieldContainsTerm(tag, term))) {
        return true;
      }
      if (haystack.aliases.some((alias) => alias === term || fieldContainsTerm(alias, term))) return true;
      if (haystack.aliasTokens.includes(term)) return true;
      if (skuMatchesTerm(haystack.sku, term)) return true;
      if (kind === "domain" && fieldContainsTerm(haystack.description, term)) return true;
      if (isArabicToken(base) !== isArabicToken(term)) return false;
      return fieldContainsTerm(haystack.name, term) || haystack.nameTokens.includes(term);
    });
  }
  return recordMatchesRequiredGroup(haystack, catalogSearchVariants(base));
}

function scoreCatalogRecord(
  record: CatalogRankRecord,
  terms: string[],
  baseTerms: readonly string[],
): number {
  const haystack = catalogRecordHaystack(record);
  const baseSet = new Set(baseTerms.map((term) => foldCatalogToken(term)).filter((term) => term.length >= 2));
  const basePhrase = [...baseSet].join(" ");
  let score = 0;
  // Prefer the customer's original words over synonym expansion.
  if (basePhrase && haystack.name === basePhrase) score += 40;
  if (basePhrase && haystack.sku === foldCatalogToken(basePhrase)) score += 50;
  if (basePhrase && haystack.aliases.some((alias) => alias === basePhrase)) score += 36;
  const phrase = terms.join(" ");
  if (phrase && haystack.name === phrase) score += 20;
  if (phrase && haystack.sku === foldCatalogToken(phrase)) score += 30;
  if (phrase && haystack.aliases.some((alias) => alias === phrase)) score += 18;
  for (const term of terms) {
    const baseBoost = baseSet.has(term) ? 2 : 1;
    if (fieldContainsTerm(haystack.name, term) || haystack.nameTokens.includes(term)) score += 6 * baseBoost;
    if (haystack.sku === term) score += 12 * baseBoost;
    else if (skuMatchesTerm(haystack.sku, term)) score += 5 * baseBoost;
    if (fieldContainsTerm(haystack.brand, term)) score += 3 * baseBoost;
    if (
      haystack.category === term ||
      haystack.category.startsWith(term) ||
      fieldContainsTerm(haystack.category, term)
    ) {
      score += 6 * Math.max(1, baseBoost);
    }
    if (haystack.tags.some((tag) => tag === term || fieldContainsTerm(tag, term))) score += 2 * baseBoost;
    if (haystack.aliases.some((alias) => alias === term || fieldContainsTerm(alias, term))) score += 5 * baseBoost;
    if (!isCategorySynonymTerm(term) && fieldContainsTerm(haystack.description, term)) score += 1;
    const fuzzy = Math.max(
      0,
      ...haystack.nameTokens.map((token) => catalogTokenSimilarity(token, term)),
      ...haystack.aliasTokens.map((token) => catalogTokenSimilarity(token, term)),
      catalogTokenSimilarity(haystack.sku, term),
    );
    if (fuzzy >= FUZZY_MIN && fuzzy < 1) score += 4 * baseBoost;
  }
  return score;
}

export type RankCatalogOptions = {
  /**
   * AND groups for discriminative brand tokens and multi-concept queries.
   */
  requiredGroups?: readonly (readonly string[])[];
  /** Customer tokens before synonym expansion — ranked much higher than expansions. */
  baseTerms?: readonly string[];
};

/** Exact SKU wins. Close scores stay together so the caller can ask instead of guessing. */
export function rankCatalogProducts<T extends CatalogRankRecord>(
  records: T[],
  terms: string[],
  options?: RankCatalogOptions,
): T[] {
  const foldedTerms = terms.map((term) => foldCatalogToken(term)).filter((term) => term.length >= 2);
  if (foldedTerms.length === 0) return records;
  const requiredGroups = (options?.requiredGroups ?? [])
    .map((group) => group.map((term) => foldCatalogToken(term)).filter((term) => term.length >= 2))
    .filter((group) => group.length > 0);
  const baseTerms = (options?.baseTerms ?? [])
    .map((term) => foldCatalogToken(term))
    .filter((term) => term.length >= 2);

  const exactSku = records.filter((record) =>
    foldedTerms.some((term) => foldCatalogToken(record.sku) === term),
  );
  if (exactSku.length > 0) {
    if (requiredGroups.length === 0) return exactSku;
    return exactSku.filter((record) => {
      const haystack = catalogRecordHaystack(record);
      return requiredGroups.every((group) => recordMatchesRequiredGroup(haystack, group));
    });
  }

  const scored = records
    .map((record) => {
      const haystack = catalogRecordHaystack(record);
      if (requiredGroups.length > 0 && !requiredGroups.every((group) => recordMatchesRequiredGroup(haystack, group))) {
        return { record, score: 0 };
      }
      // Base tokens must hit the row via same-script synonyms / spelling variants.
      // Cross-script expansion (سماعات→headphones) stays for retrieval/scoring only, so an
      // Arabic query does not get buried under English catalog rows (and vice versa).
      // Brand tokens keep full cross-script synonyms (ايفون↔iphone).
      if (baseTerms.length > 0) {
        const matchesBase = baseTerms.every((base) => recordMatchesBaseTerm(haystack, base));
        if (!matchesBase) return { record, score: 0 };
      }
      return { record, score: scoreCatalogRecord(record, foldedTerms, baseTerms) };
    })
    .filter((entry) => entry.score >= 1)
    .sort((a, b) => b.score - a.score || a.record.name.localeCompare(b.record.name, "ar"));
  if (scored.length === 0) return [];
  const best = scored[0]!.score;
  // A full-name hit stays first, and other name matches stay visible. Weak field hits do not.
  if (best >= 20) return scored.filter((entry) => entry.score >= 6).map((entry) => entry.record);
  return scored.filter((entry) => entry.score >= Math.max(1, best - 2)).map((entry) => entry.record);
}
