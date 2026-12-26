import { accessTokenNeedsRefresh } from "./auth/access-token-expiry";
import { apiFetch, timeoutForAuthorizedUrl } from "./auth/api-fetch";
import { hydrateFirstPartySessionUser } from "./auth/first-party-session-user";
import {
  refreshResponseIsComplete,
  shouldKeepSessionAfterRefreshFailure,
} from "./auth/session-refresh-policy";
import { createSharedRealtimeHub, type RealtimeBinding } from "./contabo-realtime-hub";

type AuthListener = (event: string, session: ContaboSession | null) => void;

export type ContaboUser = {
  id: string;
  email: string;
  /** Mirrored from first-party login/refresh so gates survive profile RPC lag. */
  companyId?: string | null;
  isSuperAdmin?: boolean;
  app_metadata: Record<string, unknown>;
  user_metadata: Record<string, unknown>;
  aud: string;
  created_at: string;
};

export type ContaboSession = {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  expires_at: number;
  token_type: "bearer";
  user: ContaboUser;
  verificationRequired?: boolean;
  graceEndsAt?: string | null;
};

type QueryResult = { data: unknown; error: { message: string } | null; count: number | null };

const SESSION_KEY = "valueor.first-party.session";
const RECOVERY_KEY = "valueor.first-party.recovery";

function channelFilterMatches(filter: string | undefined, payload: Record<string, unknown>): boolean {
  if (!filter) return true;
  const match = /^([A-Za-z_][A-Za-z0-9_]*)=eq\.(.+)$/.exec(filter);
  if (!match) return true;
  const row = (payload.new ?? payload.old) as Record<string, unknown> | null;
  if (!row || !(match[1] in row)) return true;
  return String(row[match[1]] ?? "") === match[2];
}

function apiOrigin(): string {
  const fromVite = import.meta.env?.VITE_API_SERVER_URL;
  const fromProcess =
    typeof process !== "undefined" ? process.env?.VITE_API_SERVER_URL : undefined;
  return String(fromVite ?? fromProcess ?? "").replace(/\/$/, "");
}

function companyIdFromAccessToken(token: string | null | undefined): string {
  if (!token?.startsWith("v1.")) return "";
  const encoded = token.split(".")[1] ?? "";
  try {
    const padded = encoded.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(encoded.length / 4) * 4, "=");
    const claims = JSON.parse(atob(padded)) as { companyId?: unknown };
    return typeof claims.companyId === "string" ? claims.companyId : "";
  } catch {
    return "";
  }
}

function hydrateSessionMembership(session: ContaboSession): ContaboSession {
  const user = hydrateFirstPartySessionUser(session.access_token, session.user);
  if (
    user.id === session.user?.id
    && user.email === session.user?.email
    && user.companyId === (session.user?.companyId ?? null)
    && user.isSuperAdmin === (session.user?.isSuperAdmin === true)
  ) {
    return session;
  }
  return { ...session, user };
}

function readStoredSession(): ContaboSession | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ContaboSession;
    return hydrateSessionMembership(parsed);
  } catch {
    return null;
  }
}

