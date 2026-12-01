/**
 * Targeted German locale quality patches:
 * - legal placeholder parity (no {{phone}} when EN only has {{email}})
 * - genuine EN-bleed / English leftover UI strings
 * Preserves {{placeholders}}.
 *
 * Usage: node scripts/patch-de-locale-quality.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const enPath = path.join(appRoot, "src/locales/en/common.json");
const dePath = path.join(appRoot, "src/locales/de/common.json");

const en = JSON.parse(fs.readFileSync(enPath, "utf8"));
const de = JSON.parse(fs.readFileSync(dePath, "utf8"));

function getAt(root, keyPath) {
  return keyPath.reduce((node, key) => (node == null ? undefined : node[key]), root);
}

function setAt(root, keyPath, value) {
  let node = root;
  for (const key of keyPath.slice(0, -1)) {
    if (!node[key] || typeof node[key] !== "object") node[key] = {};
    node = node[key];
  }
  node[keyPath.at(-1)] = value;
}

function placeholders(value) {
  return typeof value === "string" ? (value.match(/\{\{[^{}]+\}\}/g) ?? []).sort() : [];
}

function assertPlaceholderParity(keyPath, next, enValue) {
  const got = placeholders(next);
  const want = placeholders(enValue);
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    throw new Error(
      `Placeholder mismatch for ${keyPath.join(".")}: DE ${JSON.stringify(got)} vs EN ${JSON.stringify(want)}`,
    );
  }
}

/** Path-specific genuine UI translations (only applied when current DE equals EN or is a known leftover). */
const PATH_PATCHES = new Map([
  [
    "legal.privacy.contactBody",
    "Bei Datenschutzfragen, Auskunfts- oder Löschanträgen schreiben Sie an {{email}}. Sie können auch die öffentliche Seite zur Datenlöschung nutzen. Bitte keine Passwörter, Zugriffstoken oder andere Geheimnisse angeben.",
  ],
  [
    "legal.dataDeletion.requestBody",
    "Auf dieser öffentlichen Seite gibt es keine anonyme Selbstbedienung zum Leeren eines gesamten Produktions-Workspace. Senden Sie eine E-Mail an {{email}} über die Schaltfläche unten oder Ihren E-Mail-Client. Verwenden Sie den Betreff \"ValueOR data deletion request\", damit wir die Anfrage korrekt zuordnen können.",
  ],
  [
    "legal.terms.contactBody",
    "Fragen zu diesen Bedingungen können an {{email}} gesendet werden.",
  ],
  ["users.superAdmin", "Superadministrator"],
  ["dashboard.settings.salesFollowUp.stepLabel", "Nachfassung {{n}}"],
  ["profiles.timezones.americaNewYork", "Ostküstenzeit (New York)"],
  ["platformAiOps.health.rate429", "429-Rate"],
  ["forms.booking.service", "Leistung *"],
  ["forms.customer.name", "Name *"],
  ["documentTitle.login", "Anmeldung"],
  ["auditLogs.operations.LOGIN", "Anmeldung"],
  ["companyWorkspace.brandCenter.usage.items.login", "Anmeldung"],
  ["companyWorkspace.brandCenter.surfaces.login", "Anmeldung"],
  ["buttons.export", "Exportieren"],
  ["buttons.filter", "Filtern"],
  ["dashboard.customers.list.import", "Importieren"],
  ["dashboard.customers.list.export", "Exportieren"],
  ["dashboard.customers.list.bulk.export", "Exportieren"],
  ["dashboard.customerWorkspace.header.export", "Exportieren"],
  ["dashboard.reports.export", "Exportieren"],
  ["leads.workspace.import", "Importieren"],
  ["leads.workspace.export", "Exportieren"],
  ["omnichannel.assignment.routingStrategy", "Routing: {{strategy}}"],
  ["omnichannel.assignment.onlineMembers", "{{count}}/{{total}} online"],
  ["dashboard.channels.inboundRouting.badgeWorkflow", "Workflow: {{name}}"],
  ["emailModule.templates.categories.tickets", "Support / Tickets"],
  ["opportunities.products.columns.disc", "Rabatt %"],
  ["universalOperations.nav.hub", "Befehlszentrale"],
  ["workspacePlatform.hub.title", "Befehlszentrale"],
  ["universalOperations.workspaceNames.automotive", "Werkstattbetrieb"],
  ["workflowBuilder.debugger.tabs.callStack", "Aufrufliste"],
  ["workflowBuilder.ai.timeoutMs", "Zeitlimit (ms)"],
  ["prompts.versions.rollback", "Zurücksetzen"],
  ["workflowBuilder.actions.rollback", "Zurücksetzen"],
  ["aiEmployees.lifecycle.actions.rollback", "Zurücksetzen"],
  ["workspacePlatform.templates.legal", "Rechtliches"],
  ["leads360.ai.scoreDimensions.engagement", "Interaktion"],
  ["companies.details.limit", "Kontingent"],
  ["universalOperations.terminologyByTemplate.training_center.customer", "Teilnehmer"],
  ["products.workspace.units.pack", "Packung"],
  ["aiEmployees.operations.runtimeStatus.presence.offline", "Offline"],
  ["aiEmployees.administration.runtime.offline", "Offline"],
  ["omnichannel.experience.presenceOffline", "Offline"],
  ["omnichannel.agentPresence.states.offline", "Offline"],
  [
    "platformAiOps.superAdminOnly",
    "Plattform-Superadministrator · Prompts und Geheimnisse sind maskiert",
  ],
  ["emailModule.controlCenter.actions.fix", "Beheben"],
  ["emailModule.controlCenter.actions.upgrade", "Upgrade"],
  ["emailModule.workspace.aiWrite.toneProfessional", "Professionell"],
]);

