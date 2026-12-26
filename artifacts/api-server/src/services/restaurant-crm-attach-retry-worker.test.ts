import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isRestaurantCrmAttachRetryWorkerEnabled,
  resolveRestaurantCrmAttachRetryWorkerIntervalMs,
  resolveRestaurantCrmAttachRetryWorkerLimit,
  startRestaurantCrmAttachRetryWorker,
} from "./restaurant-crm-attach-retry-worker.js";

describe("restaurant CRM attach retry worker", () => {
  it("runs by default and keeps the interval and retry limit bounded", () => {
    assert.equal(isRestaurantCrmAttachRetryWorkerEnabled({}), true);
    assert.equal(isRestaurantCrmAttachRetryWorkerEnabled({ RESTAURANT_CRM_ATTACH_WORKER_ENABLED: "false" }), false);
    assert.equal(resolveRestaurantCrmAttachRetryWorkerIntervalMs({}), 15_000);
    assert.equal(resolveRestaurantCrmAttachRetryWorkerIntervalMs({ RESTAURANT_CRM_ATTACH_WORKER_INTERVAL_MS: "1000" }), 15_000);
    assert.equal(resolveRestaurantCrmAttachRetryWorkerLimit({ RESTAURANT_CRM_ATTACH_WORKER_LIMIT: "200" }), 100);
  });

  it("ticks through the injected server call and skips overlap", async () => {
    let ticks = 0;
    const handle = startRestaurantCrmAttachRetryWorker({
      rpc: async () => {
        ticks += 1;
        return { processed: 1, linked: 1, failed: 0 };
      },
      setTimeoutFn: ((fn: () => void) => {
        fn();
        return 1 as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout,
      setIntervalFn: (() => 1 as unknown as ReturnType<typeof setInterval>) as unknown as typeof setInterval,
      clearTimeoutFn: (() => undefined) as typeof clearTimeout,
      clearIntervalFn: (() => undefined) as typeof clearInterval,
      loggerInfo: () => undefined,
      loggerError: () => undefined,
    });
    assert.ok(handle);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(ticks, 1);
    handle!.stop();
  });
});
