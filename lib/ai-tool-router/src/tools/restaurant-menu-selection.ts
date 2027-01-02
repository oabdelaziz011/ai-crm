/**
 * Resolves spoken restaurant orders onto published menu ids.
 * Customers may name a dish, size, or add-on in Arabic or English.
 * Prices and availability still come only from the published menu.
 */

import type { RestaurantMenu, RestaurantMenuItem } from "./restaurant-order-ports.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const SIZE_ALIASES: Record<string, readonly string[]> = {
  regular: ["regular", "reg", "عادي", "عادى", "ريجولار", "رجيولار", "اساسي", "أساسي", "basic"],
  large: ["large", "لارج", "كبير"],
  double: ["double", "دبل", "دابل", "دوبل"],
  triple: ["triple", "تربل", "تريبل", "ترببل"],
};

const ADDON_ALIASES: Record<string, readonly string[]> = {
  cheese: ["cheese", "جبنه", "جبنة", "جبن", "تشيز", "käse", "kase"],
  sauce: ["sauce", "صوص", "صلصه", "صلصة", "soße", "sosse"],
};

const QUANTITY_WORDS: Record<string, number> = {
  واحد: 1,
  واحدة: 1,
  واحده: 1,
  واخد: 1,
  واخده: 1,
  اتنين: 2,
  اثنين: 2,
  اتنينـ: 2,
  one: 1,
  two: 2,
  a: 1,
  an: 1,
  eins: 1,
  eine: 1,
  einen: 1,
  zwei: 2,
  ثلاثه: 3,
  ثلاثة: 3,
  تلاته: 3,
  تلاتة: 3,
  three: 3,
  drei: 3,
  اربعه: 4,
  أربعة: 4,
  اربعة: 4,
  four: 4,
  vier: 4,
  خمسه: 5,
  خمسة: 5,
  five: 5,
  fünf: 5,
  funf: 5,
  سته: 6,
  ستة: 6,
  six: 6,
  sechs: 6,
  سبعه: 7,
  سبعة: 7,
  seven: 7,
  sieben: 7,
  تمانيه: 8,
  تمانية: 8,
  ثمانية: 8,
  eight: 8,
  acht: 8,
  تسعه: 9,
  تسعة: 9,
  nine: 9,
  neun: 9,
  عشره: 10,
  عشرة: 10,
  ten: 10,
  zehn: 10,
};

function spokenQuantity(token: string): number | null {
  const exact = QUANTITY_WORDS[token] ?? (/^\d+$/.test(token) ? Number(token) : null);
  if (exact && exact >= 1 && exact <= 99) return exact;
  if (token.length < 3) return null;
  const close = Object.entries(QUANTITY_WORDS).filter(([word]) => word.length >= 3 && editDistance(token, word) <= 1);
  return close.length === 1 ? close[0]![1] : null;
}

const lastItemByConversation = new Map<string, string>();

export function rememberRestaurantMenuItem(conversationId: string, productId: string): void {
  const conversation = conversationId.trim();
  const product = productId.trim();
  if (!conversation || !product) return;
  lastItemByConversation.set(conversation, product);
}

export function readRestaurantMenuItem(conversationId: string): string | null {
  return lastItemByConversation.get(conversationId.trim()) ?? null;
}

export function foldRestaurantSpeech(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f\u064b-\u065f\u0670\u0640]/g, "")
    .replace(/\u0649/g, "\u064a")
    .replace(/\u0629/g, "\u0647")
    .replace(/[أإآ]/g, "ا")
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 1632))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 1776))
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function aliasGroup(name: string, aliases: Record<string, readonly string[]>): string | null {
  const folded = foldRestaurantSpeech(name);
  for (const [key, values] of Object.entries(aliases)) {
    if (values.some((alias) => foldRestaurantSpeech(alias) === folded)) return key;
  }
  return null;
}

function namesMatch(left: string, right: string, aliases: Record<string, readonly string[]>): boolean {
  const a = foldRestaurantSpeech(left);
  const b = foldRestaurantSpeech(right);
  if (!a || !b) return false;
  if (a === b || a.includes(b) || b.includes(a)) return true;
  const leftGroup = aliasGroup(left, aliases);
  const rightGroup = aliasGroup(right, aliases);
  return Boolean(leftGroup && rightGroup && leftGroup === rightGroup);
}