/** Exact DE value replacements for leftover English UI (any path). */
const VALUE_PATCHES = new Map([
  ["Set Ticket rules", "Ticket-Regeln festlegen"],
  ["Set ticket rules", "Ticket-Regeln festlegen"],
  ["Handle Support Tickets", "Support-Tickets bearbeiten"],
  ["Handle support tickets", "Support-Tickets bearbeiten"],
  ["Support Tickets", "Support-Tickets"],
  ["Support tickets", "Support-Tickets"],
  ["Go an Command Hub", "Zur Befehlszentrale"],
  ["Command Hub", "Befehlszentrale"],
  ["Service Bay Operations", "Werkstattbetrieb"],
  ["Disc %", "Rabatt %"],
  ["Call Stack", "Aufrufliste"],
  ["Timeout (ms)", "Zeitlimit (ms)"],
  ["Rollback", "Zurücksetzen"],
  ["Login", "Anmeldung"],
  ["Export", "Exportieren"],
  ["Import", "Importieren"],
  ["Filter", "Filtern"],
  ["Legal", "Rechtliches"],
  ["Engagement", "Interaktion"],
  ["Limit", "Kontingent"],
  ["Student", "Teilnehmer"],
  ["Pack", "Packung"],
  ["Super Admin", "Superadministrator"],
  ["Follow-up {{n}}", "Nachfassung {{n}}"],
  ["Eastern Time (New York)", "Ostküstenzeit (New York)"],
  ["429 Rate", "429-Rate"],
  ["Service *", "Leistung *"],
  [
    "Platform Super Admin · prompts und secrets sind masked",
    "Plattform-Superadministrator · Prompts und Geheimnisse sind maskiert",
  ],
  [
    "Platform Super Admin · prompts and secrets are masked",
    "Plattform-Superadministrator · Prompts und Geheimnisse sind maskiert",
  ],
]);

/**
 * Values that intentionally stay equal to EN (brands, loanwords, cities, placeholders, samples).
 * Documented for reporting remaining EN-bleed.
 */
