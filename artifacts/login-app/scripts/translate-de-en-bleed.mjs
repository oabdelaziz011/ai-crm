/**
 * Translate only DE strings that still equal EN (EN-bleed), preserving existing DE.
 * Usage: node scripts/translate-de-en-bleed.mjs [--limit=N] [--namespace=foo]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const enPath = path.join(appRoot, "src", "locales", "en", "common.json");
const dePath = path.join(appRoot, "src", "locales", "de", "common.json");

const args = process.argv.slice(2);
const limitArg = args.find((a) => a.startsWith("--limit="));
const nsArg = args.find((a) => a.startsWith("--namespace="));
const LIMIT = limitArg ? Number(limitArg.split("=")[1]) : Infinity;
const ONLY_NS = nsArg ? nsArg.split("=")[1] : null;

const SKIP_EXACT = new Set([
  "ValueOR",
  "OK",
  "CRM",
  "API",
  "URL",
  "ID",
  "SMS",
  "WhatsApp",
  "Omnichannel",
  "Email",
  "Messenger",
  "Pipeline",
  "Pipelines",
  "Ticket",
  "Tickets",
  "Lead",
  "Leads",
  "Dashboard",
  "Status",
  "Name",
  "AI",
  "KPI",
  "CSV",
  "XLSX",
  "PDF",
  "UTC",
  "ISO",
  "E.164",
]);

const glossary = new Map([
  ["English", "Englisch"],
  ["German", "Deutsch"],
  ["Arabic", "Arabisch"],
  ["Save", "Speichern"],
  ["Cancel", "Abbrechen"],
  ["Delete", "Löschen"],
  ["Edit", "Bearbeiten"],
  ["Create", "Erstellen"],
  ["Search", "Suchen"],
  ["Loading...", "Wird geladen..."],
  ["Loading…", "Wird geladen…"],
  ["Settings", "Einstellungen"],
  ["Customers", "Kunden"],
  ["Customer", "Kunde"],
  ["Companies", "Unternehmen"],
  ["Company", "Unternehmen"],
  ["Users", "Benutzer"],
  ["User", "Benutzer"],
  ["Roles", "Rollen"],
  ["Role", "Rolle"],
  ["Products", "Produkte"],
  ["Quotes", "Angebote"],
  ["Opportunities", "Verkaufschancen"],
  ["Notifications", "Benachrichtigungen"],
  ["Scheduling", "Terminplanung"],
  ["Description", "Beschreibung"],
  ["Actions", "Aktionen"],
  ["Date", "Datum"],
  ["Home", "Startseite"],
  ["Sales", "Vertrieb"],
  ["Workspace", "Arbeitsbereich"],
  ["Workspaces", "Arbeitsbereiche"],
  ["AI Assistant", "KI-Assistent"],
  ["AI Copilot", "KI-Copilot"],
]);

const en = JSON.parse(fs.readFileSync(enPath, "utf8"));
const de = JSON.parse(fs.readFileSync(dePath, "utf8"));

function protectPlaceholders(value) {
  const placeholders = [];
  const text = value.replace(/\{\{[^{}]+\}\}/g, (placeholder) => {
    const token = `VORPLACEHOLDER${placeholders.length}X`;
    placeholders.push([token, placeholder]);
    return token;
  });
  return { text, placeholders };
}

function restorePlaceholders(value, placeholders) {
  let restored = value;
  for (const [token, placeholder] of placeholders) {
    restored = restored.replaceAll(token, placeholder);
  }
  return restored;
}

function polishTranslation(value) {
  return value
    .replaceAll("WertOR", "ValueOR")
    .replace(/\bAI\b/g, "KI")
    .replace(/\bBote\b/g, "Messenger")
    .replaceAll("Eingabeaufforderung", "Prompt")
    .replaceAll("Steckplatz", "Zeitfenster");
}

async function translateBatchRemote(texts, attempt = 0) {
  const query = new URLSearchParams({
    client: "dict-chrome-ex",
    sl: "en",
    tl: "de",
  });
  for (const text of texts) query.append("q", text);
  const response = await fetch(`https://clients5.google.com/translate_a/t?${query}`, {
    headers: { "user-agent": "Mozilla/5.0" },
  });
  if (!response.ok) {
    if (attempt < 5) {
      await new Promise((resolve) => setTimeout(resolve, 1200 * (attempt + 1)));
      return translateBatchRemote(texts, attempt + 1);
    }
    throw new Error(`Chrome translation endpoint returned ${response.status}`);
  }
  const translated = await response.json();
  if (!Array.isArray(translated) || translated.length !== texts.length) {
    throw new Error("Unexpected Chrome translation response");
  }
  return translated;
}

function collectBleed(enNode, deNode, keyPath = [], out = []) {
  for (const [key, enValue] of Object.entries(enNode ?? {})) {
    const next = [...keyPath, key];
    const deValue = deNode?.[key];
    if (typeof enValue === "string") {
      if (
        typeof deValue === "string" &&
        deValue === enValue &&
        /[A-Za-z]{3,}/.test(enValue) &&
        !SKIP_EXACT.has(enValue) &&
        !/^(?:https?:\/\/|mailto:)/i.test(enValue) &&
        !/^[\d\s.,:;+%$€£¥/\\|()[\]{}#*_=<>-]+$/.test(enValue)
      ) {
        out.push({ keyPath: next, enValue });
      }
    } else if (enValue && typeof enValue === "object" && !Array.isArray(enValue)) {
      collectBleed(enValue, deValue && typeof deValue === "object" ? deValue : {}, next, out);
    }
  }
  return out;
}

function setAtPath(root, keyPath, value) {
  let node = root;
  for (const key of keyPath.slice(0, -1)) {
    if (!node[key] || typeof node[key] !== "object") node[key] = {};
    node = node[key];
  }
  node[keyPath.at(-1)] = value;
}

const pending = [];
for (const ns of Object.keys(en)) {
  if (ONLY_NS && ns !== ONLY_NS) continue;
  if (!de[ns]) continue;
  pending.push(...collectBleed(en[ns], de[ns], [ns]));
}

const capped = pending.slice(0, Number.isFinite(LIMIT) ? LIMIT : pending.length);
console.log(`EN-bleed candidates: ${pending.length}; translating: ${capped.length}`);

const unique = [...new Set(capped.map((item) => item.enValue))];
const cache = new Map(glossary);
const remote = unique.filter((value) => !cache.has(value));

const chunks = [];
let chunk = [];
let size = 0;
for (const source of remote) {
  const protectedLength = protectPlaceholders(source).text.length;
  if (chunk.length > 0 && (chunk.length >= 40 || size + protectedLength > 1400)) {
    chunks.push(chunk);
    chunk = [];
    size = 0;
  }
  chunk.push(source);
  size += protectedLength;
}
if (chunk.length > 0) chunks.push(chunk);

let completed = 0;
for (const current of chunks) {
  const protectedItems = current.map(protectPlaceholders);
  let translatedItems;
  try {
    translatedItems = await translateBatchRemote(protectedItems.map((item) => item.text));
  } catch (error) {
    console.error("batch failed, retrying one-by-one", error.message);
    translatedItems = [];
    for (const item of protectedItems) {
      const [one] = await translateBatchRemote([item.text]);
      translatedItems.push(one);
    }
  }
  for (let i = 0; i < current.length; i += 1) {
    const source = current[i];
    const translated = polishTranslation(
      restorePlaceholders(translatedItems[i], protectedItems[i].placeholders),
    );
    const sourcePlaceholders = source.match(/\{\{[^{}]+\}\}/g) ?? [];
    const translatedPlaceholders = translated.match(/\{\{[^{}]+\}\}/g) ?? [];
    if (JSON.stringify(sourcePlaceholders) !== JSON.stringify(translatedPlaceholders)) {
      console.warn(`placeholder mismatch, keeping EN for: ${source.slice(0, 80)}`);
      cache.set(source, source);
    } else {
      cache.set(source, translated);
    }
  }
  completed += current.length;
  console.log(`translated unique ${completed}/${remote.length}`);
  fs.writeFileSync(dePath, `${JSON.stringify(de, null, 2)}\n`, "utf8");
}

let updated = 0;
for (const item of capped) {
  const next = cache.get(item.enValue) ?? item.enValue;
  if (next !== item.enValue) {
    setAtPath(de, item.keyPath, next);
    updated += 1;
  }
}

fs.writeFileSync(dePath, `${JSON.stringify(de, null, 2)}\n`, "utf8");
console.log(`Updated ${updated} DE leaves; remaining bleed ≈ ${pending.length - updated}`);
