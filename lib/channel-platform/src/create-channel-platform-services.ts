import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChannelAdapterPort } from "./ports/channel-adapter-port.js";
import { createChannelAdapterRegistry } from "./adapters/channel-adapter-registry.js";
import { createStubWebChatAdapter } from "./adapters/stub-web-chat-adapter.js";
import { createWhatsAppCloudAdapter } from "./adapters/whatsapp/whatsapp-cloud-adapter.js";
import { createEvolutionAwareWhatsAppAdapter } from "./adapters/whatsapp/evolution-aware-whatsapp-adapter.js";
import type { EvolutionOutboundCredentials } from "./adapters/whatsapp/evolution-aware-whatsapp-adapter.js";
import { createInstagramCloudAdapter } from "./adapters/instagram/instagram-cloud-adapter.js";
import { createMessengerCloudAdapter } from "./adapters/messenger/messenger-cloud-adapter.js";
import { createTwilioSmsAdapter } from "./adapters/sms/twilio-sms-adapter.js";
import { ChannelDispatcher } from "./dispatcher/channel-dispatcher.js";
import { ChannelSessionEngine } from "./engines/channel-session-engine.js";
import { DeliveryTrackingEngine } from "./engines/delivery-tracking-engine.js";
import { DeliveryStatusPipeline } from "./pipelines/delivery-status-pipeline.js";
import { InboundMessagePipeline } from "./pipelines/inbound-message-pipeline.js";
import { OutboundMessagePipeline } from "./pipelines/outbound-message-pipeline.js";
import type { ChannelPlatformPorts } from "./ports/channel-platform-ports.js";
import type { ChannelWorkflowResolver } from "./services/channel-workflow-resolver.js";
import { NoopChannelTelemetryPort, type ChannelTelemetryPort } from "./ports/telemetry-port.js";
import type { EmailRoutingClassifierPort, EmailRoutingEnginePort } from "./ports/email-routing-classifier-port.js";
import type { CampaignDeliveryReconcilePort } from "./ports/campaign-delivery-reconcile-port.js";
import { createSupabaseWhatsAppConversationTurnLock } from "./services/whatsapp-conversation-turn-lock.js";
import { ChannelRouter } from "./router/channel-router.js";
import {
  createSupabaseChannelDeliveryEventRepository,
  createSupabaseChannelInboundEventRepository,
  createSupabaseChannelSessionRepository,
} from "./repositories/supabase-channel-repositories.js";

export type WhatsAppDirectOutboundBypassOptions =
  import("./adapters/whatsapp/whatsapp-direct-outbound-bypass.js").WhatsAppDirectOutboundBypassOptions;

export type ChannelPlatformServicesOptions = {
  ports: ChannelPlatformPorts;
  adapters?: ChannelAdapterPort[];
  /** When true, only registers the web_chat stub adapter (browser-safe outbound). */
  browserSafeOutbound?: boolean;
  registerEmailAdapter?: () => ChannelAdapterPort;
  telemetry?: ChannelTelemetryPort;
  whatsAppFetchFn?: typeof fetch;
  whatsAppCredentialsLoader?: import("./adapters/whatsapp/whatsapp-canonical-credentials.js").WhatsAppCredentialsLoader;
  whatsAppCredentialLifecycle?: import("./adapters/whatsapp/whatsapp-credential-lifecycle.js").WhatsAppCredentialLifecyclePort;
  whatsAppOutboundDiagnostic?: (detail: Record<string, unknown>) => void;
  whatsAppDirectOutboundBypass?: WhatsAppDirectOutboundBypassOptions;
  /** When set, WhatsApp outbound routes to Evolution API if that provider is active. */
  resolveWhatsAppActiveProvider?: (
    companyId: string,
  ) => Promise<"meta_cloud" | "evolution_api" | "none">;
  resolveEvolutionWhatsAppCredentials?: (
    companyId: string,
  ) => Promise<EvolutionOutboundCredentials | null>;
  instagramFetchFn?: typeof fetch;
  instagramCredentialsLoader?: import("./adapters/instagram/instagram-canonical-credentials.js").InstagramCredentialsLoader;
  instagramOutboundDiagnostic?: (detail: Record<string, unknown>) => void;
  messengerFetchFn?: typeof fetch;
  messengerCredentialsLoader?: import("./adapters/messenger/messenger-canonical-credentials.js").MessengerCredentialsLoader;
  messengerOutboundDiagnostic?: (detail: Record<string, unknown>) => void;
  smsFetchFn?: typeof fetch;
  smsCredentialsLoader?: import("./adapters/sms/twilio-sms-canonical-credentials.js").SmsCredentialsLoader;
  smsOutboundDiagnostic?: (detail: Record<string, unknown>) => void;
  smsStatusCallbackUrlResolver?: (companyChannelId: string) => string | null;
  emailCredentialsLoader?: import("./adapters/email/email-canonical-credentials.js").EmailCredentialsLoader;
  emailOutboundDiagnostic?: (detail: Record<string, unknown>) => void;
  workflowResolver?: ChannelWorkflowResolver;
  /** Inbound email-only AI Email Routing classifier (Sprint 3). */
  emailRoutingClassifier?: EmailRoutingClassifierPort;
  /** Inbound email-only AI Email Routing engine (Sprint 4). */
  emailRoutingEngine?: EmailRoutingEnginePort;
  /**
   * Optional: campaign WhatsApp delivery / quoted-reply reconciliation
   * (marketing_campaign_recipients). Does not create conversations.
   */
  campaignDeliveryReconciler?: CampaignDeliveryReconcilePort;
  /**
   * Client used only for the WhatsApp conversation-turn lease RPCs.
   * Those functions are granted to service_role. Defaults to `client`.
   */
  conversationTurnLockClient?: SupabaseClient;
};