const INTENTIONAL_EQUAL = new Set([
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
  "Name *",
  "AI",
  "KPI",
  "KPIs",
  "CSV",
  "XLSX",
  "PDF",
  "UTC",
  "ISO",
  "E.164",
  "HubSpot",
  "Salesforce",
  "Support / Tickets",
  "Workflow: {{name}}",
  "{{count}}/{{total}} online",
  "Service",
  "Acme Inc.",
  "Jane Doe",
  "Sara Hassan",
  "Instagram",
  "Facebook",
  "TikTok",
  "YouTube",
  "Snapchat",
  "LinkedIn",
  "Twilio",
  "Infobip",
  "Meta",
  "SMTP",
  "SSL/TLS",
  "STARTTLS",
  "Android",
  "iPhone",
  "App Store",
  "Google Play",
  "VIP",
  "Web",
  "MRR",
  "ARR",
  "FAQ",
  "Logo",
  "Desktop",
  "Mobile",
  "Live",
  "Text",
  "Modern",
  "Minimal",
  "Transparent",
  "Medium",
  "Center",
  "Autoplay",
  "System",
  "Normal",
  "Agent",
  "Parallel",
  "Graph",
  "Block",
  "Video",
  "Detail",
  "Code",
  "Link",
  "Upgrade",
  "Professional",
  "Bcc",
  "Cc / Bcc",
  "Status:",
  "min",
  "International",
  "Hotel",
  "Restaurant",
  "Webhook",
  "Webhooks",
  "Website 1",
  "Website 2",
  "Opt-outs",
  "Online",
  "Offline",
  "Basic",
  "Deutsch",
  "Outlook / Microsoft 365",
  "Facebook / Messenger",
  "Meta WhatsApp Cloud API",
  "Atelier",
  "Kanban",
  "SLA",
  "JSON",
  "OpenAI",
  "Google",
  "AED",
  "EGP",
  "SAR",
  "ERP",
  "CEO",
  "Emoji",
  "Beta",
  "Info",
  "Team",
  "Auto",
  "Array",
  "Liter",
  "Meter",
  "Portal",
  "Avatar",
  "Browser",
  "Version",
  "Vision",
  "Streaming",
  "Variable",
  "Operator",
  "Debugger",
  "Profiler",
  "Heatmap",
  "Agenda",
  "Standard",
  "Neutral",
  "Admin",
  "Manager",
  "Optional",
  "Region",
  "Branding",
  "Integration",
  "Marketing",
  "Navigation",
  "Timing",
  "Trends",
  "Trend",
  "Warm",
  "Editor",
  "Designer",
  "Prompt",
  "Won",
  "Top K",
  "Countdown",
  "Favicon",
  "ARPU",
  "Ticket 360",
  "Facebook Messenger",
  "Website / Blog",
  "YouTube / Video",
  "London",
  "Paris",
  "Berlin",
  "Dubai",
  "Sydney",
  "Routing: {{strategy}}",
  "Region: {{name}}",
  "Status: {{status}}",
  "Status {{from}} → {{to}}",
  "{{from}} → {{to}}",
  "{{type}} · {{provider}}",
  "{{selected}} / {{total}}",
  "{{price}} / {{interval}}",
  "{{count}} {{unit}}",
  "{{amount}} {{currency}}",
  "{{minutes}} min · {{status}}",
  "{{type}} · {{status}}",
  "{{minutes}} min",
  "{{label}} ({{count}})",
  "{{percent}}%",
  "{{value}}%",
  "{{value}} ms",
  "{{value}} MB",
  "{{value}} GB",
  "Version {{version}}",
  "Version {{number}}",
  "v{{version}}",
  "Max {{ms}}ms",
  "+{{count}}",
  "template_code",
  "customer_email",
  "customer_gender",
  "extract_result",
  "summary_result",
  "you@example.com",
  "email@example.com",
  "user@company.com",
  "hello@clinic.com",
]);

function flatten(node, prefix = [], out = []) {
  for (const [key, value] of Object.entries(node ?? {})) {
    const keyPath = [...prefix, key];
    if (value && typeof value === "object" && !Array.isArray(value)) {
      flatten(value, keyPath, out);
    } else if (typeof value === "string") {
      out.push({ keyPath, value });
    }
  }
  return out;
}

let fixed = 0;
const fixedKeys = [];

for (const [dotted, next] of PATH_PATCHES) {
  const keyPath = dotted.split(".");
  const enValue = getAt(en, keyPath);
  const deValue = getAt(de, keyPath);
  if (typeof enValue !== "string" || typeof deValue !== "string") continue;
  assertPlaceholderParity(keyPath, next, enValue);
  if (deValue === next) continue;
  // Curated path list: always apply the target DE string.
  setAt(de, keyPath, next);
  fixed += 1;
  fixedKeys.push(dotted);
}

for (const { keyPath, value } of flatten(de)) {
  const next = VALUE_PATCHES.get(value);
  if (!next || next === value) continue;
  const enValue = getAt(en, keyPath);
  if (typeof enValue !== "string") continue;
  assertPlaceholderParity(keyPath, next, enValue);
  setAt(de, keyPath, next);
  fixed += 1;
  fixedKeys.push(keyPath.join("."));
}

fs.writeFileSync(dePath, `${JSON.stringify(de, null, 2)}\n`, "utf8");

const remaining = [];
for (const { keyPath, value: enValue } of flatten(en)) {
  const deValue = getAt(de, keyPath);
  if (typeof deValue !== "string" || deValue !== enValue) continue;
  if (!/[A-Za-z]{3,}/.test(enValue)) continue;
  if (INTENTIONAL_EQUAL.has(enValue)) continue;
  if (/^(?:https?:\/\/|mailto:|www\.)/i.test(enValue)) continue;
  if (/^[\d\s.,:;+%$€£¥/\\|()[\]{}#*_=<>-]+$/.test(enValue)) continue;
  remaining.push({ key: keyPath.join("."), value: enValue });
}

console.log(`Fixed ${fixed} strings`);
console.log(`Unique keys touched: ${new Set(fixedKeys).size}`);
console.log(`Remaining genuine EN-bleed candidates: ${remaining.length}`);
for (const item of remaining.slice(0, 60)) {
  console.log(` - ${item.key}: ${JSON.stringify(item.value)}`);
}
