/**
 * Canonical AI Employee capability catalog.
 * Phase 1: wizard / UI availability filtering.
 * Phase 2: runtime commercial authorization (same feature → tool mapping).
 *
 * Reuses existing feature codes + TOOL_REGISTRY keys. Does not create a parallel registry.
 */

import { TICKET_TOOL_KEYS } from "@workspace/ai-tool-router";
import { LEAD_TOOL_KEYS } from "@workspace/ai-tool-router";
import { RESTAURANT_ORDER_TOOL_KEYS } from "@workspace/ai-tool-router";

/** Existing billing feature codes that gate AI Employee tools (no new codes). */
export type AiEmployeeCapabilityFeatureCode =
  | "ai_employee"
  | "customers"
  | "bookings"
  | "ticketing"
  | "ai_ticketing"
  | "leads"
  | "finance"
  | "omnichannel"
  | "workflow_automation"
  | "opportunities"
  | "restaurants";

/** Feature codes the employee tools step must resolve through `is_feature_enabled`. */
export const AI_EMPLOYEE_CAPABILITY_FEATURE_CODES = [
  "ai_employee",
  "customers",
  "bookings",
  "ticketing",
  "ai_ticketing",
  "leads",
  "finance",
  "omnichannel",
  "workflow_automation",
  "opportunities",
  "restaurants",
] as const satisfies readonly AiEmployeeCapabilityFeatureCode[];

/**
 * Sales demo scheduling tools.
 * Commercially entitled when `ai_employee` is on AND (`bookings` OR `opportunities`) —
 * sales journeys need demos without requiring a full bookings SKU.
 */
export const SALES_DEMO_TOOL_KEYS = [
  "list_demo_types",
  "search_demo_availability",
  "find_next_demo",
  "create_demo_booking",
] as const;

const SALES_DEMO_TOOL_KEY_SET = new Set<string>(SALES_DEMO_TOOL_KEYS);

export function isSalesDemoToolKey(toolKey: string): boolean {
  return SALES_DEMO_TOOL_KEY_SET.has(toolKey.trim());
}

/**
 * Canonical feature → tool keys.
 * Tools without a safe mapping are intentionally omitted (never exposed by default).
 * Demo tools stay listed under `bookings` for reverse-map discovery; `resolveEntitledToolKeys`
 * and commercial offer checks also unlock them via `opportunities` (OR gate).
 */
export const FEATURE_TOOL_KEYS: Readonly<Record<AiEmployeeCapabilityFeatureCode, readonly string[]>> = {
  ai_employee: ["knowledge_search"],
  customers: [
    "search_customer",
    "create_customer",
    "update_customer",
    "find_duplicate_customers",
    "merge_customers",
    "import_customers",
  ],
  bookings: [
    "search_availability",
    "find_next_available",
    "recommend_appointment",
    "create_booking",
    "search_bookings",
    "reschedule_booking",
    "cancel_booking",
    "check_in",
    "check_out",
    "booking_search",
    ...SALES_DEMO_TOOL_KEYS,
  ],
  ticketing: [...TICKET_TOOL_KEYS],
  ai_ticketing: [...TICKET_TOOL_KEYS],
  leads: [...LEAD_TOOL_KEYS],
  finance: ["invoice_search"],
  omnichannel: ["escalate_to_human", "queue_handoff", "return_to_ai"],
  workflow_automation: ["transfer_to_workflow"],
  // Product catalog + draft quotes are commercially gated by the opportunities feature (route registry + migration 299).
  opportunities: [
    "search_products",
    "get_product_details",
    "create_draft_quote",
    "request_send_quote",
    "get_quote_delivery_status",
    "validate_delivery_zone",
    "preview_sales_order",
    "create_sales_order",
    "list_customer_orders",
    "get_customer_order_status",
    "list_customer_orders_for_cancellation",
    "get_order_cancellation_eligibility",
    "confirm_order_cancellation",
  ],
  restaurants: [...RESTAURANT_ORDER_TOOL_KEYS],
};

/** Reserved for tools that remain stubbed on webhook. Phase 5H: check_in/check_out are real. */
export const WEBHOOK_STUB_TOOL_KEYS = [] as const;

/** Previously unwired capabilities go here. Phase 5G: lead tools are webhook-wired. */
export const WEBHOOK_UNWIRED_TOOL_KEYS = [] as const;

export type AiEmployeeCapabilityGroupId =
  | "customers"
  | "bookings"
  | "tickets"
  | "sales"
  | "finance"
  | "knowledge"
  | "handoff"
  | "automation"
  | "products"
  | "restaurants";

