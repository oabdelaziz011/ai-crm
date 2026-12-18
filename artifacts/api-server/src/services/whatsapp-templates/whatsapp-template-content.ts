import {
  WHATSAPP_TEMPLATE_VARIABLES,
  type WhatsAppMasterTemplate,
  type WhatsAppTemplateVariable,
} from "./whatsapp-master-template-library.js";

const NAMED_VAR = /\{\{\s*([a-z_]+)\s*\}\}/g;
const POSITIONAL_VAR = /\{\{\s*(\d+)\s*\}\}/g;

export function normalizeTemplateBody(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

export function validateLocalTemplateBody(
  body: string,
  required: readonly WhatsAppTemplateVariable[],
): string[] {
  const errors: string[] = [];
  const text = body.trim();
  if (!text) errors.push("Message content is required.");
  if (text.length > 1024) errors.push("Message content must be 1024 characters or fewer.");
  const found = new Set<string>();
  for (const match of text.matchAll(NAMED_VAR)) {
    const name = match[1] ?? "";
    if (!WHATSAPP_TEMPLATE_VARIABLES.includes(name as WhatsAppTemplateVariable)) {
      errors.push(`Unsupported template variable {{${name}}}.`);
    } else {
      found.add(name);
    }
  }
  for (const key of required) {
    if (!found.has(key)) errors.push(`Required variable {{${key}}} is missing.`);
  }
  if (/\{\{[^}]*$/.test(text)) errors.push("Template variables must use the {{variable_name}} form.");
  if (/\{\{\s*[a-z_]+\s*\}\}\s*$/.test(text)) {
    errors.push("Meta templates cannot end with a variable.");
  }
  return errors;
}

export function validateMetaTemplateBody(body: string, variableCount: number): string[] {
  const errors: string[] = [];
  const text = body.trim();
  if (!text) errors.push("Meta template body is required.");
  if (text.length > 1024) errors.push("Meta template body must be 1024 characters or fewer.");
  const indexes = new Set<number>();
  for (const match of text.matchAll(POSITIONAL_VAR)) {
    indexes.add(Number(match[1]));
  }
  for (let index = 1; index <= variableCount; index += 1) {
    if (!indexes.has(index)) errors.push(`Meta template is missing {{${index}}}.`);
  }
  if (/\{\{\s*\d+\s*\}\}\s*$/.test(text)) errors.push("Meta templates cannot end with a variable.");
  return errors;
}

export function metaBodiesMatch(expected: string, actual: string | null | undefined): boolean {
  if (!actual) return false;
  return normalizeTemplateBody(expected) === normalizeTemplateBody(actual);
}

export function renderLocalTemplate(body: string, variables: Record<string, string>): string {
  return body.replace(NAMED_VAR, (_all, name: string) => sanitizeTemplateValue(variables[name] ?? ""));
}

export function sanitizeTemplateValue(value: string): string {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, 120);
}

export function sanitizeRenderedMessage(value: string): string {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").trim().slice(0, 4096);
}

export function positionalValues(
  template: WhatsAppMasterTemplate,
  variables: Record<string, string>,
): string[] {
  return template.variableKeys.map((key) => sanitizeTemplateValue(variables[key] ?? "") || "-");
}

export function assertMasterLibraryValid(templates: WhatsAppMasterTemplate[]): string[] {
  const errors: string[] = [];
  for (const template of templates) {
    errors.push(...validateMetaTemplateBody(template.metaBody, template.variableKeys.length).map((item) => `${template.purposeKey}: ${item}`));
    errors.push(...validateLocalTemplateBody(template.localBody, template.variableKeys).map((item) => `${template.purposeKey}: ${item}`));
  }
  return errors;
}
