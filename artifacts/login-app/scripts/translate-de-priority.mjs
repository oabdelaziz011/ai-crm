import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const enPath = path.join(appRoot, "src", "locales", "en", "common.json");
const dePath = path.join(appRoot, "src", "locales", "de", "common.json");

const namespaces = [
  "navigation",
  "appShell",
  "auth",
  "common",
  "buttons",
  "forms",
  "dialogs",
  "errors",
  "status",
  "dashboard",
  "notifications",
  "pages",
  "documentTitle",
  "languages",
  "companies",
  "users",
  "roles",
  "permissions",
  "profiles",
  "billing",
  "omnichannel",
  "tickets",
  "leads",
  "opportunities",
  "products",
  "quotes",
  "scheduling",
  "workspace",
  "companyOnboarding",
];

const en = JSON.parse(fs.readFileSync(enPath, "utf8"));
const de = JSON.parse(fs.readFileSync(dePath, "utf8"));
const originalTopLevelKeys = Object.keys(en);
const sortedTopLevelKeys = [...originalTopLevelKeys].sort();
const originalDeTopLevelKeys = Object.keys(de).sort();

const missingTopLevelKeys = sortedTopLevelKeys.filter((key) => !Object.hasOwn(de, key));
if (missingTopLevelKeys.length > 0) {
  throw new Error(`DE is missing EN top-level keys: ${missingTopLevelKeys.join(",")}`);
}

const glossary = new Map([
  ["Dashboard", "Dashboard"],
  ["Home", "Startseite"],
  ["Sales", "Vertrieb"],
  ["Workspace", "Arbeitsbereich"],
  ["Workspaces", "Arbeitsbereiche"],
  ["Ticket", "Ticket"],
  ["Tickets", "Tickets"],
  ["Lead", "Lead"],
  ["Leads", "Leads"],
  ["Pipeline", "Pipeline"],
  ["Pipelines", "Pipelines"],
  ["Omnichannel", "Omnichannel"],
  ["WhatsApp", "WhatsApp"],
  ["Messenger", "Messenger"],
  ["ValueOR", "ValueOR"],
  ["Email", "E-Mail"],
  ["AI", "KI"],
  ["AI Assistant", "KI-Assistent"],
  ["AI Copilot", "KI-Copilot"],
  ["Settings", "Einstellungen"],
  ["Plan", "Tarif"],
  ["Review", "Überprüfung"],
  ["Trial", "Testversion"],
  ["Save", "Speichern"],
  ["Save changes", "Änderungen speichern"],
  ["Cancel", "Abbrechen"],
  ["Delete", "Löschen"],
  ["Edit", "Bearbeiten"],
  ["Block", "Sperren"],
  ["Create", "Erstellen"],
  ["Add", "Hinzufügen"],
  ["Close", "Schließen"],
  ["Back", "Zurück"],
  ["Next", "Weiter"],
  ["Previous", "Zurück"],
  ["Search", "Suchen"],
  ["Sign In", "Anmelden"],
  ["Sign Out", "Abmelden"],
  ["Remember me", "Angemeldet bleiben"],
  ["Prefer not to say", "Keine Angabe"],
  ["Open Resources", "Ressourcen öffnen"],
  ["Open Services", "Dienste öffnen"],
  ["Quote send approvals", "Freigaben für Angebotsversand"],
  ["AI Prompt Templates", "KI-Promptvorlagen"],
  ["Loading...", "Wird geladen..."],
  ["Loading…", "Wird geladen…"],
  ["No results found.", "Keine Ergebnisse gefunden."],
  ["Status", "Status"],
  ["Name", "Name"],
  ["Description", "Beschreibung"],
  ["Date", "Datum"],
  ["Actions", "Aktionen"],
  ["Customer", "Kunde"],
  ["Customers", "Kunden"],
  ["Company", "Unternehmen"],
  ["Companies", "Unternehmen"],
  ["User", "Benutzer"],
  ["Users", "Benutzer"],
  ["Role", "Rolle"],
  ["Roles", "Rollen"],
  ["Permissions", "Berechtigungen"],
  ["Products", "Produkte"],
  ["Quotes", "Angebote"],
  ["Opportunities", "Verkaufschancen"],
  ["Scheduling", "Terminplanung"],
  ["Notifications", "Benachrichtigungen"],
  ["English", "Englisch"],
  ["German", "Deutsch"],
  ["Arabic", "Arabisch"],
]);