const TOOL_CAPABILITY_GROUP: Readonly<Record<string, AiEmployeeCapabilityGroupId>> = {
  search_customer: "customers",
  create_customer: "customers",
  update_customer: "customers",
  find_duplicate_customers: "customers",
  merge_customers: "customers",
  import_customers: "customers",
  search_availability: "bookings",
  find_next_available: "bookings",
  recommend_appointment: "bookings",
  create_booking: "bookings",
  search_bookings: "bookings",
  reschedule_booking: "bookings",
  cancel_booking: "bookings",
  check_in: "bookings",
  check_out: "bookings",
  booking_search: "bookings",
  list_demo_types: "sales",
  search_demo_availability: "sales",
  find_next_demo: "sales",
  create_demo_booking: "sales",
  create_ticket: "tickets",
  update_ticket: "tickets",
  close_ticket: "tickets",
  assign_ticket: "tickets",
  add_ticket_comment: "tickets",
  change_ticket_priority: "tickets",
  change_ticket_status: "tickets",
  search_ticket: "tickets",
  create_lead: "sales",
  update_lead: "sales",
  qualify_lead: "sales",
  convert_lead: "sales",
  assign_lead: "sales",
  search_lead: "sales",
  merge_lead: "sales",
  score_lead: "sales",
  suggest_next_action: "sales",
  invoice_search: "finance",
  knowledge_search: "knowledge",
  escalate_to_human: "handoff",
  queue_handoff: "handoff",
  return_to_ai: "handoff",
  transfer_to_workflow: "automation",
  search_products: "products",
  get_product_details: "products",
  create_draft_quote: "sales",
  request_send_quote: "sales",
  get_quote_delivery_status: "sales",
  validate_delivery_zone: "sales",
  preview_sales_order: "sales",
  create_sales_order: "sales",
  list_customer_orders: "sales",
  get_customer_order_status: "sales",
  list_customer_orders_for_cancellation: "sales",
  get_order_cancellation_eligibility: "sales",
  confirm_order_cancellation: "sales",
  restaurant_get_ordering_context: "restaurants",
  restaurant_list_branches: "restaurants",
  restaurant_select_branch: "restaurants",
  restaurant_browse_menu: "restaurants",
  restaurant_get_menu_item: "restaurants",
  restaurant_cart_add_item: "restaurants",
  restaurant_cart_update_item: "restaurants",
  restaurant_cart_remove_item: "restaurants",
  restaurant_cart_summary: "restaurants",
  restaurant_set_fulfillment: "restaurants",
  restaurant_set_guest_contact: "restaurants",
  restaurant_set_language: "restaurants",
  restaurant_confirm_order: "restaurants",
  restaurant_check_delivery_coverage: "restaurants",
  restaurant_get_order_status: "restaurants",
  restaurant_find_customer_orders: "restaurants",
  restaurant_cancel_order: "restaurants",
  restaurant_search_menu: "restaurants",
  restaurant_check_item_availability: "restaurants",
  restaurant_collect_location: "restaurants",
  restaurant_read_customer_profile: "restaurants",
  restaurant_resolve_fulfillment_branch: "restaurants",
  restaurant_present_order_summary: "restaurants",
  restaurant_read_payment_configuration: "restaurants",
  restaurant_create_payment_link: "restaurants",
  restaurant_send_payment_link: "restaurants",
  restaurant_read_payment_status: "restaurants",
};

export const CAPABILITY_GROUP_ORDER: readonly AiEmployeeCapabilityGroupId[] = [
  "customers",
  "bookings",
  "tickets",
  "sales",
  "products",
  "finance",
  "knowledge",
  "handoff",
  "automation",
  "restaurants",
];

const INBOUND_CHANNEL_TAG_RE = /^channel:(whatsapp|messenger|instagram|web_chat|email)$/i;

export function isWebhookFacingEmployee(tags: readonly string[]): boolean {
  return tags.some((tag) => INBOUND_CHANNEL_TAG_RE.test(tag.trim()));
}

export function resolveCapabilityGroup(toolKey: string): AiEmployeeCapabilityGroupId | null {
  return TOOL_CAPABILITY_GROUP[toolKey] ?? null;
}

const TICKET_TOOL_KEY_SET = new Set<string>(TICKET_TOOL_KEYS);