function latinSkeleton(value: string): string {
  const map: Record<string, string> = {
    ا: "a", أ: "a", إ: "a", آ: "a", ب: "b", ت: "t", ث: "th", ج: "g", ح: "h", خ: "kh",
    د: "d", ذ: "z", ر: "r", ز: "z", س: "s", ش: "s", ص: "s", ض: "d", ط: "t", ظ: "z",
    ع: "a", غ: "gh", ف: "f", ق: "k", ك: "k", ل: "l", م: "m", ن: "n", ه: "h", ة: "h",
    و: "w", ي: "y", ى: "y", ء: "", ئ: "y", ؤ: "w",
  };
  const folded = foldRestaurantSpeech(value);
  let latin = "";
  for (const char of folded) {
    if (map[char]) latin += map[char];
    else if (/[a-z0-9]/.test(char)) latin += char;
  }
  return latin.replace(/[aeiouwy]/g, "").replace(/f/g, "v");
}

const DISH_WORD_ALIASES: Record<string, readonly string[]> = {
  burger: ["burger", "برجر", "برغر"],
};

function aliasDishText(value: string): string {
  let folded = foldRestaurantSpeech(value);
  for (const [canonical, aliases] of Object.entries(DISH_WORD_ALIASES)) {
    for (const alias of aliases) {
      const word = foldRestaurantSpeech(alias);
      if (!word) continue;
      folded = folded.replace(new RegExp(`(?:^|\\s)${word}(?:\\s|$)`, "g"), ` ${canonical} `);
    }
  }
  return folded.replace(/\s+/g, " ").trim();
}

function dishNameMatches(customerText: string, itemName: string, allowTransliteration = true): boolean {
  const haystack = aliasDishText(customerText);
  const name = aliasDishText(itemName);
  if (!haystack || !name) return false;
  if (haystack.includes(name)) return true;
  const nameTokens = name.split(" ").filter((token) => token.length >= 3);
  const haystackTokens = haystack.split(" ");
  if (nameTokens.length > 1 && nameTokens.every((token) => spokenDishToken(haystackTokens, token))) return true;
  for (let length = nameTokens.length - 1; length >= 2; length -= 1) {
    const prefix = nameTokens.slice(0, length).join(" ");
    if (prefix && haystack.includes(prefix)) return true;
  }
  if (nameTokens.length >= 2 && nameTokens.slice(0, 2).every((token) => spokenDishToken(haystackTokens, token))) return true;
  if (
    nameTokens.length > 0 &&
    nameTokens.every((token) =>
      spokenDishToken(haystackTokens, token) ||
      (token.length >= 5 && haystackTokens.some((spoken) => spoken.length >= 5 && editDistance(spoken, token) <= 1)),
    )
  ) {
    return true;
  }
  if (!allowTransliteration) return false;
  const nameTokenSkeletons = nameTokens.map((token) => latinSkeleton(token)).filter((token) => token.length >= 5);
  const spokenTokens = haystack.split(" ").map((token) => latinSkeleton(token)).filter((token) => token.length >= 5);
  if (nameTokenSkeletons.some((nameToken) => spokenTokens.some((spoken) => spoken === nameToken || editDistance(spoken, nameToken) <= 1))) {
    return true;
  }
  const itemSkeleton = latinSkeleton(itemName);
  if (itemSkeleton.length < 4) return false;
  const words = haystack.split(" ");
  for (let size = 1; size <= Math.min(4, words.length); size += 1) {
    for (let index = 0; index + size <= words.length; index += 1) {
      const phrase = words.slice(index, index + size).join(" ");
      const spoken = latinSkeleton(phrase);
      if (
        spoken.length >= 6 &&
        itemSkeleton.length >= 6 &&
        (spoken === itemSkeleton ||
          spoken.includes(itemSkeleton) ||
          itemSkeleton.includes(spoken) ||
          editDistance(spoken, itemSkeleton) <= 1)
      ) {
        return true;
      }
    }
  }
  return false;
}