function writeStoredSession(session: ContaboSession | null): void {
  if (typeof localStorage === "undefined") return;
  if (!session) localStorage.removeItem(SESSION_KEY);
  else localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

function toSession(payload: {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  user: { id: string; email: string; companyId?: string | null; isSuperAdmin?: boolean };
  verificationRequired?: boolean;
  graceEndsAt?: string | null;
}): ContaboSession {
  const companyIdFromToken = companyIdFromAccessToken(payload.accessToken);
  const companyId =
    (typeof payload.user.companyId === "string" && payload.user.companyId.trim()
      ? payload.user.companyId.trim()
      : null) || companyIdFromToken || null;
  return {
    access_token: payload.accessToken,
    refresh_token: payload.refreshToken,
    expires_in: payload.expiresIn,
    expires_at: Math.floor(Date.now() / 1000) + payload.expiresIn,
    token_type: "bearer",
    verificationRequired: payload.verificationRequired === true,
    graceEndsAt: payload.graceEndsAt ?? null,
    user: {
      id: payload.user.id,
      email: payload.user.email,
      companyId,
      isSuperAdmin: payload.user.isSuperAdmin === true,
      app_metadata: {},
      user_metadata: {},
      aud: "authenticated",
      created_at: new Date().toISOString(),
    },
  };
}

class ContaboQuery implements PromiseLike<QueryResult> {
  private body: Record<string, unknown>;
  private singleMode: "many" | "single" | "maybe" = "many";

  constructor(
    table: string,
    private readonly authorizedFetch: (input: string, init: RequestInit) => Promise<Response>,
  ) {
    this.body = { table, action: "select", columns: "*", filters: [] };
  }

  select(columns = "*", options?: { count?: "exact"; head?: boolean }) {
    this.body.columns = columns;
    this.body.count = options?.count;
    this.body.head = options?.head;
    return this;
  }

  insert(values: unknown) {
    this.body.action = "insert";
    this.body.values = values;
    return this;
  }

  update(values: unknown) {
    this.body.action = "update";
    this.body.values = values;
    return this;
  }

  upsert(values: unknown, options?: { onConflict?: string }) {
    this.body.action = "upsert";
    this.body.values = values;
    this.body.onConflict = options?.onConflict;
    return this;
  }

  delete() {
    this.body.action = "delete";
    return this;
  }

  eq(column: string, value: unknown) { return this.add("eq", column, value); }
  neq(column: string, value: unknown) { return this.add("neq", column, value); }
  gt(column: string, value: unknown) { return this.add("gt", column, value); }
  gte(column: string, value: unknown) { return this.add("gte", column, value); }
  lt(column: string, value: unknown) { return this.add("lt", column, value); }
  lte(column: string, value: unknown) { return this.add("lte", column, value); }
  like(column: string, value: unknown) { return this.add("like", column, value); }
  ilike(column: string, value: unknown) { return this.add("ilike", column, value); }
  in(column: string, value: unknown[]) { return this.add("in", column, value); }
  is(column: string, value: unknown) { return this.add("is", column, value); }
  contains(column: string, value: unknown) { return this.add("contains", column, value); }
  not(column: string, operator: string, value: unknown) {
    if (operator === "is") return this.add("not_is", column, value);
    if (operator === "eq") return this.add("not_eq", column, value);
    throw new Error("unsupported_not_operator");
  }
  filter(column: string, operator: string, value: unknown) {
    return this.add(operator === "eq" ? "eq" : "neq", column, value);
  }
  match(values: Record<string, unknown>) {
    for (const [column, value] of Object.entries(values)) this.eq(column, value);
    return this;
  }
  or(expression: string) {
    this.body.or = expression;
    return this;
  }
  order(column: string, options?: { ascending?: boolean }) {
    const order = Array.isArray(this.body.order) ? this.body.order as Array<{ column: string; ascending: boolean }> : [];
    this.body.order = [...order, { column, ascending: options?.ascending !== false }];
    return this;
  }
  limit(count: number) {
    this.body.limit = count;
    return this;
  }
  range(from: number, to: number) {
    this.body.offset = from;
    this.body.limit = to - from + 1;
    return this;
  }
  single() {
    this.singleMode = "single";
    return this;
  }
  maybeSingle() {
    this.singleMode = "maybe";
    return this;
  }

  private add(op: string, column: string, value: unknown) {
    const filters = Array.isArray(this.body.filters) ? this.body.filters as unknown[] : [];
    this.body.filters = [...filters, { op, column, value }];
    return this;
  }

  then<TResult1 = QueryResult, TResult2 = never>(
    onfulfilled?: ((value: QueryResult) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ) {
    return this.execute().then(onfulfilled, onrejected);
  }

  private async execute(): Promise<QueryResult> {
    const response = await this.authorizedFetch(`${apiOrigin()}/api/data/query`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(this.body),
    });
    const payload = await response.json() as QueryResult;
    if (payload.error || this.body.head || this.singleMode === "many") return payload;
    const rows = Array.isArray(payload.data) ? payload.data : [];
    if (rows.length === 1) return { ...payload, data: rows[0] };
    if (this.singleMode === "maybe" && rows.length === 0) return { ...payload, data: null };
    return { data: null, error: { message: "JSON object requested, multiple (or no) rows returned" }, count: payload.count };
  }
}

export function createContaboBrowserClient() {
  let session = readStoredSession();
  const listeners = new Set<AuthListener>();
  let realtimeToken = session?.access_token ?? null;
  let realtimeCompanyHint = "";
  const realtimeHub = createSharedRealtimeHub({
    getUrl: () => {
      const stored = readStoredSession();
      const token = stored?.access_token ?? realtimeToken ?? session?.access_token ?? "";
      if (!token) return null;
      const companyId = companyIdFromAccessToken(token) || realtimeCompanyHint;
      if (!companyId) return null;
      return `${apiOrigin()}/api/realtime/stream?companyId=${encodeURIComponent(companyId)}&access_token=${encodeURIComponent(token)}`;
    },
  });
  let refreshInFlight: Promise<{
    data: { session: ContaboSession | null };
    error: { message: string } | null;
  }> | null = null;

  const emit = (event: string, next: ContaboSession | null) => {
    for (const listener of listeners) listener(event, next);
  };

  if (typeof window !== "undefined") {
    window.addEventListener("storage", (event) => {
      if (event.key !== SESSION_KEY) return;
      const next = readStoredSession();
      session = next;
      realtimeToken = next?.access_token ?? null;
      realtimeHub.reconnect();
      emit(next ? "TOKEN_REFRESHED" : "SIGNED_OUT", next);
    });
  }

  const persist = (next: ContaboSession | null, event: string) => {
    session = next;
    realtimeToken = next?.access_token ?? null;
    writeStoredSession(next);
    realtimeHub.reconnect();
    emit(event, next);
  };

  async function postAuth<T>(path: string, body: unknown, token?: string | null): Promise<T> {
    const response = await apiFetch(`${apiOrigin()}/api/first-party/${path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    let payload: T & { error?: string };
    try {
      payload = await response.json() as T & { error?: string };
    } catch {
      const error = new Error("malformed_auth_response") as Error & { status?: number };
      error.status = response.ok ? 0 : response.status;
      throw error;
    }
    if (!response.ok) {
      const error = new Error(payload.error ?? "auth_failed") as Error & { status?: number };
      error.status = response.status;
      throw error;
    }
    return payload;
  }

  function adoptStoredSession(): ContaboSession | null {
    const stored = readStoredSession();
    if (!stored) return null;
    session = stored;
    realtimeToken = stored.access_token;
    return stored;
  }

  const auth = {
    async getSession() {
      if (session && accessTokenNeedsRefresh(session.expires_at)) {
        try {
          await auth.refreshSession();
        } catch (error) {
          if (!shouldKeepSessionAfterRefreshFailure(error)) persist(null, "SIGNED_OUT");
          else adoptStoredSession();
        }
      }
      if (session?.access_token?.startsWith("v1.")) {
        try {
          const response = await apiFetch(`${apiOrigin()}/api/first-party/session`, {
            headers: { Authorization: `Bearer ${session.access_token}` },
          });
          if (response.status === 401 || response.status === 403) {
            persist(null, "SIGNED_OUT");
          } else if ((response.ok || response.status === 304) && session) {
            const payload = response.ok
              ? await response.json() as {
                  userId?: string;
                  email?: string;
                  companyId?: string | null;
                  verificationRequired?: boolean;
                  graceEndsAt?: string | null;
                }
              : null;
            const hydrated = hydrateFirstPartySessionUser(session.access_token, {
              ...session.user,
              id: payload?.userId?.trim() || session.user?.id,
              email: payload?.email?.trim() || session.user?.email,
              companyId:
                (typeof payload?.companyId === "string" && payload.companyId.trim()
                  ? payload.companyId.trim()
                  : null) || session.user?.companyId || null,
            });
            session = {
              ...session,
              user: hydrated,
              verificationRequired: payload ? payload.verificationRequired === true : session.verificationRequired,
              graceEndsAt: payload ? payload.graceEndsAt ?? null : session.graceEndsAt,
            };
            writeStoredSession(session);
          } else if (session && !session.user?.id) {
            session = { ...session, user: hydrateFirstPartySessionUser(session.access_token, session.user) };
            writeStoredSession(session);
          }
        } catch {
          // Keep the local session when the API is temporarily unreachable.
        }
      }
      if (!session && typeof sessionStorage !== "undefined" && sessionStorage.getItem(RECOVERY_KEY)) {
        const recoverySession: ContaboSession = {
          access_token: "recovery",
          refresh_token: "recovery",
          expires_in: 900,
          expires_at: Math.floor(Date.now() / 1000) + 900,
          token_type: "bearer",
          user: {
            id: "recovery",
            email: "",
            app_metadata: {},
            user_metadata: {},
            aud: "authenticated",
            created_at: new Date().toISOString(),
          },
        };
        return { data: { session: recoverySession }, error: null };
      }
      return { data: { session }, error: null };
    },
    async getUser() {
      const current = (await auth.getSession()).data.session;
      if (!current) return { data: { user: null }, error: { message: "Auth session missing" } };
      return { data: { user: current.user }, error: null };
    },
    async signInWithPassword(input: { email: string; password: string }) {
      try {
        const payload = await postAuth<{
          accessToken: string;
          refreshToken: string;
          expiresIn: number;
          user: { id: string; email: string; companyId?: string | null; isSuperAdmin?: boolean };
          verificationRequired?: boolean;
          graceEndsAt?: string | null;
        }>("login", input);
        const next = toSession(payload);
        persist(next, "SIGNED_IN");
        return { data: { user: next.user, session: next }, error: null };
      } catch (error) {
        const message = error instanceof Error ? error.message : "invalid_credentials";
        const status =
          typeof error === "object" && error && "status" in error
            ? Number((error as { status?: number }).status)
            : undefined;
        return {
          data: { user: null, session: null },
          error: {
            message,
            // First-party API returns machine codes like invalid_credentials in `error`.
            code: message,
            status: Number.isFinite(status) ? status : undefined,
          },
        };
      }
    },
    async signUp(input: {
      email: string;
      password: string;
      options?: { data?: Record<string, unknown> };
    }) {
      try {
        const payload = await postAuth<{
          accepted: true;
          created?: boolean;
          emailDelivery?: string;
          emailDeliveryReason?: string;
        }>("register", {
          email: input.email,
          password: input.password,
          onboarding: input.options?.data?.company_onboarding ?? null,
        });
        return {
          data: {
            user: { id: "pending-verification", email: input.email, user_metadata: input.options?.data ?? {} },
            session: null,
            created: payload.created !== false,
            emailDelivery: payload.emailDelivery ?? "not_attempted",
            emailDeliveryReason: payload.emailDeliveryReason ?? null,
          },
          error: null,
        };
      } catch (error) {
        return { data: { user: null, session: null }, error: { message: error instanceof Error ? error.message : "register_failed" } };
      }
    },
    async signOut() {
      if (session?.refresh_token) {
        await postAuth("logout", { refreshToken: session.refresh_token }).catch(() => undefined);
      }
      persist(null, "SIGNED_OUT");
      return { error: null };
    },
    async refreshSession() {
      if (refreshInFlight) return refreshInFlight;
      const run = async () => {
        const previousRefresh = session?.refresh_token ?? null;
        const stored = adoptStoredSession() ?? session;
        if (
          previousRefresh
          && stored?.refresh_token
          && stored.refresh_token !== previousRefresh
          && stored.access_token
          && !accessTokenNeedsRefresh(stored.expires_at)
        ) {
          return { data: { session: stored }, error: null };
        }
        if (!session?.refresh_token) return { data: { session: null }, error: { message: "Auth session missing" } };
        const refreshToken = session.refresh_token;
        const previousUser = session.user;
        try {
          const payload = await postAuth<{
            accessToken: string;
            refreshToken: string;
            expiresIn: number;
            user: { id: string; email: string; companyId?: string | null; isSuperAdmin?: boolean };
            verificationRequired?: boolean;
            graceEndsAt?: string | null;
          }>("refresh", { refreshToken });
          if (!refreshResponseIsComplete(payload)) {
            const error = new Error("malformed_auth_response") as Error & { status?: number };
            error.status = 0;
            throw error;
          }
          const latest = readStoredSession();
          if (latest?.refresh_token && latest.refresh_token !== refreshToken && latest.refresh_token !== payload.refreshToken) {
            session = latest;
            realtimeToken = latest.access_token;
            return { data: { session: latest }, error: null };
          }
          const next = toSession({
            ...payload,
            user: {
              ...payload.user,
              // Keep super-admin bit across refresh when API omits it on the token body.
              isSuperAdmin: payload.user.isSuperAdmin === true || previousUser?.isSuperAdmin === true,
              companyId: payload.user.companyId ?? previousUser?.companyId ?? null,
            },
          });
          persist(next, "TOKEN_REFRESHED");
          return { data: { session: next }, error: null };
        } catch (error) {
          const latest = readStoredSession();
          if (latest?.refresh_token && latest.refresh_token !== refreshToken) {
            session = latest;
            realtimeToken = latest.access_token;
            return { data: { session: latest }, error: null };
          }
          throw error;
        }
      };
      const withLock = async () => {
        const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
        if (!locks?.request) return run();
        return locks.request("valueor.first-party.refresh", run);
      };
      refreshInFlight = withLock();
      try {
        return await refreshInFlight;
      } finally {
        refreshInFlight = null;
      }
    },
    async resetPasswordForEmail(email: string) {
      await postAuth("password-reset", { email });
      return { data: {}, error: null };
    },
    async updateUser(input: { password?: string }) {
      try {
        const recovery = typeof sessionStorage !== "undefined" ? sessionStorage.getItem(RECOVERY_KEY) : null;
        if (recovery && input.password) {
          const parsed = JSON.parse(recovery) as { type: string; token: string };
          if (parsed.type === "invitation") {
            const payload = await postAuth<{
              accessToken: string;
              refreshToken: string;
              expiresIn: number;
              user: { id: string; email: string };
            }>("invitation/confirm", { token: parsed.token, password: input.password });
            sessionStorage.removeItem(RECOVERY_KEY);
            persist(toSession(payload), "SIGNED_IN");
            return { data: { user: session?.user ?? null }, error: null };
          }
          await postAuth("password-reset/confirm", { token: parsed.token, password: input.password });
          sessionStorage.removeItem(RECOVERY_KEY);
          return { data: { user: session?.user ?? null }, error: null };
        }
        if (!session?.access_token || !input.password) {
          return { data: { user: null }, error: { message: "Auth session missing" } };
        }
        await postAuth("password", { password: input.password }, session.access_token);
        return { data: { user: session.user }, error: null };
      } catch (error) {
        return { data: { user: null }, error: { message: error instanceof Error ? error.message : "auth_failed" } };
      }
    },
    async setSession(input: { access_token: string; refresh_token: string }) {
      const next: ContaboSession = {
        access_token: input.access_token,
        refresh_token: input.refresh_token,
        expires_in: 900,
        expires_at: Math.floor(Date.now() / 1000) + 900,
        token_type: "bearer",
        user: hydrateFirstPartySessionUser(input.access_token, session?.user),
      };
      persist(next, "SIGNED_IN");
      return { data: { session: next }, error: null };
    },
    async exchangeCodeForSession(code: string) {
      return auth.setSession({ access_token: code, refresh_token: code });
    },
    async resend(input?: { type?: string; email?: string }) {
      const email = String(input?.email ?? "").trim();
      if (!email) return { data: {}, error: { message: "email_required" } };
      try {
        const payload = await postAuth<{
          accepted?: boolean;
          emailDelivery?: string;
          emailDeliveryReason?: string;
        }>("resend-verification", { email });
        return {
          data: {
            emailDelivery: payload.emailDelivery ?? "not_attempted",
            emailDeliveryReason: payload.emailDeliveryReason ?? null,
          },
          error: null,
        };
      } catch (error) {
        return { data: {}, error: { message: error instanceof Error ? error.message : "auth_failed" } };
      }
    },
    onAuthStateChange(callback: AuthListener) {
      listeners.add(callback);
      queueMicrotask(() => callback(session ? "INITIAL_SESSION" : "INITIAL_SESSION", session));
      return {
        data: {
          subscription: {
            unsubscribe() {
              listeners.delete(callback);
            },
          },
        },
      };
    },
  };

  async function accessTokenForRequest(forceRefresh = false): Promise<string | null> {
    if (!session?.access_token) return null;
    if (forceRefresh || accessTokenNeedsRefresh(session.expires_at)) {
      try {
        await auth.refreshSession();
      } catch (error) {
        if (!shouldKeepSessionAfterRefreshFailure(error)) {
          persist(null, "SIGNED_OUT");
          return null;
        }
      }
    }
    return session?.access_token ?? null;
  }

  async function authorizedFetch(input: string, init: RequestInit, forceRefresh = false): Promise<Response> {
    const token = await accessTokenForRequest(forceRefresh);
    const headers = new Headers(init.headers);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    else headers.delete("Authorization");
    const response = await apiFetch(input, { ...init, headers }, timeoutForAuthorizedUrl(input));
    if (response.status === 401 && !forceRefresh && session?.refresh_token) {
      return authorizedFetch(input, init, true);
    }
    return response;
  }

  const storage = {
    from(bucket: string) {
      return {
        async upload(path: string, file: Blob | File | ArrayBuffer | Uint8Array) {
          const body = file instanceof Blob ? file : new Blob([file as BlobPart]);
          const response = await authorizedFetch(
            `${apiOrigin()}/api/storage/object/${encodeURIComponent(bucket)}/${path.split("/").map(encodeURIComponent).join("/")}`,
            {
              method: "POST",
              headers: {
                "Content-Type": file instanceof Blob ? file.type || "application/octet-stream" : "application/octet-stream",
              },
              body,
            },
          );
          const payload = await response.json() as { data: unknown; error: { message: string } | null };
          return response.ok ? payload : { data: null, error: payload.error ?? { message: "upload_failed" } };
        },
        async download(path: string) {
          const response = await authorizedFetch(
            `${apiOrigin()}/api/storage/object/${encodeURIComponent(bucket)}/${path.split("/").map(encodeURIComponent).join("/")}`,
            { method: "GET" },
          );
          if (!response.ok) return { data: null, error: { message: "not_found" } };
          return { data: await response.blob(), error: null };
        },
        async remove(paths: string[]) {
          const response = await authorizedFetch(`${apiOrigin()}/api/storage/remove`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ bucket, paths }),
          });
          return response.json();
        },
        async createSignedUrl(path: string, expiresIn: number) {
          const response = await authorizedFetch(`${apiOrigin()}/api/storage/sign`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ bucket, path, expiresIn }),
          });
          const payload = await response.json() as { data?: { signedUrl?: string }; error?: { message: string } | null };
          if (payload.data?.signedUrl?.startsWith("/")) {
            payload.data.signedUrl = `${apiOrigin()}${payload.data.signedUrl}`;
          }
          return payload;
        },
        getPublicUrl(path: string) {
          return {
            data: {
              publicUrl: `${apiOrigin()}/api/storage/object/${encodeURIComponent(bucket)}/${path.split("/").map(encodeURIComponent).join("/")}`,
            },
          };
        },
      };
    },
  };

  function channel(name: string) {
    const bindings: RealtimeBinding[] = [];
    let stop: (() => void) | null = null;
    const api = {
      on(_event: string, filter: { table?: string; filter?: string }, callback: (payload: Record<string, unknown>) => void) {
        bindings.push({
          table: filter.table,
          callback: (payload) => {
            if (!channelFilterMatches(filter.filter, payload)) return;
            callback(payload);
          },
        });
        return api;
      },
      subscribe(callback?: (status: string) => void) {
        const token = realtimeToken ?? session?.access_token ?? "";
        realtimeCompanyHint = companyIdFromAccessToken(token)
          || name.match(/[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i)?.[0]
          || realtimeCompanyHint;
        stop?.();
        stop = realtimeHub.subscribe({
          bindings,
          onStatus: callback,
        });
        return api;
      },
      unsubscribe() {
        stop?.();
        stop = null;
      },
    };
    return api;
  }

  return {
    auth,
    storage,
    realtime: {
      setAuth(token: string) {
        realtimeToken = token;
        realtimeHub.reconnect();
      },
    },
    from(table: string) {
      return new ContaboQuery(table, authorizedFetch);
    },
    async rpc(name: string, args: Record<string, unknown> = {}) {
      const response = await authorizedFetch(`${apiOrigin()}/api/data/rpc`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name, args }),
      });
      return response.json();
    },
    functions: {
      async invoke(name: string, options?: { body?: unknown }) {
        const response = await authorizedFetch(`${apiOrigin()}/api/functions/${encodeURIComponent(name)}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify(options?.body ?? {}),
        });
        const data = await response.json();
        if (!response.ok) {
          return { data, error: { message: "Edge Function returned a non-2xx status code", context: data } };
        }
        return { data, error: null };
      },
    },
    channel,
    removeChannel(active: { unsubscribe?: () => void }) {
      active.unsubscribe?.();
      return Promise.resolve("ok");
    },
  };
}

export function rememberFirstPartyAuthCallback(type: string, token: string): void {
  if (typeof sessionStorage === "undefined") return;
  sessionStorage.setItem(RECOVERY_KEY, JSON.stringify({ type, token }));
}

export function readFirstPartyRecoveryType(): string | null {
  if (typeof sessionStorage === "undefined") return null;
  const raw = sessionStorage.getItem(RECOVERY_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { type?: string };
    return typeof parsed.type === "string" ? parsed.type : null;
  } catch {
    return null;
  }
}
