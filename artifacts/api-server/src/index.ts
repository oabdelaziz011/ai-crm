import app from "./app";
import { logger } from "./lib/logger";
import { initOpenTelemetry } from "@workspace/platform-observability";
import { loadPlatformEnv } from "./config/env.js";

const env = loadPlatformEnv();
initOpenTelemetry(env.otelEndpoint);

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

let lifecycleWorker: { stop: () => void } | null = null;
let sessionIdleTimeoutWorker: { stop: () => void } | null = null;
let emailInboundPollWorker: { stop: () => void } | null = null;
let salesFollowUpWorker: { stop: () => Promise<void> | void } | null = null;
let whatsAppReplyRecoveryWorker: { stop: () => void } | null = null;
let appointmentReminderWorker: { stop: () => void } | null = null;
let whatsAppTemplateSyncWorker: { stop: () => void } | null = null;
let restaurantDeliveryDispatchWorker: { stop: () => void } | null = null;
let restaurantCrmAttachRetryWorker: { stop: () => void } | null = null;
let restaurantOrderNotificationWorker: { stop: () => void } | null = null;
let restaurantDriverNotificationWorker: { stop: () => void } | null = null;
let restaurantNotificationTemplateWorker: { stop: () => void } | null = null;

const listenHost = "127.0.0.1";
const server = listenHost
  ? app.listen(port, listenHost, onListen)
  : app.listen(port, onListen);

function onListen(err: Error | undefined) {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port, nodeEnv: env.nodeEnv }, "Server listening");
  if (process.env.VALUEOR_MEMORY_PROBE === "1") {
    const sampleMemory = () => {
      const usage = process.memoryUsage();
      logger.info(
        {
          rss: usage.rss,
          heapUsed: usage.heapUsed,
          heapTotal: usage.heapTotal,
          external: usage.external,
          arrayBuffers: usage.arrayBuffers,
        },
        "memory.sample",
      );
    };
    sampleMemory();
    const timer = setInterval(sampleMemory, 2000);
    timer.unref();
  }

  // Warm webhook platform once at boot so the first inbound WhatsApp message
  // does not pay full singleton construction latency.
  void import("./platform/create-webhook-platform.js")
    .then(({ getWebhookPlatform }) => {
      getWebhookPlatform();
      logger.info("Webhook platform warmed");
    })
    .catch((warmErr) => {
      logger.warn({ err: warmErr }, "Webhook platform warm failed");
    });

  // Phase 7.8: optional subscription lifecycle worker (no payment fabrication).
  void import("./services/subscription-lifecycle-worker.js")
    .then(({ startSubscriptionLifecycleWorker }) => {
      lifecycleWorker = startSubscriptionLifecycleWorker();
    })
    .catch((workerErr) => {
      logger.warn({ err: workerErr }, "Billing lifecycle worker failed to start");
    });

  // Proactive WhatsApp idle warning (50%) + session end (100%) from AI Assistant timeout.
  void import("./services/session-idle-timeout-worker.js")
    .then(({ startSessionIdleTimeoutWorker }) => {
      sessionIdleTimeoutWorker = startSessionIdleTimeoutWorker();
    })
    .catch((workerErr) => {
      logger.warn({ err: workerErr }, "Session idle timeout worker failed to start");
    });

  // Universal email inbound poll (IMAP + Microsoft Graph) — non-overlapping ticks.
  void import("./services/email-inbound-poll-worker.js")
    .then(({ startEmailInboundPollWorker }) => {
      emailInboundPollWorker = startEmailInboundPollWorker();
    })
    .catch((workerErr) => {
      logger.warn({ err: workerErr }, "Email inbound poll worker failed to start");
    });

  // Sales follow-up due jobs — disabled unless SALES_FOLLOW_UP_WORKER_ENABLED=true.
  // Provider send stays off unless SALES_FOLLOW_UP_WORKER_ALLOW_SEND=true.
  void import("./services/sales-follow-up-worker.js")
    .then(({ startSalesFollowUpWorker }) => {
      salesFollowUpWorker = startSalesFollowUpWorker();
    })
    .catch((workerErr) => {
      logger.warn({ err: workerErr }, "Sales follow-up worker failed to start");
    });

  // Confirm-only repair for stuck WhatsApp replies. Off unless WHATSAPP_REPLY_RECOVERY_WORKER_ENABLED=true.
  // The tick never calls a provider.
  void import("./services/whatsapp-reply-recovery-worker.js")
    .then(({ startWhatsAppReplyRecoveryFromPlatform }) => {
      whatsAppReplyRecoveryWorker = startWhatsAppReplyRecoveryFromPlatform();
    })
    .catch((workerErr) => {
      logger.warn({ err: workerErr }, "WhatsApp reply recovery worker failed to start");
    });

  // Appointment reminders. Scheduling can run; provider send stays off unless APPOINTMENT_REMINDER_ALLOW_SEND=true.
  void import("./services/appointment-reminder-worker.js")
    .then(({ startAppointmentReminderWorker }) => {
      appointmentReminderWorker = startAppointmentReminderWorker();
    })
    .catch((workerErr) => {
      logger.warn({ err: workerErr }, "Appointment reminder worker failed to start");
    });

  // Status-only Meta template sync. This worker never submits templates and never sends messages.
  void import("./services/whatsapp-templates/whatsapp-template-sync-worker.js")
    .then(({ startWhatsAppTemplateSyncWorker }) => {
      whatsAppTemplateSyncWorker = startWhatsAppTemplateSyncWorker();
    })
    .catch((workerErr) => {
      logger.warn({ err: workerErr }, "WhatsApp template sync worker failed to start");
    });

  // Waiting-time dispatch for restaurant delivery trips. Runs with the dashboard closed.
  void import("./services/restaurant-worker-schema-gate.js")
    .then(async ({ restaurantWorkerSchemaReady }) => {
      if (!(await restaurantWorkerSchemaReady("delivery-dispatch"))) {
        logger.warn("Restaurant delivery dispatch worker skipped until migration 561 is present");
        return;
      }
      const { startRestaurantDeliveryDispatchWorker } = await import("./services/restaurant-delivery-dispatch-worker.js");
      restaurantDeliveryDispatchWorker = startRestaurantDeliveryDispatchWorker();
    })
    .catch((workerErr) => {
      logger.warn({ err: workerErr }, "Restaurant delivery dispatch worker failed to start");
    });

  // Retry website CRM attachment without blocking checkout.
  void import("./services/restaurant-worker-schema-gate.js")
    .then(async ({ restaurantWorkerSchemaReady }) => {
      if (!(await restaurantWorkerSchemaReady("crm-attach-retry"))) {
        logger.warn("Restaurant CRM attach retry worker skipped until migration 581 is present");
        return;
      }
      const { startRestaurantCrmAttachRetryWorker } = await import("./services/restaurant-crm-attach-retry-worker.js");
      restaurantCrmAttachRetryWorker = startRestaurantCrmAttachRetryWorker();
    })
    .catch((workerErr) => {
      logger.warn({ err: workerErr }, "Restaurant CRM attach retry worker failed to start");
    });

  void import("./services/restaurant-worker-schema-gate.js")
    .then(async ({ restaurantWorkerSchemaReady }) => {
      if (!(await restaurantWorkerSchemaReady("order-notification"))) {
        logger.warn("Restaurant order notification worker skipped until migrations 584-585 are present");
        return;
      }
      const { startRestaurantOrderNotificationWorker } = await import("./services/restaurant-order-notifications/restaurant-order-notification-worker.js");
      restaurantOrderNotificationWorker = startRestaurantOrderNotificationWorker();
    })
    .catch((workerErr) => {
      logger.warn({ err: workerErr }, "Restaurant order notification worker failed to start");
    });

  void import("./services/restaurant-worker-schema-gate.js")
    .then(async ({ restaurantWorkerSchemaReady }) => {
      if (!(await restaurantWorkerSchemaReady("driver-notification"))) {
        logger.warn("Restaurant driver notification worker skipped until migration 586 is present");
        return;
      }
      const { startRestaurantDriverNotificationWorker } = await import("./services/restaurant-driver-notifications/restaurant-driver-notification-worker.js");
      restaurantDriverNotificationWorker = startRestaurantDriverNotificationWorker();
    })
    .catch((workerErr) => {
      logger.warn({ err: workerErr }, "Restaurant driver notification worker failed to start");
    });

  void import("./services/restaurant-worker-schema-gate.js")
    .then(async ({ restaurantWorkerSchemaReady }) => {
      if (!(await restaurantWorkerSchemaReady("notification-template"))) {
        logger.warn("Restaurant notification template worker skipped until migration 588 is present");
        return;
      }
      const { startRestaurantNotificationTemplateWorker } = await import("./services/restaurant-notifications/restaurant-notification-template-worker.js");
      restaurantNotificationTemplateWorker = startRestaurantNotificationTemplateWorker();
    })
    .catch((workerErr) => {
      logger.warn({ err: workerErr }, "Restaurant notification template worker failed to start");
    });
}