export function resolveRestaurantMenuItem(
  menu: RestaurantMenu,
  productIdOrName: string,
  conversationId?: string,
): RestaurantMenuItem | null {
  const needle = productIdOrName.trim();
  if (!needle) return null;
  const byId = menu.items.find((item) => item.id === needle);
  if (byId) return byId;
  const folded = foldRestaurantSpeech(needle);
  const exact = menu.items.filter((item) => foldRestaurantSpeech(item.name) === folded);
  if (exact.length === 1) return exact[0]!;
  const partial = menu.items.filter((item) => dishNameMatches(needle, item.name));
  if (partial.length === 1) return partial[0]!;
  if (conversationId && isSpokenOptionWord(needle)) {
    const remembered = readRestaurantMenuItem(conversationId);
    return remembered ? menu.items.find((row) => row.id === remembered) ?? null : null;
  }
  return null;
}

function isSpokenOptionWord(value: string): boolean {
  const folded = foldRestaurantSpeech(value);
  const words = [...Object.values(SIZE_ALIASES).flat(), ...Object.values(ADDON_ALIASES).flat()].map((word) =>
    foldRestaurantSpeech(word),
  );
  return words.includes(folded);
}

function editDistance(left: string, right: string): number {
  const rows = Array.from({ length: left.length + 1 }, (_, index) => index);
  for (let i = 1; i <= right.length; i += 1) {
    let previous = rows[0]!;
    rows[0] = i;
    for (let j = 1; j <= left.length; j += 1) {
      const current = rows[j]!;
      const cost = left[j - 1] === right[i - 1] ? 0 : 1;
      rows[j] = Math.min(rows[j]! + 1, rows[j - 1]! + 1, previous + cost);
      previous = current;
    }
  }
  return rows[left.length]!;
}

export function resolveRestaurantOptionId(
  options: ReadonlyArray<{ id: string; name: string }>,
  value: string | null | undefined,
  kind: "size" | "addon",
): string | null {
  const needle = value?.trim() ?? "";
  if (!needle) return null;
  const byId = options.find((option) => option.id === needle);
  if (byId) return byId.id;
  const aliases = kind === "size" ? SIZE_ALIASES : ADDON_ALIASES;
  const matches = options.filter((option) => namesMatch(option.name, needle, aliases));
  if (matches.length === 1) return matches[0]!.id;
  if (matches.length > 1) {
    const needleArabic = /[\u0600-\u06FF]/.test(needle);
    const sameScript = matches.filter((option) => /[\u0600-\u06FF]/.test(option.name) === needleArabic);
    if (sameScript.length === 1) return sameScript[0]!.id;
  }
  return null;
}

export function resolveRestaurantModifierIds(
  item: RestaurantMenuItem,
  values: readonly string[],
): string[] | null {
  const options = item.modifiers.flatMap((group) => group.options);
  const resolved: string[] = [];
  for (const value of values) {
    const id = resolveRestaurantOptionId(options, value, "addon");
    if (!id) return null;
    resolved.push(id);
  }
  return resolved;
}

export function matchPublishedMenuItemsFromSpeech(
  text: string,
  items: Array<{ productId?: string; name?: string }>,
): Array<{ productId: string; name: string }> {
  const catalog = items
    .map((item) => ({
      productId: String(item.productId ?? "").trim(),
      name: String(item.name ?? "").trim(),
    }))
    .filter((item) => item.productId && item.name);
  const strict = catalog.filter((item) => dishNameMatches(text, item.name, false));
  const transliterated = catalog.filter((item) => !strict.some((row) => row.productId === item.productId) && dishNameMatches(text, item.name, true));
  const matches = [...strict, ...transliterated].sort((left, right) => right.name.length - left.name.length);
  const kept: Array<{ productId: string; name: string }> = [];
  for (const match of matches) {
    const folded = aliasDishText(match.name);
    const covered = kept.some((item) => {
      const keptName = aliasDishText(item.name);
      return keptName !== folded && keptName.includes(folded);
    });
    if (!covered) kept.push(match);
  }
  const specific = kept.filter((item) => !kept.some((other) => other.productId !== item.productId && longerDishCovers(text, other.name, item.name)));
  if (!asksForDishOnly(text)) return specific;
  return specific.filter((item) => !dishHasUnspokenNameTokens(text, item.name));
}

function spokenDishToken(haystackTokens: string[], token: string): boolean {
  const bare = token.startsWith("بال") ? token.slice(2) : token.startsWith("ال") ? token.slice(2) : token;
  return haystackTokens.some((word) =>
    word === token ||
    word === bare ||
    word === `ال${bare}` ||
    word === `بال${bare}` ||
    (Math.max(word.length, bare.length) >= 5 && Math.min(word.length, bare.length) >= 4 && editDistance(word, bare) <= 1),
  );
}

