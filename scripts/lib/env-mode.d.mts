export const LOCAL_OPTIONAL_MERGE_KEYS: readonly string[];
export const VALUEOR_ENV_LOCAL: "local";
export const VALUEOR_ENV_PRODUCTION: "production";
export const VALUEOR_ENV_STAGING: "staging";
export function assertLocalEnvironmentSafety(env: NodeJS.ProcessEnv): void;
export function assertStagingEnvironmentSafety(env: NodeJS.ProcessEnv): void;
export function assertProductionEnvironmentSafety(env: NodeJS.ProcessEnv): void;
export function resolveValueorEnv(
  env?: NodeJS.ProcessEnv | string | null,
): "local" | "staging" | "production";
export function recordedProductionSupabaseOrigin(): string;
