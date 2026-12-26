import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { requiredRestaurantNotificationPurposes } from "./restaurant-notification-template-plan.js";
import { reconcileRestaurantNotificationTemplates } from "./restaurant-notification-template-reconcile.js";

type Job = {
  company_id: string;
  purpose_key: string;
  language_code: string;
  state: string;
  waba_id: string | null;
  idempotency_key: string;
};

function createClient(input: {
  provider: string;
  settings: Record<string, unknown>;
  templates?: Array<{ purpose_key: string; language_code: string; meta_status: string }>;
  jobs?: Job[];
}) {
  const jobs = [...(input.jobs ?? [])];
  const templates = input.templates ?? [];
  return {
    jobs,
    client: {
      rpc: async (name: string) => {
        if (name === "get_company_whatsapp_active_provider") return { data: input.provider, error: null };
        return { data: null, error: { message: `unexpected rpc ${name}` } };
      },
      from: (table: string) => {
        const filters: Record<string, string> = {};
        const chain = {
          select: () => chain,
          eq: (column: string, value: string) => {
            filters[column] = value;
            return chain;
          },
          maybeSingle: async () => {
            if (table === "restaurant_settings") return { data: input.settings, error: null };
            if (table === "restaurant_whatsapp_template_jobs") {
              const job = jobs.find((row) =>
                row.company_id === filters.company_id
                && row.purpose_key === filters.purpose_key
                && row.language_code === filters.language_code,
              );
              return { data: job ?? null, error: null };
            }
            return { data: null, error: null };
          },
          upsert: async (row: Job) => {
            const index = jobs.findIndex((job) =>
              job.company_id === row.company_id
              && job.purpose_key === row.purpose_key
              && job.language_code === row.language_code,
            );
            if (index >= 0) jobs[index] = { ...jobs[index], ...row };
            else jobs.push(row);
            return { error: null };
          },
          then: (resolve: (value: { data: unknown; error: null }) => unknown) => {
            if (table === "company_whatsapp_templates") {
              return Promise.resolve(resolve({ data: templates, error: null }));
            }
            return Promise.resolve(resolve({ data: [], error: null }));
          },
        };
        return chain;
      },
    },
  };
}

const credentials = async (_client: unknown, companyId: string) => ({
  credentials: {
    companyId,
    accessToken: "redacted",
    businessAccountId: "waba-1",
    apiVersion: "v21.0",
    defaultLanguage: "en_US",
  },
});