/**
 * Reverse lookup: tool → required commercial feature codes (fail-closed when null).
 * Always includes `ai_employee` when the tool is mapped.
 * Ticket tools require both `ticketing` and `ai_ticketing` (preserves existing dual gate).
 * Sales demo tools require `ai_employee` + (`bookings` OR `opportunities`) — see
 * {@link toolSatisfiesCommercialFeatures} / {@link evaluateCommercialToolAccess}.
 * Handoff tools (omnichannel catalog) require `ai_employee` + `omnichannel` at route time —
 * same codes used by {@link resolveEntitledToolKeys} for offer/scope unlock.
 *
 * Note: for demo tools this returns the primary listing (`bookings`) for discovery only.
 * Offer/route checks must use {@link toolSatisfiesCommercialFeatures} (OR with opportunities).
 */
export function resolveRequiredFeatureCodesForTool(
  toolKey: string,
): readonly AiEmployeeCapabilityFeatureCode[] | null {
  const key = toolKey.trim();
  if (!key) return null;

  if (TICKET_TOOL_KEY_SET.has(key)) {
    return ["ai_employee", "ticketing", "ai_ticketing"];
  }

  // Primary reverse-map listing stays bookings; OR unlock via opportunities is enforced
  // in toolSatisfiesCommercialFeatures / resolveEntitledToolKeys / evaluateCommercialToolAccess.
  if (isSalesDemoToolKey(key)) {
    return ["ai_employee", "bookings"];
  }

  const domainCodes: AiEmployeeCapabilityFeatureCode[] = [];
  let listedAnywhere = false;

  for (const [featureCode, tools] of Object.entries(FEATURE_TOOL_KEYS) as Array<
    [AiEmployeeCapabilityFeatureCode, readonly string[]]
  >) {
    if (featureCode === "ticketing" || featureCode === "ai_ticketing") continue;
    if (!tools.includes(key)) continue;
    listedAnywhere = true;
    if (featureCode !== "ai_employee") {
      domainCodes.push(featureCode);
    }
  }

  if (!listedAnywhere) return null;
  if (domainCodes.length === 0) return ["ai_employee"];
  return ["ai_employee", ...domainCodes];
}

/**
 * Whether a tool is commercially offerable given enabled feature codes.
 * Sales demos: ai_employee + (bookings OR opportunities). All other mapped tools: AND of
 * {@link resolveRequiredFeatureCodesForTool}.
 */
export function toolSatisfiesCommercialFeatures(
  toolKey: string,
  enabledFeatureCodes: ReadonlySet<string> | Iterable<string>,
): boolean {
  const enabled =
    enabledFeatureCodes instanceof Set
      ? enabledFeatureCodes
      : new Set([...enabledFeatureCodes].map((code) => String(code).trim()).filter(Boolean));

  if (!enabled.has("ai_employee")) return false;

  if (isSalesDemoToolKey(toolKey)) {
    return enabled.has("bookings") || enabled.has("opportunities");
  }

  const required = resolveRequiredFeatureCodesForTool(toolKey);
  if (!required) return false;
  return required.every((code) => enabled.has(code));
}

/**
 * Offer/scope consistency: assigned employee tools ∩ commercially entitled tools.
 * Ensures escalate_to_human is never offered when Omnichannel is not entitled.
 */
export function intersectAllowedToolKeysWithEntitlements(
  allowedToolKeys: readonly string[],
  enabledFeatureCodes: Iterable<string>,
): string[] {
  const entitled = resolveEntitledToolKeys(enabledFeatureCodes);
  return allowedToolKeys.filter((key) => entitled.has(key));
}

/**
 * Resolve which assigned tools remain offerable after live commercial entitlement checks.
 * Fail-closed: feature lookup errors treat the feature as disabled.
 */
export async function resolveEntitledAssignedToolKeys(input: {
  companyId: string;
  assignedToolKeys: readonly string[];
  isFeatureEnabled: (companyId: string, featureCode: string) => Promise<boolean>;
}): Promise<string[]> {
  const companyId = input.companyId.trim();
  if (!companyId) return [];

  const codesNeeded = new Set<string>();
  for (const toolKey of input.assignedToolKeys) {
    const required = resolveRequiredFeatureCodesForTool(toolKey);
    if (!required) continue;
    for (const code of required) codesNeeded.add(code);
    // Demo tools also unlock via opportunities — probe that code even though
    // resolveRequiredFeatureCodesForTool lists bookings as the primary reverse map.
    if (isSalesDemoToolKey(toolKey)) {
      codesNeeded.add("opportunities");
    }
  }

  const enabled: string[] = [];
  for (const featureCode of codesNeeded) {
    let ok = false;
    try {
      ok = await input.isFeatureEnabled(companyId, featureCode);
    } catch {
      ok = false;
    }
    if (ok) enabled.push(featureCode);
  }

  return intersectAllowedToolKeysWithEntitlements(input.assignedToolKeys, enabled);
}