function longerDishCovers(text: string, longerName: string, shorterName: string): boolean {
  if (longerName.length <= shorterName.length) return false;
  const haystackTokens = aliasDishText(text).split(" ");
  const longerTokens = aliasDishText(longerName).split(" ").filter((token) => token.length >= 3);
  const shorterTokens = aliasDishText(shorterName).split(" ").filter((token) => token.length >= 3);
  if (!longerTokens.every((token) => spokenDishToken(haystackTokens, token))) return false;
  return shorterTokens.every((token) => longerTokens.some((longer) => spokenDishToken([longer], token) || spokenDishToken([token], longer)));
}

function asksForDishOnly(text: string): boolean {
  const folded = foldRestaurantSpeech(text);
  return /(?:^|\s)(?:فقط|only)(?:\s|$)/u.test(folded) || /(?:^|\s)بس$/u.test(folded);
}

function dishHasUnspokenNameTokens(text: string, itemName: string): boolean {
  const spoken = aliasDishText(text).split(" ").filter(Boolean);
  return aliasDishText(itemName)
    .split(" ")
    .filter((token) => token.length >= 3)
    .some((token) => !spoken.some((word) => spokenCoversDishToken(word, token)));
}

function spokenCoversDishToken(spoken: string, token: string): boolean {
  if (spoken === token || spoken === `ال${token}` || spoken.endsWith(token)) return true;
  return token.length >= 5 && spoken.length >= 5 && editDistance(spoken, token) <= 1;
}

export function matchPublishedMenuItemFromSpeech(
  text: string,
  items: Array<{ productId?: string; name?: string }>,
): { productId: string; name: string } | null {
  const matches = matchPublishedMenuItemsFromSpeech(text, items);
  if (matches.length === 0) return null;
  const best = matches[0]!;
  const tied = matches.filter((item) => item.name.length === best.name.length && item.productId !== best.productId);
  return tied.length === 0 ? best : null;
}

export type RestaurantSpokenOrderLine = {
  quantity: number;
  variantName: string;
  modifierNames: string[];
};

export function looksLikeRestaurantSpokenOrder(text: string): boolean {
  const folded = foldRestaurantSpeech(text);
  if (!folded) return false;
  const tokens = folded.split(" ");
  const sizeWords = Object.values(SIZE_ALIASES).flat().map((word) => foldRestaurantSpeech(word));
  if (sizeWords.some((word) => tokens.includes(word))) return true;
  const quantity = tokens.some((token) => spokenQuantity(token) != null);
  const addonWords = Object.values(ADDON_ALIASES).flat().map((word) => foldRestaurantSpeech(word));
  const addon = addonWords.some((word) => tokens.includes(word));
  const dishWord = tokens.some((token) => token.length >= 4 && QUANTITY_WORDS[token] == null && !/^\d+$/.test(token));
  return addon || (quantity && dishWord);
}

export function parseRestaurantSpokenOrder(text: string): RestaurantSpokenOrderLine[] {
  const folded = foldRestaurantSpeech(text);
  if (!folded) return [];
  const tokens = folded.split(" ");
  const sizeWords = new Set(Object.values(SIZE_ALIASES).flat().map((word) => foldRestaurantSpeech(word)));
  const addonWords = new Set(Object.values(ADDON_ALIASES).flat().map((word) => foldRestaurantSpeech(word)));
  const lines: RestaurantSpokenOrderLine[] = [];
  let pendingQuantity = 1;
  let pendingAddonQuantity: number | null = null;
  let sawQuantity = false;
  const sharedModifiers: Array<{ name: string; quantity: number | null }> = [];

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!;
    const quantity = spokenQuantity(token);
    if (quantity && quantity >= 1 && quantity <= 99) {
      pendingQuantity = quantity;
      pendingAddonQuantity = quantity;
      sawQuantity = true;
      continue;
    }
    if (sizeWords.has(token)) {
      lines.push({ quantity: pendingQuantity, variantName: token, modifierNames: [] });
      pendingQuantity = 1;
      pendingAddonQuantity = null;
      continue;
    }
    if (addonWords.has(token)) {
      sharedModifiers.push({ name: token, quantity: pendingAddonQuantity });
      pendingAddonQuantity = null;
    }
  }

  const modifierNames = sharedModifiers.map((modifier) => modifier.name);
  if (lines.length === 0 && (sawQuantity || sharedModifiers.length > 0)) {
    return [{ quantity: pendingQuantity, variantName: "", modifierNames }];
  }
  if (lines.length === 0) return [];
  return lines.map((line, lineIndex) => ({
    ...line,
    modifierNames: sharedModifiers
      .filter((modifier) => modifier.quantity == null || lineIndex < modifier.quantity)
      .map((modifier) => modifier.name),
  }));
}