const pathOverrides = new Map([
  ["appShell.commandPalette.search", "Suchen oder direkt aufrufen…"],
  ["appShell.commandPalette.placeholder", "Seiten und Aktionen durchsuchen…"],
  ["appShell.commandPalette.askAi", "KI-Copilot fragen"],
  ["appShell.userMenu.label", "Benutzerkontomenü"],
  ["appShell.copilot.toggle", "KI-Copilot ein- oder ausblenden"],
  ["appShell.copilot.close", "KI-Copilot schließen"],
  ["appShell.copilot.placeholderTitle", "Ihr KI-Teammitglied"],
  ["appShell.copilot.suggestion1", "Heutigen Zeitplan zusammenfassen"],
  ["appShell.copilot.suggestion2", "Kundennachricht entwerfen"],
  ["appShell.copilot.suggestion3", "Dieses Dashboard erklären"],
  ["appShell.breadcrumbs.detail", "Details"],
  ["navigation.executive", "Management-Analysen"],
  ["auth.login.submit", "Anmelden"],
  ["auth.login.requestEntry", "Konto erstellen"],
  ["auth.login.experience.brandStatement", "Vom ersten Kontakt zum langfristigen Kunden"],
  ["auth.login.experience.brandTagline", "Softwarelösungen für Unternehmen"],
  ["auth.login.experience.scriptAccentTop", "Jedes Gespräch eröffnet neue Chancen"],
  ["auth.login.experience.scriptAccentBottom", "Gemeinsam intelligenter arbeiten"],
  ["auth.login.experience.supporting", "Verwalten Sie Kunden und Verkaufschancen, Nachrichten und Kampagnen, Konversationsautomatisierung, Tickets und Rechnungen – zentral in einem Arbeitsbereich."],
]);

let bingSession;

async function getBingSession() {
  const response = await fetch("https://cn.bing.com/translator", {
    headers: { "user-agent": "Mozilla/5.0" },
  });
  if (!response.ok) throw new Error(`Bing translator page returned ${response.status}`);
  const html = await response.text();
  const abuse =
    html.match(/params_AbusePreventionHelper\s*=\s*\[(\d+),"([^"]+)"/) ??
    html.match(/AbusePreventionHelper\s*=\s*\[(\d+),"([^"]+)"/);
  const ig = html.match(/IG:"([A-F0-9]+)"/)?.[1];
  const iid = html.match(/data-iid="([^"]+)"/)?.[1] ?? "translator.5023";
  if (!abuse || !ig) throw new Error("Could not obtain Bing translation session");
  const cookie = response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");
  return { key: abuse[1], token: abuse[2], ig, iid, cookie };
}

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

async function translateRemote(text, attempt = 0) {
  bingSession ??= await getBingSession();
  const body = new URLSearchParams({
    fromLang: "en",
    to: "de",
    text,
    token: bingSession.token,
    key: bingSession.key,
  });
  const url =
    `https://cn.bing.com/ttranslatev3?isVertical=1&IG=${bingSession.ig}` +
    `&IID=${encodeURIComponent(bingSession.iid)}`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      cookie: bingSession.cookie,
      origin: "https://cn.bing.com",
      referer: "https://cn.bing.com/translator",
      "user-agent": "Mozilla/5.0",
    },
    body,
  });
  if (!response.ok) {
    if (attempt < 3) {
      bingSession = undefined;
      await new Promise((resolve) => setTimeout(resolve, 750 * (attempt + 1)));
      return translateRemote(text, attempt + 1);
    }
    throw new Error(`Bing translation returned ${response.status}`);
  }
  const payload = await response.json();
  const translated = payload?.[0]?.translations?.[0]?.text;
  if (typeof translated !== "string") throw new Error("Unexpected Bing response");
  return translated;
}

async function translateOne(source) {
  const direct = glossary.get(source);
  if (direct !== undefined) return direct;
  if (
    source.trim() === "" ||
    /^(?:https?:\/\/|mailto:)/i.test(source) ||
    /^[\d\s.,:;+%$€£¥/\\|()[\]{}#*_=<>-]+$/.test(source)
  ) {
    return source;
  }
  const { text, placeholders } = protectPlaceholders(source);
  const [remoteTranslation] = await translateBatchRemote([text]);
  const translated = polishTranslation(restorePlaceholders(remoteTranslation, placeholders));
  const sourcePlaceholders = source.match(/\{\{[^{}]+\}\}/g) ?? [];
  const translatedPlaceholders = translated.match(/\{\{[^{}]+\}\}/g) ?? [];
  if (JSON.stringify(sourcePlaceholders) !== JSON.stringify(translatedPlaceholders)) {
    throw new Error(`Placeholder mismatch translating: ${source}`);
  }
  return translated;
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
    if (attempt < 4) {
      await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1)));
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

