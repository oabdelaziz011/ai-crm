import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  isRestaurantDeliveryDispatchWorkerEnabled,
  resolveRestaurantDeliveryDispatchWorkerIntervalMs,
  resolveRestaurantDeliveryDispatchWorkerLimit,
  startRestaurantDeliveryDispatchWorker,
} from "./restaurant-delivery-dispatch-worker.js";

describe("restaurant delivery dispatch worker", () => {
  it("runs by default and keeps the interval and branch limit bounded", () => {
    assert.equal(isRestaurantDeliveryDispatchWorkerEnabled({}), true);
    assert.equal(isRestaurantDeliveryDispatchWorkerEnabled({ RESTAURANT_DELIVERY_DISPATCH_WORKER_ENABLED: "false" }), false);
    assert.equal(resolveRestaurantDeliveryDispatchWorkerIntervalMs({}), 15_000);
    assert.equal(resolveRestaurantDeliveryDispatchWorkerIntervalMs({ RESTAURANT_DELIVERY_DISPATCH_WORKER_INTERVAL_MS: "1000" }), 15_000);
    assert.equal(resolveRestaurantDeliveryDispatchWorkerLimit({ RESTAURANT_DELIVERY_DISPATCH_WORKER_LIMIT: "200" }), 100);
  });

  it("ticks through the injected server call and skips overlap", async () => {
    let ticks = 0;
    const handle = startRestaurantDeliveryDispatchWorker({
      rpc: async () => {
        ticks += 1;
        return { branches: 1, dispatched: 0, blocked: 0, awaiting_manual: 0, errors: 0 };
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