/** True when the tool appears in the canonical Phase 1 feature → tool mapping. */
export function isToolMappedInCapabilityCatalog(toolKey: string): boolean {
  return resolveRequiredFeatureCodesForTool(toolKey) != null;
}

/** Soft template defaults (not a permission boundary). Intersect with available tools before apply. */
export const PROMPT_TEMPLATE_DEFAULT_TOOL_KEYS: Readonly<Record<string, readonly string[]>> = {
  support: ["search_customer", "search_ticket", "create_ticket", "knowledge_search", "add_ticket_comment"],
  sales: [
    "search_customer",
    "create_customer",
    "create_lead",
    "search_lead",
    "qualify_lead",
    "suggest_next_action",
    "search_products",
    "get_product_details",
    "create_draft_quote",
    "request_send_quote",
    "get_quote_delivery_status",
    "validate_delivery_zone",
    "preview_sales_order",
    "create_sales_order",
    "list_customer_orders",
    "get_customer_order_status",
    ...SALES_DEMO_TOOL_KEYS,
    "escalate_to_human",
    "knowledge_search",
  ],
  receptionist: ["search_customer", "search_availability", "create_booking", "create_customer"],
  operations: ["search_customer", "search_availability", "create_booking", "search_ticket", "knowledge_search"],
};

export function intersectToolKeysWithAvailable(
  desiredKeys: readonly string[],
  availableKeys: readonly string[],
): string[] {
  const available = new Set(availableKeys);
  return desiredKeys.filter((key) => available.has(key));
}

function featureIsEnabled(
  enabledFeatureCodes: ReadonlySet<string>,
  code: AiEmployeeCapabilityFeatureCode,
): boolean {
  return enabledFeatureCodes.has(code);
}

/**
 * Tools unlocked by the company's commercial features.
 * Ticketing requires both `ticketing` and `ai_ticketing` (matches existing port gates).
 */
export function resolveEntitledToolKeys(enabledFeatureCodes: Iterable<string>): Set<string> {
  const enabled = enabledFeatureCodes instanceof Set
    ? enabledFeatureCodes
    : new Set([...enabledFeatureCodes].map((code) => code.trim()).filter(Boolean));

  const entitled = new Set<string>();

  if (!featureIsEnabled(enabled, "ai_employee")) {
    return entitled;
  }

  const addAll = (keys: readonly string[]) => {
    for (const key of keys) entitled.add(key);
  };

  if (featureIsEnabled(enabled, "customers")) addAll(FEATURE_TOOL_KEYS.customers);
  if (featureIsEnabled(enabled, "bookings")) addAll(FEATURE_TOOL_KEYS.bookings);
  if (featureIsEnabled(enabled, "leads")) addAll(FEATURE_TOOL_KEYS.leads);
  if (featureIsEnabled(enabled, "finance")) addAll(FEATURE_TOOL_KEYS.finance);
  if (featureIsEnabled(enabled, "omnichannel")) addAll(FEATURE_TOOL_KEYS.omnichannel);
  if (featureIsEnabled(enabled, "workflow_automation")) addAll(FEATURE_TOOL_KEYS.workflow_automation);
  if (featureIsEnabled(enabled, "opportunities")) {
    addAll(FEATURE_TOOL_KEYS.opportunities);
    // Sales demos unlock with opportunities even when bookings SKU is off.
    addAll(SALES_DEMO_TOOL_KEYS);
  }
  if (featureIsEnabled(enabled, "restaurants")) addAll(FEATURE_TOOL_KEYS.restaurants);
  if (featureIsEnabled(enabled, "ai_employee")) addAll(FEATURE_TOOL_KEYS.ai_employee);

  if (featureIsEnabled(enabled, "ticketing") && featureIsEnabled(enabled, "ai_ticketing")) {
    addAll(FEATURE_TOOL_KEYS.ticketing);
  }

  return entitled;
}

export type CatalogToolOption = {
  key: string;
  displayName: string;
  category: string;
  description?: string | null;
};

export type ResolveAvailableEmployeeToolsInput = {
  enabledFeatureCodes: Iterable<string>;
  catalogTools: readonly CatalogToolOption[];
  /** When true, hide webhook stubs + unwired lead tools. */
  webhookFacing: boolean;
};

export type AvailableEmployeeTool = CatalogToolOption & {
  capabilityGroup: AiEmployeeCapabilityGroupId;
};

/**
 * availableTools = entitledFeatures ∩ catalog ∩ surface-ready
 */