export type RestaurantSpokenAddon = {
  name: string;
  quantity: number | null;
};

export function parseRestaurantSpokenAddons(text: string): RestaurantSpokenAddon[] {
  const folded = foldRestaurantSpeech(text);
  if (!folded) return [];
  const tokens = folded.split(" ");
  const addonWords = new Set(Object.values(ADDON_ALIASES).flat().map((word) => foldRestaurantSpeech(word)));
  const addons: RestaurantSpokenAddon[] = [];
  let pendingQuantity: number | null = null;
  for (const token of tokens) {
    const quantity = spokenQuantity(token);
    if (quantity && quantity >= 1 && quantity <= 99) {
      pendingQuantity = quantity;
      continue;
    }
    if (addonWords.has(token)) {
      addons.push({ name: token, quantity: pendingQuantity });
      pendingQuantity = null;
    }
  }
  return addons;
}

export function formatRestaurantCartSummaryReply(input: {
  language: "ar" | "en" | "de";
  cartEmpty?: boolean;
  cart?: {
    currency?: string;
    total?: number;
    subtotal?: number;
    deliveryFee?: number | null;
    taxAmount?: number;
    lines?: Array<{
      quantity?: number;
      name?: string;
      variant?: string | null;
      addOns?: string[];
      addOnDetails?: Array<{ name?: string; price?: number }>;
      lineTotal?: number;
    }>;
  } | null;
}): string {
  const language = input.language;
  const lines = Array.isArray(input.cart?.lines) ? input.cart.lines : [];
  if (input.cartEmpty || lines.length === 0) {
    if (language === "en") return "The cart is empty.";
    if (language === "de") return "Der Warenkorb ist leer.";
    return "السلة فاضية.";
  }
  const currency = String(input.cart?.currency ?? "").trim();
  const rows = lines.flatMap((line) => {
    const name = String(line.name ?? "").trim();
    if (!name) return [];
    const quantity = typeof line.quantity === "number" && line.quantity > 0 ? line.quantity : 1;
    const size = String(line.variant ?? "").trim() ? ` (${String(line.variant).trim()})` : "";
    const extras = formatCartAddOns(line, currency);
    const total = typeof line.lineTotal === "number" ? ` — ${line.lineTotal.toFixed(2)} ${currency}` : "";
    return [`- ${quantity} × ${name}${size}${extras}${total}`];
  });
  const total = typeof input.cart?.total === "number" ? `${input.cart.total.toFixed(2)} ${currency}`.trim() : "";
  const breakdown = cartBreakdownLines(input.cart, currency, language);
  if (language === "en") {
    return ["The cart now has:", ...rows, ...breakdown, ...(total ? ["", `Total: ${total}`] : [])].join("\n");
  }
  if (language === "de") {
    return ["Im Warenkorb ist jetzt:", ...rows, ...breakdown, ...(total ? ["", `Summe: ${total}`] : [])].join("\n");
  }
  return ["السلة دلوقتي فيها:", ...rows, ...breakdown, ...(total ? ["", `الإجمالي: ${total}`] : [])].join("\n");
}

function formatCartAddOns(
  line: { addOns?: string[]; addOnDetails?: Array<{ name?: string; price?: number }> },
  currency: string,
): string {
  const details = Array.isArray(line.addOnDetails) ? line.addOnDetails.filter((addon) => String(addon.name ?? "").trim()) : [];
  if (details.length > 0) {
    return ` + ${details.map((addon) => {
      const name = String(addon.name ?? "").trim();
      return typeof addon.price === "number" ? `${name} (+${addon.price.toFixed(2)} ${currency})` : name;
    }).join(" + ")}`;
  }
  return Array.isArray(line.addOns) && line.addOns.length > 0 ? ` + ${line.addOns.join(" + ")}` : "";
}