function shutdown(signal: string): void {
  logger.info({ signal }, "Shutting down");
  lifecycleWorker?.stop();
  sessionIdleTimeoutWorker?.stop();
  const stopEmail = Promise.resolve(emailInboundPollWorker?.stop()).catch((err) => {
    logger.warn({ err }, "Email inbound poll worker stop failed");
  });
  const stopFollowUp = Promise.resolve(salesFollowUpWorker?.stop()).catch((err) => {
    logger.warn({ err }, "Sales follow-up worker stop failed");
  });
  whatsAppReplyRecoveryWorker?.stop();
  appointmentReminderWorker?.stop();
  whatsAppTemplateSyncWorker?.stop();
  restaurantDeliveryDispatchWorker?.stop();
  restaurantCrmAttachRetryWorker?.stop();
  restaurantOrderNotificationWorker?.stop();
  restaurantDriverNotificationWorker?.stop();
  restaurantNotificationTemplateWorker?.stop();
  void Promise.all([stopEmail, stopFollowUp]).finally(() => {
    server.close((err) => {
      if (err) {
        logger.error({ err }, "Error during shutdown");
        process.exit(1);
      }
      const store = app.get("sessionStore") as { stop?: () => void } | undefined;
      store?.stop?.();
      process.exit(0);
    });
  });
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

process.on("unhandledRejection", (reason) => {
  logger.error({ err: reason }, "Unhandled promise rejection");
});

function isBenignImapSocketTimeout(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { message?: unknown; code?: unknown; stack?: unknown };
  const message = typeof err.message === "string" ? err.message : "";
  const code = typeof err.code === "string" ? err.code : "";
  const stack = typeof err.stack === "string" ? err.stack : "";
  if (code !== "ETIMEOUT" && message !== "Socket timeout") return false;
  return stack.includes("imapflow") || stack.includes("imap-flow");
}

process.on("uncaughtException", (error) => {
  logger.error({ err: error }, "Uncaught exception");
  // imapflow can emit late socket timeouts after logout; do not take down the API.
  if (isBenignImapSocketTimeout(error)) {
    logger.warn({ err: error }, "Ignoring benign IMAP socket timeout");
    return;
  }
  shutdown("uncaughtException");
});
