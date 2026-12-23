import type { SupabaseClient } from "@supabase/supabase-js";
import {
  createToolRouterServices,
  createRuntimeToolPort,
  createSupabaseCrmAgentToolPorts,
  createHandoffAgentToolPorts,
  createLeadAgentToolPortsFromPlatform,
  createTicketAgentToolPortsFromPlatform,
  type CreateToolRouterServicesOptions,
  type CrmKnowledgeRetriever,
  type ToolRouterServices,
} from "@workspace/ai-tool-router";
import type { RuntimeToolPort } from "@workspace/ai-execution-engine";
import { resolveCompanyActorUserId } from "@workspace/automation-platform";
import {
  createSupabaseTicketAuditPort,
  createTicketPlatformServices,
} from "@workspace/ticket-platform";
import { createLoginAppLeadPlatformServices } from "@login-app/lib/lead-platform/lead-platform-factory.js";
import { createWebhookToolCustomerServicePort } from "./webhook-tool-customer-service-port.js";
import { createWebhookHandoffPlatformForTools } from "./create-webhook-handoff-platform.js";
import { createWebhookSchedulingToolPorts } from "./webhook-scheduling-tool-ports.js";
import type { WorkflowTransferToolPorts } from "@workspace/ai-tool-router";
import { createWebhookProductAgentPorts } from "./webhook-product-agent-ports.js";
import { createWebhookQuoteAgentPorts } from "./webhook-quote-agent-ports.js";
import { createWebhookSalesOrderPorts } from "./webhook-sales-order-ports.js";
import { createWebhookRestaurantOrderPorts } from "./webhook-restaurant-order-ports.js";

export type WebhookToolRouterIntegrations = {
  toolRouterServices: ToolRouterServices;
  tools: RuntimeToolPort;
  createOptions: CreateToolRouterServicesOptions;
};

export function createWebhookToolRouterIntegrations(
  client: SupabaseClient,
  extras?: {
    workflowTransferPorts?: WorkflowTransferToolPorts;
    /** Phase 5K.1 — RAG via KnowledgeRuntimeProvider; required for real knowledge_search. */
    retrieveKnowledge?: CrmKnowledgeRetriever;
  },
): WebhookToolRouterIntegrations {
  const customerService = createWebhookToolCustomerServicePort(client);
  const crmAgentPorts = createSupabaseCrmAgentToolPorts(client, {
    resolveActorUserIdForCompany: (companyId) => resolveCompanyActorUserId(client, companyId),
    retrieveKnowledge: extras?.retrieveKnowledge,
  });
  const schedulingToolPorts = createWebhookSchedulingToolPorts(client);
  // Use service-role ticket platform only. Do NOT use login-app event/notification bridges here —
  // those default to the browser publishable Supabase client and fail with
  // "permission denied for function current_company_id" after the ticket row is already inserted.
  const ticketAgentPorts = createTicketAgentToolPortsFromPlatform(
    createTicketPlatformServices(client, {
      audit: createSupabaseTicketAuditPort(client),
      assignmentGovernance: false,
    }),
  );
  const handoffAgentPorts = createHandoffAgentToolPorts(client, {
    platform: createWebhookHandoffPlatformForTools(client),
    resolveActorUserIdForCompany: (companyId) => resolveCompanyActorUserId(client, companyId),
  });
  const baseLeadAgentPorts = createLeadAgentToolPortsFromPlatform(
    createLoginAppLeadPlatformServices(client, { assignmentGovernance: false }),
  );
  const leadAgentPorts = {
    ...baseLeadAgentPorts,
    // qualifyLead: no wrapper — follow-up + product-interest promotion are owned by
    // createSalesFollowUpAwareLeadEventPublisher on lead_qualified.
    async convertLead(input: Parameters<typeof baseLeadAgentPorts.convertLead>[0]) {
      const result = await baseLeadAgentPorts.convertLead(input);
      void import("../services/sales-follow-up-schedule-on-qualify.js")
        .then(({ cancelSalesFollowUpAfterLeadStop }) =>
          cancelSalesFollowUpAfterLeadStop(client, {
            companyId: input.companyId,
            leadId: input.leadId,
            reason: "converted",
          }),
        )
        .catch(() => undefined);
      return result;
    },
  };
  const createOptions: CreateToolRouterServicesOptions = {
    customerService,
    crmAgentPorts,
    schedulingToolPorts,
    ticketAgentPorts,
    handoffAgentPorts,
    leadAgentPorts,
    productAgentPorts: createWebhookProductAgentPorts(client),
    quoteAgentPorts: createWebhookQuoteAgentPorts(client),
    salesOrderPorts: createWebhookSalesOrderPorts(client, customerService),
    restaurantOrderPorts: createWebhookRestaurantOrderPorts(client),
    ...(extras?.workflowTransferPorts
      ? { workflowTransferPorts: extras.workflowTransferPorts }
      : {}),
  };
  const toolRouterServices = createToolRouterServices(client, createOptions);

  return {
    toolRouterServices,
    tools: createRuntimeToolPort(toolRouterServices, createOptions),
    createOptions,
  };
}