export type ChannelPlatformServices = {
  router: ChannelRouter;
  dispatcher: ChannelDispatcher;
  inboundPipeline: InboundMessagePipeline;
  outboundPipeline: OutboundMessagePipeline;
  deliveryStatusPipeline: DeliveryStatusPipeline;
};

export function createChannelPlatformServices(
  client: SupabaseClient,
  options: ChannelPlatformServicesOptions,
): ChannelPlatformServices {
  const sessionRepository = createSupabaseChannelSessionRepository(client);
  const inboundRepository = createSupabaseChannelInboundEventRepository(client);
  const deliveryRepository = createSupabaseChannelDeliveryEventRepository(client);

  const adapters: ChannelAdapterPort[] = options.browserSafeOutbound
    ? [createStubWebChatAdapter()]
    : [
        createStubWebChatAdapter(),
        (() => {
          const meta = createWhatsAppCloudAdapter({
            fetchFn: options.whatsAppFetchFn,
            credentialsLoader: options.whatsAppCredentialsLoader,
            credentialLifecycle: options.whatsAppCredentialLifecycle,
            onOutboundDiagnostic: options.whatsAppOutboundDiagnostic,
          });
          if (options.resolveWhatsAppActiveProvider && options.resolveEvolutionWhatsAppCredentials) {
            return createEvolutionAwareWhatsAppAdapter({
              meta,
              resolveActiveProvider: options.resolveWhatsAppActiveProvider,
              resolveEvolutionCredentials: options.resolveEvolutionWhatsAppCredentials,
              fetchFn: options.whatsAppFetchFn,
            });
          }
          return meta;
        })(),
        createInstagramCloudAdapter({
          fetchFn: options.instagramFetchFn,
          credentialsLoader: options.instagramCredentialsLoader,
          onOutboundDiagnostic: options.instagramOutboundDiagnostic,
        }),
        createMessengerCloudAdapter({
          fetchFn: options.messengerFetchFn,
          credentialsLoader: options.messengerCredentialsLoader,
          onOutboundDiagnostic: options.messengerOutboundDiagnostic,
        }),
        createTwilioSmsAdapter({
          fetchFn: options.smsFetchFn,
          credentialsLoader: options.smsCredentialsLoader,
          onOutboundDiagnostic: options.smsOutboundDiagnostic,
          resolveStatusCallbackUrl: options.smsStatusCallbackUrlResolver,
        }),
      ];

  if (options.registerEmailAdapter) {
    adapters.push(options.registerEmailAdapter());
  }

  if (options.adapters?.length) {
    adapters.push(...options.adapters);
  }

  const adapterRegistry = createChannelAdapterRegistry(adapters);

  const telemetry = options.telemetry ?? new NoopChannelTelemetryPort();
  const sessionEngine = new ChannelSessionEngine(sessionRepository, options.ports);
  const deliveryEngine = new DeliveryTrackingEngine(deliveryRepository);

  const outboundPipeline = new OutboundMessagePipeline(
    options.ports,
    adapterRegistry,
    deliveryEngine,
    sessionRepository,
  );

  const dispatcher = new ChannelDispatcher(outboundPipeline, telemetry);
  const deliveryStatusPipeline = new DeliveryStatusPipeline(
    deliveryEngine,
    deliveryRepository,
    options.ports.conversation.confirmOutgoingDelivery
      ? (input) => options.ports.conversation.confirmOutgoingDelivery!(input)
      : undefined,
  );

  const inboundPipeline = new InboundMessagePipeline(
    options.ports,
    adapterRegistry,
    sessionEngine,
    dispatcher,
    inboundRepository,
    sessionRepository,
    options.workflowResolver,
    options.whatsAppDirectOutboundBypass,
    options.emailRoutingClassifier,
    options.emailRoutingEngine,
    options.campaignDeliveryReconciler,
    createSupabaseWhatsAppConversationTurnLock(options.conversationTurnLockClient ?? client),
  );

  const router = new ChannelRouter(
    inboundPipeline,
    deliveryStatusPipeline,
    adapterRegistry,
    options.ports,
    telemetry,
    options.campaignDeliveryReconciler,
  );

  return { router, dispatcher, inboundPipeline, outboundPipeline, deliveryStatusPipeline };
}