async function translateMany(sources) {
  const results = new Map();
  const remoteSources = [];
  for (const source of sources) {
    const direct = glossary.get(source);
    if (direct !== undefined) {
      results.set(source, direct);
    } else if (
      source.trim() === "" ||
      /^(?:https?:\/\/|mailto:)/i.test(source) ||
      /^[\d\s.,:;+%$€£¥/\\|()[\]{}#*_=<>-]+$/.test(source)
    ) {
      results.set(source, source);
    } else {
      remoteSources.push(source);
    }
  }

  const chunks = [];
  let chunk = [];
  let size = 0;
  for (const source of remoteSources) {
    const protectedLength = protectPlaceholders(source).text.length;
    if (chunk.length > 0 && size + protectedLength > 1400) {
      chunks.push(chunk);
      chunk = [];
      size = 0;
    }
    chunk.push(source);
    size += protectedLength;
  }
  if (chunk.length > 0) chunks.push(chunk);

  let completed = 0;
  const workers = Array.from({ length: 2 }, async () => {
    while (chunks.length > 0) {
      const current = chunks.shift();
      const protectedItems = current.map(protectPlaceholders);
      const translatedItems = await translateBatchRemote(
        protectedItems.map((item) => item.text),
      );

      for (let index = 0; index < current.length; index += 1) {
        const source = current[index];
        const translated = polishTranslation(
          restorePlaceholders(translatedItems[index], protectedItems[index].placeholders),
        );
        const sourcePlaceholders = source.match(/\{\{[^{}]+\}\}/g) ?? [];
        const translatedPlaceholders = translated.match(/\{\{[^{}]+\}\}/g) ?? [];
        if (JSON.stringify(sourcePlaceholders) !== JSON.stringify(translatedPlaceholders)) {
          results.set(source, await translateOne(source));
        } else {
          results.set(source, translated);
        }
      }
      completed += current.length;
      if (completed % 100 < current.length) {
        console.log(`translated ${completed}/${remoteSources.length} unique strings`);
      }
    }
  });
  await Promise.all(workers);
  return results;
}

function walkPairs(enNode, deNode, visit, keyPath = []) {
  for (const [key, enValue] of Object.entries(enNode)) {
    const deValue = deNode[key];
    const nextPath = [...keyPath, key];
    if (typeof enValue === "string") {
      visit(enValue, deValue, nextPath);
    } else if (enValue && typeof enValue === "object" && !Array.isArray(enValue)) {
      if (!deValue || typeof deValue !== "object" || Array.isArray(deValue)) {
        throw new Error(`DE structure mismatch at ${nextPath.join(".")}`);
      }
      walkPairs(enValue, deValue, visit, nextPath);
    }
  }
}

function setAtPath(root, keyPath, value) {
  let node = root;
  for (const key of keyPath.slice(0, -1)) node = node[key];
  node[keyPath.at(-1)] = value;
}

function assertNamespaceParity(namespace) {
  const enKeys = [];
  const deKeys = [];
  const collect = (node, into, prefix = []) => {
    for (const [key, value] of Object.entries(node)) {
      const next = [...prefix, key];
      if (value && typeof value === "object" && !Array.isArray(value)) collect(value, into, next);
      else into.push(next.join("\u0000"));
    }
  };
  collect(en[namespace], enKeys);
  collect(de[namespace], deKeys);
  if (JSON.stringify(enKeys.sort()) !== JSON.stringify(deKeys.sort())) {
    throw new Error(`Leaf-key parity failed for ${namespace}`);
  }
  if (JSON.stringify(Object.keys(de).sort()) !== JSON.stringify(originalDeTopLevelKeys)) {
    throw new Error(`Top-level key parity failed after ${namespace}`);
  }
}

const cache = new Map(glossary);
for (const namespace of namespaces) {
  if (!en[namespace] || !de[namespace]) throw new Error(`Missing namespace: ${namespace}`);
  const pending = [];
  walkPairs(en[namespace], de[namespace], (enValue, _deValue, keyPath) => {
    pending.push({ enValue, keyPath });
  });

  const uncached = [...new Set(pending.map((item) => item.enValue))].filter(
    (value) => !cache.has(value),
  );
  const translated = await translateMany(uncached);
  for (const [source, target] of translated) cache.set(source, target);

  let translatedCount = 0;
  for (const item of pending) {
    const override = pathOverrides.get([namespace, ...item.keyPath].join("."));
    setAtPath(de[namespace], item.keyPath, override ?? cache.get(item.enValue));
    translatedCount += 1;
  }

  assertNamespaceParity(namespace);
  fs.writeFileSync(dePath, `${JSON.stringify(de, null, 2)}\n`, "utf8");
  console.log(`${namespace}: translated ${translatedCount} leaves; parity OK`);
}

console.log("German priority namespace translation complete.");