export function resolveAvailableEmployeeTools(
  input: ResolveAvailableEmployeeToolsInput,
): AvailableEmployeeTool[] {
  const entitled = resolveEntitledToolKeys(input.enabledFeatureCodes);
  const surfaceBlocked = new Set<string>(
    input.webhookFacing
      ? [...WEBHOOK_STUB_TOOL_KEYS, ...WEBHOOK_UNWIRED_TOOL_KEYS]
      : [],
  );

  const result: AvailableEmployeeTool[] = [];
  const seenKeys = new Set<string>();
  for (const tool of input.catalogTools) {
    const key = tool.key.trim();
    if (!key || seenKeys.has(key)) continue;
    if (!entitled.has(key)) continue;
    if (surfaceBlocked.has(key)) continue;
    const capabilityGroup = resolveCapabilityGroup(key);
    if (!capabilityGroup) continue;
    seenKeys.add(key);
    result.push({
      key,
      displayName: tool.displayName,
      category: tool.category,
      description: tool.description ?? null,
      capabilityGroup,
    });
  }

  return result.sort((a, b) => {
    const gi = CAPABILITY_GROUP_ORDER.indexOf(a.capabilityGroup);
    const gj = CAPABILITY_GROUP_ORDER.indexOf(b.capabilityGroup);
    if (gi !== gj) return gi - gj;
    return a.key.localeCompare(b.key);
  });
}

export function groupAvailableToolsByCapability(
  tools: readonly AvailableEmployeeTool[],
): Array<{ group: AiEmployeeCapabilityGroupId; tools: AvailableEmployeeTool[] }> {
  const map = new Map<AiEmployeeCapabilityGroupId, AvailableEmployeeTool[]>();
  for (const tool of tools) {
    const list = map.get(tool.capabilityGroup) ?? [];
    list.push(tool);
    map.set(tool.capabilityGroup, list);
  }
  return CAPABILITY_GROUP_ORDER.filter((group) => map.has(group)).map((group) => ({
    group,
    tools: map.get(group)!,
  }));
}

const LEGACY_KNOWLEDGE_TOOL_KEYS = new Set(["knowledge_lookup", "faq"]);

/**
 * Mock knowledge tools do not read company sources. Fold them into knowledge_search,
 * which retrieves the linked knowledge base (including FAQ sources).
 */
export function upgradeLegacyKnowledgeToolKeys(keys: readonly string[]): string[] {
  const next: string[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    const mapped = LEGACY_KNOWLEDGE_TOOL_KEYS.has(key) ? "knowledge_search" : key;
    if (seen.has(mapped)) continue;
    seen.add(mapped);
    next.push(mapped);
  }
  return next;
}

export function splitAssignedToolKeys(
  allowedToolKeys: readonly string[],
  availableToolKeys: readonly string[],
): { availableSelected: string[]; unavailableAssigned: string[] } {
  const available = new Set(availableToolKeys);
  const availableSelected: string[] = [];
  const unavailableAssigned: string[] = [];
  for (const key of allowedToolKeys) {
    if (available.has(key)) availableSelected.push(key);
    else unavailableAssigned.push(key);
  }
  return { availableSelected, unavailableAssigned };
}

export function selectAllAvailableToolKeys(
  allowedToolKeys: readonly string[],
  availableToolKeys: readonly string[],
): string[] {
  const { unavailableAssigned } = splitAssignedToolKeys(allowedToolKeys, availableToolKeys);
  return [...new Set([...unavailableAssigned, ...availableToolKeys])];
}

/** Clears currently available selections; preserves historically assigned unavailable keys. */
export function clearAvailableToolKeys(
  allowedToolKeys: readonly string[],
  availableToolKeys: readonly string[],
): string[] {
  const { unavailableAssigned } = splitAssignedToolKeys(allowedToolKeys, availableToolKeys);
  return [...unavailableAssigned];
}

export function toggleAvailableToolKey(
  allowedToolKeys: readonly string[],
  availableToolKeys: readonly string[],
  toolKey: string,
  enabled: boolean,
): string[] {
  const available = new Set(availableToolKeys);
  if (!available.has(toolKey)) {
    return [...allowedToolKeys];
  }
  const { unavailableAssigned, availableSelected } = splitAssignedToolKeys(
    allowedToolKeys,
    availableToolKeys,
  );
  const nextAvailable = enabled
    ? [...new Set([...availableSelected, toolKey])]
    : availableSelected.filter((key) => key !== toolKey);
  return [...unavailableAssigned, ...nextAvailable];
}
