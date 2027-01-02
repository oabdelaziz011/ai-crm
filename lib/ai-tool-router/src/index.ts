import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseConversationReader } from "./ports/supabase-conversation-reader.js";
import {
  createSupabaseToolDefinitionRepository,
  createSupabaseToolExecutionRepository,
} from "./repositories/supabase-tool-repositories.js";
import { ToolExecutionService } from "./services/tool-execution-service.js";
import { ToolRegistryService } from "./services/tool-registry-service.js";
import { ToolRouterService } from "./services/tool-router-service.js";
import {
  createToolHandlerRegistryFromOptions,
  listRegisteredToolHandlerKeys,
  type CreateToolRouterServicesOptions,
} from "./tool-handler-registry.js";

export type ToolRouterServices = {
  registry: ToolRegistryService;
  executions: ToolExecutionService;
  router: ToolRouterService;
};

export { listRegisteredToolHandlerKeys, type CreateToolRouterServicesOptions };

export function createToolRouterServices(
  client: SupabaseClient,
  options?: CreateToolRouterServicesOptions,
): ToolRouterServices {
  const definitionRepository = createSupabaseToolDefinitionRepository(client);
  const executionRepository = createSupabaseToolExecutionRepository(client);
  const conversationReader = createSupabaseConversationReader(client);
  const handlers = createToolHandlerRegistryFromOptions(options);

  return {
    registry: new ToolRegistryService(definitionRepository),
    executions: new ToolExecutionService(executionRepository),
    router: new ToolRouterService(
      definitionRepository,
      executionRepository,
      conversationReader,
      handlers,
    ),
  };
}

export * from "./constants.js";
export * from "./errors.js";
export * from "./types.js";
export * from "./tools/tool-contract.js";
export * from "./tools/builtin-tools.js";
export * from "./ports/conversation-reader.js";
export * from "./ports/supabase-conversation-reader.js";
export * from "./repositories/tool-repositories.js";
export * from "./repositories/supabase-tool-repositories.js";
export * from "./services/tool-registry-service.js";
export * from "./services/tool-execution-service.js";
export * from "./services/tool-router-service.js";
export * from "./tools/create-customer-tool.js";
export * from "./tools/customer-service-port.js";
export * from "./tools/crm-agent-ports.js";
export * from "./tools/crm-agent-tools.js";
export * from "./utils/tool-logger.js";
export * from "./runtime-tool-port.js";
export * from "./llm-tool-catalog.js";
export * from "./adapters/supabase-crm-agent-tool-ports.js";
export * from "./adapters/scheduling-tool-ports.js";
export * from "./tools/scheduling-agent-ports.js";
export * from "./tools/scheduling-agent-tools.js";
export * from "./tools/sales-demo-scheduling-tools.js";
export * from "./tools/ticket-agent-ports.js";
export * from "./tools/ticket-agent-tools.js";
export * from "./tools/ticket-tool-definitions.js";
export * from "./tools/ticket-update-field-normalizer.js";
export * from "./utils/customer-phone-normalization.js";
export * from "./utils/explicit-purchase.js";
export * from "./utils/phone-identity-resolver.js";
export * from "./utils/customer-phone-identity-dual-write.js";
export * from "./utils/customer-phone-search.js";
export * from "./utils/phone-country-options.js";
export * from "./utils/import-phone-identity.js";
export * from "./utils/resolve-trusted-channel-customer.js";
export * from "./utils/resolve-or-create-inbound-customer.js";
export * from "./utils/whatsapp-trusted-identity-overrides.js";
export * from "./utils/scheduling-customer-display.js";
export * from "./utils/supabase-embedded-row.js";
export * from "./adapters/supabase-ticket-agent-tool-ports.js";
export * from "./tools/lead-agent-ports.js";
export * from "./tools/lead-agent-tools.js";
export * from "./tools/lead-tool-definitions.js";
export * from "./adapters/supabase-lead-agent-tool-ports.js";
export * from "./tools/handoff-agent-ports.js";
export * from "./tools/handoff-agent-tools.js";
export * from "./adapters/supabase-handoff-agent-tool-ports.js";
export * from "./tools/workflow-transfer-tools.js";
export * from "./adapters/workflow-transfer-tool-ports.js";
export * from "./tools/product-tool-definitions.js";
export * from "./tools/product-agent-ports.js";
export * from "./tools/catalog-search-language.js";
export * from "./tools/arabic-dialect-lexicon.js";
export * from "./tools/product-alias-search-flag.js";
export * from "./tools/product-agent-tools.js";
export * from "./tools/product-recommendation.js";
export * from "./tools/product-advisor-policy.js";
export * from "./tools/quote-tool-definitions.js";
export * from "./tools/quote-agent-ports.js";
export * from "./tools/quote-draft-from-interest.js";
export * from "./tools/quote-delivery-status.js";
export * from "./tools/quote-send-request.js";
export * from "./tools/quote-agent-tools.js";
export * from "./tools/lead-merge-identity.js";
export * from "./adapters/supabase-product-agent-tool-ports.js";
export * from "./adapters/supabase-quote-agent-ports.js";
export * from "./tools/sales-order-tool-definitions.js";
export * from "./tools/sales-order-ports.js";
export * from "./tools/create-sales-order-from-conversation.js";
export * from "./tools/sales-order-agent-tools.js";
export * from "./tools/order-cancellation-policy.js";
export * from "./tools/order-cancellation-from-conversation.js";
export * from "./tools/cancellation-notification-helper.js";
export * from "./adapters/supabase-sales-order-ports.js";
export * from "./tools/restaurant-order-tool-definitions.js";
export * from "./tools/restaurant-order-ports.js";
export * from "./tools/restaurant-order-from-conversation.js";
export * from "./tools/restaurant-hours.js";
export * from "./tools/restaurant-menu-images.js";
export * from "./tools/restaurant-customer-intent.js";
export * from "./tools/restaurant-menu-presentation.js";
export * from "./tools/restaurant-menu-selection.js";
export * from "./tools/restaurant-address-geocode.js";
export * from "./tools/restaurant-published-menu-images.js";
export * from "./tools/restaurant-order-agent-tools.js";
export * from "./adapters/supabase-restaurant-order-tool-ports.js";
export {
  bridgeCreateDemoBooking,
  bridgeFindNextDemo,
  bridgeListDemoTypes,
  bridgeSearchDemoAvailability,
  productDemoClockInCairo,
  type ProductDemoToolBridge,
} from "./adapters/product-demo-tool-bridge.js";