function cartBreakdownLines(
  cart: { subtotal?: number; deliveryFee?: number | null; taxAmount?: number } | null | undefined,
  currency: string,
  language: "ar" | "en" | "de",
): string[] {
  const rows: string[] = [];
  if (typeof cart?.subtotal === "number") {
    rows.push(language === "en" ? `Subtotal: ${cart.subtotal.toFixed(2)} ${currency}` : language === "de" ? `Zwischensumme: ${cart.subtotal.toFixed(2)} ${currency}` : `المجموع: ${cart.subtotal.toFixed(2)} ${currency}`);
  }
  if (typeof cart?.deliveryFee === "number") {
    rows.push(language === "en" ? `Delivery: ${cart.deliveryFee.toFixed(2)} ${currency}` : language === "de" ? `Lieferung: ${cart.deliveryFee.toFixed(2)} ${currency}` : `التوصيل: ${cart.deliveryFee.toFixed(2)} ${currency}`);
  }
  if (typeof cart?.taxAmount === "number" && cart.taxAmount > 0) {
    rows.push(language === "en" ? `Tax: ${cart.taxAmount.toFixed(2)} ${currency}` : language === "de" ? `Steuer: ${cart.taxAmount.toFixed(2)} ${currency}` : `الضريبة: ${cart.taxAmount.toFixed(2)} ${currency}`);
  }
  return rows.length > 0 ? ["", ...rows] : [];
}

export function formatRestaurantCartAddedReply(input: {
  language: "ar" | "en" | "de";
  lines: Array<{ quantity: number; name: string; variantName: string; modifierNames: string[]; addOnDetails?: Array<{ name?: string; price?: number }>; currency: string; lineTotal?: number }>;
  nextAsk?: string | null;
  cartLines?: Array<{ quantity: number; name: string; variantName: string; modifierNames: string[]; addOnDetails?: Array<{ name?: string; price?: number }>; currency: string; lineTotal?: number }>;
}): string {
  const language = input.language;
  const formatLine = (line: { quantity: number; name: string; variantName: string; modifierNames: string[]; addOnDetails?: Array<{ name?: string; price?: number }>; currency: string; lineTotal?: number }) => {
    const extras = formatCartAddOns({ addOns: line.modifierNames, addOnDetails: line.addOnDetails }, line.currency);
    const total = typeof line.lineTotal === "number" ? ` — ${line.lineTotal.toFixed(2)} ${line.currency}` : "";
    const size = line.variantName.trim() ? ` (${line.variantName})` : "";
    return `- ${line.quantity} × ${line.name}${size}${extras}${total}`;
  };
  const rows = input.lines.map(formatLine);
  const cartRows = (input.cartLines ?? []).map(formatLine);
  const lineKey = (line: { name: string; variantName: string }) => `${line.name}\0${line.variantName}`;
  const addedByKey = new Map(input.lines.map((line) => [lineKey(line), line.quantity]));
  const showCart = cartRows.length > input.lines.length
    || (input.cartLines ?? []).some((line) => (addedByKey.get(lineKey(line)) ?? line.quantity) !== line.quantity);
  const nextAsk = input.nextAsk?.trim();
  if (language === "de") {
    return [
      "Zum Warenkorb hinzugefügt:",
      ...rows,
      ...(showCart ? ["", "Im Warenkorb ist jetzt:", ...cartRows] : []),
      nextAsk || "Möchten Sie noch etwas hinzufügen, oder Abholung bzw. Lieferung?",
    ].join("\n");
  }
  if (language === "en") {
    return [
      "Added to the cart:",
      ...rows,
      ...(showCart ? ["", "The cart now has:", ...cartRows] : []),
      nextAsk || "Do you want to add anything else, or choose pickup or delivery?",
    ].join("\n");
  }
  return [
    "اتضاف للسلة:",
    ...rows,
    ...(showCart ? ["", "السلة دلوقتي فيها:", ...cartRows] : []),
    nextAsk || "تحب تضيف حاجة تانية، ولا الاستلام من الفرع ولا التوصيل؟",
  ].join("\n");
}
