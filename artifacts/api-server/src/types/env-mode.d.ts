declare module "../../../scripts/lib/env-mode.mjs" {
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
}

interface ImportMetaEnv {
  readonly DEV?: boolean;
  readonly MODE?: string;
  readonly PROD?: boolean;
  readonly SSR?: boolean;
  readonly [key: string]: string | boolean | undefined;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
  readonly hot?: {
    accept: (cb?: () => void) => void;
    dispose: (cb: () => void) => void;
  };
}

declare module "pg" {
  export class Client {
    constructor(config?: unknown);
    connect(): Promise<void>;
    end(): Promise<void>;
    query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }>;
  }
  export class Pool {
    constructor(config?: unknown);
    connect(): Promise<Client>;
    end(): Promise<void>;
    query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }>;
  }
  const pg: { Client: typeof Client; Pool: typeof Pool };
  export default pg;
}

declare module "*pg/lib/index.js" {
  export class Client {
    constructor(config?: unknown);
    connect(): Promise<void>;
    end(): Promise<void>;
    query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }>;
  }
  export class Pool {
    constructor(config?: unknown);
    connect(): Promise<Client>;
    end(): Promise<void>;
    query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number | null }>;
  }
  const pg: { Client: typeof Client; Pool: typeof Pool };
  export default pg;
}
