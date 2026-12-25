import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  restaurantWorkerRequirements,
  restaurantWorkerSchemaReady,
} from "./restaurant-worker-schema-gate.js";

describe("restaurant worker schema gate", () => {
  it("ties each worker to the migration object it needs before starting", () => {
    assert.deepEqual(restaurantWorkerRequirements("delivery-dispatch").procedures, [
      "public.restaurant_delivery_dispatch_worker_tick(integer)",
    ]);
    assert.deepEqual(restaurantWorkerRequirements("crm-attach-retry").procedures, [
      "public.restaurant_crm_attach_retry_tick(integer)",
    ]);
    assert.deepEqual(restaurantWorkerRequirements("order-notification").procedures, [
      "public.restaurant_order_customer_notification_claim(integer)",
    ]);
    assert.deepEqual(restaurantWorkerRequirements("driver-notification").procedures, [
      "public.restaurant_driver_notification_claim(integer)",
    ]);
    assert.deepEqual(restaurantWorkerRequirements("notification-template").tables, [
      "public.restaurant_whatsapp_template_jobs",
    ]);
  });

  it("refuses to start a worker when the required procedure is missing", async () => {
    const ready = await restaurantWorkerSchemaReady("delivery-dispatch", async () => ({
      rows: [{ ready: false }],
    }));
    assert.equal(ready, false);
  });

  it("allows a worker only after every required object is present", async () => {
    const ready = await restaurantWorkerSchemaReady("notification-template", async () => ({
      rows: [{ ready: true }],
    }));
    assert.equal(ready, true);
  });
});
