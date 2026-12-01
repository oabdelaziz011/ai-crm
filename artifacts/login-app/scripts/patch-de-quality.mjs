import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dePath = path.join(appRoot, "src", "locales", "de", "common.json");
const de = JSON.parse(fs.readFileSync(dePath, "utf8"));

de.legal.privacy.contactBody =
  "Bei Datenschutzfragen, Auskunfts- oder Löschanträgen schreiben Sie an {{email}}. Sie können auch die öffentliche Seite zur Datenlöschung nutzen. Bitte keine Passwörter, Zugriffstoken oder andere Geheimnisse angeben.";
de.legal.dataDeletion.requestBody =
  'Auf dieser öffentlichen Seite gibt es keine anonyme Selbstbedienung zum Leeren eines gesamten Produktions-Workspace. Senden Sie eine E-Mail an {{email}} über die Schaltfläche unten oder Ihren E-Mail-Client. Verwenden Sie den Betreff "ValueOR data deletion request", damit wir die Anfrage korrekt zuordnen können.';
de.legal.terms.contactBody =
  "Fragen zu diesen Bedingungen können an {{email}} gesendet werden.";

de.users.superAdmin = "Superadministrator";
de.dashboard.settings.salesFollowUp.stepLabel = "Nachfassung {{n}}";
de.omnichannel.assignment.onlineMembers = "{{count}}/{{total}} online";
de.omnichannel.assignment.routingStrategy = "Routing: {{strategy}}";
de.dashboard.channels.inboundRouting.badgeWorkflow = "Workflow: {{name}}";
de.organization.regionLabel = "Region: {{name}}";
de.profiles.timezones.americaNewYork = "Ostküstenzeit (New York)";
de.platformAiOps.health.rate429 = "429-Rate";
de.forms.booking.service = "Leistung *";
de.users.form.fullNamePlaceholder = "Max Mustermann";

fs.writeFileSync(dePath, `${JSON.stringify(de, null, 2)}\n`);
console.log("DE quality patches applied");
