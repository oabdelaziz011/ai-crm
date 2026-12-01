export const VALUEOR_ENV_LOCAL: "local";
export const VALUEOR_ENV_STAGING: "staging";
export const VALUEOR_ENV_PRODUCTION: "production";
export const VITE_FORBIDDEN_SERVER_KEYS: readonly string[];
export const VITE_ALLOWED_KEYS: readonly string[];
export const LOCAL_OPTIONAL_MERGE_KEYS: readonly string[];

export function resolveValueorEnv(
  raw?: string | null | NodeJS.ProcessEnv,
): "local" | "staging" | "production";
export function isLocalValueorEnv(envOrMode?: string | NodeJS.ProcessEnv | null): boolean;
export function isProductionSupabaseUrl(url?: string | null): boolean;
export function isProductionDatabaseUrl(url?: string | null): boolean;
export function recordedProductionSupabaseOrigin(): string;
export function isRecordedProductionSupabaseUrl(url?: string | null): boolean;
export function isRecordedProductionDatabaseUrl(url?: string | null): boolean;
export function isProductionWebhookUrl(url?: string | null): boolean;
export function isLocalSupabaseUrl(url?: string | null): boolean;
export function isLocalDatabaseUrl(url?: string | null): boolean;
export function isProductionPublicHost(url?: string | null): boolean;
export function assertStagingEnvironmentSafety(env?: NodeJS.ProcessEnv | string | null): void;
export function assertProductionEnvironmentSafety(env?: NodeJS.ProcessEnv | string | null): void;
export function assertTwoEnvironmentPolicy(env?: NodeJS.ProcessEnv): void;
export function assertLocalEnvironmentSafety(env?: NodeJS.ProcessEnv | string | null): void;
export function assertNoServerSecretsInViteEnv(envMap: Record<string, string | undefined>): void;
