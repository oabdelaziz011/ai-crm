import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseRuntimeStepRepository } from "./supabase-runtime-repositories.js";

function fakeClient(onUpdate: (patch: Record<string, unknown>) => void): SupabaseClient {
  return {
    from() {
      return {
        update(patch: Record<string, unknown>) {
          onUpdate(patch);
          return {
            eq() {
              return {
                select() {
                  return {
                    async single() {
                      return {
                        data: {
                          id: "step-1",
                          execution_id: "exec-1",
                          stage: "conversation",
                          step_status: patch.step_status,
                          duration_ms: patch.duration_ms ?? 0,
                          metadata: patch.metadata ?? {},
                          created_at: "2026-12-31T00:00:00.000Z",
                          updated_at: "2026-12-31T00:00:00.000Z",
                        },
                        error: null,
                      };
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  } as unknown as SupabaseClient;
}

describe("runtime step repository metadata", () => {
  it("writes an empty metadata object when a completed step omits metadata", async () => {
    let patch: Record<string, unknown> | null = null;
    const repo = createSupabaseRuntimeStepRepository(
      fakeClient((next) => {
        patch = next;
      }),
    );
    await repo.completeStep("step-1", { durationMs: 12 });
    assert.deepEqual(patch?.metadata, {});
  });

  it("writes an empty metadata object when a skipped step omits metadata", async () => {
    let patch: Record<string, unknown> | null = null;
    const repo = createSupabaseRuntimeStepRepository(
      fakeClient((next) => {
        patch = next;
      }),
    );
    await repo.skipStep("step-1");
    assert.deepEqual(patch?.metadata, {});
  });
});