describe("restaurant notification template reconcile rules", () => {
  it("enabling one customer event requests only that event purpose", () => {
    const purposes = requiredRestaurantNotificationPurposes({
      customerEnabled: true,
      driverEnabled: false,
      customerConfig: {
        events: {
          order_confirmed: true,
          payment_confirmed: false,
          payment_failed: false,
          kitchen_preparing: false,
          order_ready: false,
          order_cancelled: false,
          driver_assigned: false,
          delivery_started: false,
          delivery_delivered: false,
          delivery_failed: false,
        },
      },
    });
    assert.deepEqual(purposes, ["restaurant_order_confirmation"]);
  });

  it("does not include sales journey purposes", () => {
    const purposes = requiredRestaurantNotificationPurposes({
      customerEnabled: true,
      driverEnabled: true,
      driverConfig: {
        driver_assigned: { enabled: true },
        order_ready_for_pickup: { enabled: true },
        delivery_trip_started: { enabled: true },
        delivery_completed: { enabled: true },
      },
    });
    assert.equal(purposes.some((purpose) => purpose.startsWith("customer_order_status_")), false);
    assert.equal(purposes.includes("delivery_worker_dispatch"), false);
  });

  it("requires a Meta connection before queueing templates", async () => {
    const mock = createClient({
      provider: "none",
      settings: { customer_order_notifications_enabled: true, driver_notifications_enabled: false, customer_notification_config: {}, driver_notification_config: {} },
    });
    const result = await reconcileRestaurantNotificationTemplates(mock.client as never, "company-a");
    assert.equal(result.status, "connection_required");
    assert.equal(mock.jobs.length, 0);
  });

  it("does not treat Evolution as a Meta approval provider", async () => {
    const mock = createClient({
      provider: "evolution_api",
      settings: { customer_order_notifications_enabled: true, driver_notifications_enabled: false, customer_notification_config: {}, driver_notification_config: {} },
    });
    const result = await reconcileRestaurantNotificationTemplates(mock.client as never, "company-a");
    assert.equal(result.status, "evolution_not_applicable");
    assert.equal(mock.jobs.length, 0);
  });

  it("queues each required language independently for the company WABA", async () => {
    const mock = createClient({
      provider: "meta_cloud",
      settings: {
        customer_order_notifications_enabled: true,
        driver_notifications_enabled: false,
        customer_notification_config: {
          events: {
            order_confirmed: true,
            payment_confirmed: false,
            payment_failed: false,
            kitchen_preparing: false,
            order_ready: false,
            order_cancelled: false,
            driver_assigned: false,
            delivery_started: false,
            delivery_delivered: false,
            delivery_failed: false,
          },
        },
        driver_notification_config: {},
      },
    });
    const result = await reconcileRestaurantNotificationTemplates(mock.client as never, "company-a", {
      loadCredentials: credentials as never,
    });
    assert.equal(result.status, "queued");
    assert.deepEqual(mock.jobs.map((job) => job.language_code).sort(), ["ar", "de", "en_US"]);
    assert.equal(mock.jobs.every((job) => job.company_id === "company-a"), true);
    assert.equal(mock.jobs.every((job) => job.idempotency_key.startsWith("company-a:waba-1:restaurant_order_confirmation:")), true);
  });

  it("does not resubmit approved or pending company templates", async () => {
    const mock = createClient({
      provider: "meta_cloud",
      settings: {
        customer_order_notifications_enabled: true,
        driver_notifications_enabled: false,
        customer_notification_config: {
          events: {
            order_confirmed: true,
            payment_confirmed: false,
            payment_failed: false,
            kitchen_preparing: false,
            order_ready: false,
            order_cancelled: false,
            driver_assigned: false,
            delivery_started: false,
            delivery_delivered: false,
            delivery_failed: false,
          },
        },
        driver_notification_config: {},
      },
      templates: [
        { purpose_key: "restaurant_order_confirmation", language_code: "en_US", meta_status: "APPROVED" },
        { purpose_key: "restaurant_order_confirmation", language_code: "ar", meta_status: "PENDING" },
      ],
    });
    const result = await reconcileRestaurantNotificationTemplates(mock.client as never, "company-a", {
      loadCredentials: credentials as never,
    });
    assert.equal(result.queued, 1);
    assert.deepEqual(mock.jobs.map((job) => job.language_code), ["de"]);
  });

  it("does not duplicate a queued submission and keeps companies isolated", async () => {
    const existing: Job = {
      company_id: "company-a",
      purpose_key: "restaurant_order_confirmation",
      language_code: "en_US",
      state: "queued",
      waba_id: "waba-1",
      idempotency_key: "company-a:waba-1:restaurant_order_confirmation:en_US",
    };
    const mock = createClient({
      provider: "meta_cloud",
      settings: {
        customer_order_notifications_enabled: true,
        driver_notifications_enabled: false,
        customer_notification_config: {
          events: {
            order_confirmed: true,
            payment_confirmed: false,
            payment_failed: false,
            kitchen_preparing: false,
            order_ready: false,
            order_cancelled: false,
            driver_assigned: false,
            delivery_started: false,
            delivery_delivered: false,
            delivery_failed: false,
          },
        },
        driver_notification_config: {},
      },
      jobs: [existing],
    });
    await reconcileRestaurantNotificationTemplates(mock.client as never, "company-a", {
      loadCredentials: credentials as never,
    });
    assert.equal(mock.jobs.filter((job) => job.language_code === "en_US").length, 1);
    assert.equal(mock.jobs.every((job) => job.company_id === "company-a"), true);
  });

  it("requeues a submitted template when the company reconnects a different WABA", async () => {
    const mock = createClient({
      provider: "meta_cloud",
      settings: {
        customer_order_notifications_enabled: true,
        driver_notifications_enabled: false,
        customer_notification_config: {
          events: {
            order_confirmed: true,
            payment_confirmed: false,
            payment_failed: false,
            kitchen_preparing: false,
            order_ready: false,
            order_cancelled: false,
            driver_assigned: false,
            delivery_started: false,
            delivery_delivered: false,
            delivery_failed: false,
          },
        },
        driver_notification_config: {},
      },
      jobs: [{
        company_id: "company-a",
        purpose_key: "restaurant_order_confirmation",
        language_code: "en_US",
        state: "submitted",
        waba_id: "waba-old",
        idempotency_key: "company-a:waba-old:restaurant_order_confirmation:en_US",
      }],
    });
    await reconcileRestaurantNotificationTemplates(mock.client as never, "company-a", {
      loadCredentials: credentials as never,
    });
    const english = mock.jobs.find((job) => job.language_code === "en_US");
    assert.equal(english?.state, "queued");
    assert.equal(english?.waba_id, "waba-1");
  });
});
