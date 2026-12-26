import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ApiAbortError,
  ApiTimeoutError,
  LONG_API_TIMEOUT_MS,
  SHORT_API_TIMEOUT_MS,
  apiFetch,
  timeoutForAuthorizedUrl,
} from "./api-fetch.ts";

describe("api fetch timeout policy", () => {
  it("uses a short timeout for auth and queries and a long timeout for storage and functions", () => {
    assert.equal(timeoutForAuthorizedUrl("http://127.0.0.1/api/data/query"), SHORT_API_TIMEOUT_MS);
    assert.equal(timeoutForAuthorizedUrl("http://127.0.0.1/api/data/rpc"), SHORT_API_TIMEOUT_MS);
    assert.equal(timeoutForAuthorizedUrl("http://127.0.0.1/api/storage/object/files/a"), LONG_API_TIMEOUT_MS);
    assert.equal(timeoutForAuthorizedUrl("http://127.0.0.1/api/functions/provision-user"), LONG_API_TIMEOUT_MS);
  });

  it("times out a short request and distinguishes caller cancellation", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = ((_input: string, init?: RequestInit) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      });
    })) as typeof fetch;
    try {
      await assert.rejects(() => apiFetch("http://127.0.0.1/slow", {}, 20), (error: unknown) => error instanceof ApiTimeoutError);
      const controller = new AbortController();
      const pending = apiFetch("http://127.0.0.1/slow", { signal: controller.signal }, 1_000);
      controller.abort();
      await assert.rejects(() => pending, (error: unknown) => error instanceof ApiAbortError);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("lets a delayed response finish inside the timeout and does not retry", async () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 30));
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    try {
      const response = await apiFetch("http://127.0.0.1/slow-ok", {}, 200);
      assert.equal(response.status, 200);
      assert.equal(calls, 1);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("does not abort a long storage-style request with the short timeout window", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return new Response("ok", { status: 200 });
    }) as typeof fetch;
    try {
      const response = await apiFetch("http://127.0.0.1/api/storage/object/files/a", {}, LONG_API_TIMEOUT_MS);
      assert.equal(response.status, 200);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("removes the caller abort listener after the request settles", async () => {
    const original = globalThis.fetch;
    const controller = new AbortController();
    let listeners = 0;
    const originalAdd = controller.signal.addEventListener.bind(controller.signal);
    const originalRemove = controller.signal.removeEventListener.bind(controller.signal);
    controller.signal.addEventListener = ((...args: Parameters<AbortSignal["addEventListener"]>) => {
      listeners += 1;
      return originalAdd(...args);
    }) as AbortSignal["addEventListener"];
    controller.signal.removeEventListener = ((...args: Parameters<AbortSignal["removeEventListener"]>) => {
      listeners -= 1;
      return originalRemove(...args);
    }) as AbortSignal["removeEventListener"];
    globalThis.fetch = (async () => new Response("{}", { status: 200 })) as typeof fetch;
    try {
      await apiFetch("http://127.0.0.1/ok", { signal: controller.signal }, 1_000);
      assert.equal(listeners, 0);
    } finally {
      globalThis.fetch = original;
    }
  });
});
