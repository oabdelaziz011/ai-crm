import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { AuthChangeEvent, Session, User } from "@supabase/supabase-js";
import { getAuthRedirectUrl } from "@/lib/auth-redirect";
import type { AuthErrorLike } from "@/lib/auth-errors";
import {
  appPerfAuthContextUpdate,
  appPerfProviderRender,
  appPerfReloadEnd,
  appPerfReloadError,
  appPerfReloadStart,
  appPerfTokenRefreshed,
  appPerfTokenRefreshSkipped,
} from "@/lib/perf/app-render-perf";
import { seedMyProfileFromAuth } from "@/lib/react-query/seed-auth-cache";
import { supabase } from "@/lib/supabase";
import { shouldSkipAuthContextReload } from "@/lib/auth-password-verify";
import {
  arraysEqualById,
  createAuthIdentitySnapshot,
  isAuthUserVisibleEqual,
  permissionsEqual,
  shouldSkipTokenRefreshReload,
  type AuthIdentitySnapshot,
} from "@/context/auth-identity";
import { fetchUserAuthContext } from "@/lib/auth/load-user-auth-context";
import { omniCompanyTrace } from "@/lib/omnichannel/debug/omni-company-audit";
import { logOmniAuthBootstrapOnce } from "@/lib/omnichannel/debug/omni-session-probe";
import { authBootstrapProfilesEqual } from "@/lib/auth/normalize-auth-bootstrap-profile";
import { aiEmployeesTrace } from "@/lib/ai-employees/debug/ai-employees-trace";
import { wbDebug } from "@/workflow-builder/debug/wb-runtime-debug";
import { readFirstPartyAccessClaims } from "@/lib/auth/first-party-access-claims";

export interface ProfileRecord {
  id: string;
  company_id: string | null;
  full_name: string | null;
  /** Present after migration 444. Older rows keep full_name only. */
  first_name?: string | null;
  middle_name?: string | null;
  last_name?: string | null;
  is_super_admin: boolean;
  preferred_language: string | null;
  preferred_theme: string | null;
  timezone: string | null;
  avatar_url: string | null;
}

export interface CompanyRecord {
  id: string;
  name: string | null;
  logo_url: string | null;
  status: string | null;
  subscription_status: string | null;
  billing_cycle: string | null;
  subscription_expires_at: string | null;
  approval_status?: string | null;
  suspension_reason?: string | null;
  approval_rejection_reason?: string | null;
  subdomain?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface RoleRecord {
  id: string;
  company_id: string;
  name: string | null;
  description: string | null;
  is_system: boolean | null;
  created_at?: string;
  updated_at?: string;
}

export interface PermissionRecord {
  id: string;
  category: string | null;
  module: string | null;
  action: string | null;
  code: string | null;
  description: string | null;
  created_at?: string;
  updated_at?: string;
}

type LoadAuthMode = "bootstrap" | "background";

export type SessionContextValue = {
  session: Session | null;
  user: User | null;
  /** Blocks the app shell — only true during INITIAL_SESSION bootstrap. */
  isLoading: boolean;
};

export type UserContextValue = {
  profile: ProfileRecord | null;
  company: CompanyRecord | null;
  displayName: string;
  isSuperAdmin: boolean;
};

export type PermissionsContextValue = {
  roles: RoleRecord[];
  permissions: PermissionRecord[];
  /** Silent RBAC reload — never blocks navigation or replaces page content. */
  isRefreshing: boolean;
};

export type AuthActionsContextValue = {
  signIn: (email: string, password: string) => Promise<{ error: AuthErrorLike | null }>;
  signUp: (
    email: string,
    password: string,
    options?: {
      fullName?: string;
      firstName?: string;
      middleName?: string;
      lastName?: string;
      jobTitle?: string;
      phone?: string;
      preferredLanguage?: string;
      companyOnboarding?: Record<string, unknown>;
    },
  ) => Promise<{
    error: AuthErrorLike | null;
    needsEmailConfirmation: boolean;
    session: Session | null;
    created: boolean;
    emailDelivery: string;
    emailDeliveryReason: string | null;
  }>;
  signOut: () => Promise<void>;
  refreshAuthContext: () => Promise<void>;
  /** Optimistically attach company membership after self-serve onboarding succeeds. */
  applyCompanyMembership: (input: {
    companyId: string;
    companyName?: string | null;
  }) => void;
};

/** Combined view — prefer slice hooks to avoid cross-slice re-renders. */
export interface AuthContextType extends SessionContextValue, UserContextValue, PermissionsContextValue, AuthActionsContextValue {}

export const SessionContext = createContext<SessionContextValue | null>(null);
export const UserContext = createContext<UserContextValue | null>(null);
export const PermissionsContext = createContext<PermissionsContextValue | null>(null);
export const AuthActionsContext = createContext<AuthActionsContextValue | null>(null);

type AuthProviderProps = {
  children: ReactNode;
  queryClient?: QueryClient;
};

export function AuthProvider({ children, queryClient }: AuthProviderProps) {
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<ProfileRecord | null>(null);
  const [company, setCompany] = useState<CompanyRecord | null>(null);
  const [roles, setRoles] = useState<RoleRecord[]>([]);
  const [permissions, setPermissions] = useState<PermissionRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);

  const loadedUserIdRef = useRef<string | null>(null);
  const loadedIdentityRef = useRef<AuthIdentitySnapshot | null>(null);
  const latestSessionRef = useRef<Session | null>(null);
  const loadGenerationRef = useRef(0);
  const bootstrapCompleteRef = useRef(false);

  const identityRef = useRef({
    profile: null as ProfileRecord | null,
    roles: [] as RoleRecord[],
  });

  useEffect(() => {
    identityRef.current = { profile, roles };
  }, [profile, roles]);

  const invalidateInFlightAuthLoads = () => {
    loadGenerationRef.current += 1;
  };

  const clearAuthContext = () => {
    setProfile(null);
    setCompany(null);
    setRoles([]);
    setPermissions([]);
    loadedIdentityRef.current = null;
    identityRef.current = { profile: null, roles: [] };
  };

  const loadAuthContext = async (
    userId: string | undefined,
    mode: LoadAuthMode,
    trigger: AuthChangeEvent | "manual" = "INITIAL_SESSION",
  ) => {
    if (!userId) {
      invalidateInFlightAuthLoads();
      clearAuthContext();
      loadedUserIdRef.current = null;
      setIsLoading(false);
      setIsRefreshing(false);
      return;
    }

    const generation = ++loadGenerationRef.current;
    const isStale = () => generation !== loadGenerationRef.current;

    appPerfReloadStart(trigger, mode);

    if (!isStale()) {
      if (mode === "bootstrap") {
        setIsLoading(true);
      } else {
        setIsRefreshing(true);
      }
    }

    try {
      const { profile: nextProfile, company: nextCompany, roles: nextRoles, permissions: nextPermissions } =
        await fetchUserAuthContext(userId);
      omniCompanyTrace("AuthContext.loadAuthContext", {
        userId,
        userEmail: latestSessionRef.current?.user?.email ?? session?.user?.email ?? null,
        profileCompanyId: nextProfile?.company_id ?? null,
        companyRecordId: nextCompany?.id ?? null,
        companyId: nextProfile?.company_id ?? null,
        extra: { mode, trigger, profileId: nextProfile?.id ?? null, companyName: nextCompany?.name ?? null },
      });
      console.log("[AI_EMPLOYEES_TRACE auth-context loadAuthContext]", {
        userId,
        mode,
        "company?.id": nextCompany?.id ?? null,
        company: nextCompany,
      });
      aiEmployeesTrace("auth-context loadAuthContext", {
        userId,
        mode,
        "company?.id": nextCompany?.id ?? null,
        company: nextCompany,
      });
      if (isStale()) return;

      const sessionClaims = readFirstPartyAccessClaims(latestSessionRef.current?.access_token);
      const sessionUser = latestSessionRef.current?.user as
        | { companyId?: string | null; isSuperAdmin?: boolean }
        | undefined;
      const sessionCompanyId =
        (typeof sessionUser?.companyId === "string" && sessionUser.companyId.trim()
          ? sessionUser.companyId.trim()
          : null) || sessionClaims.companyId;
      const sessionIsSuperAdmin = sessionUser?.isSuperAdmin === true;

      setProfile((current) => {
        const withSessionMembership = (profile: NonNullable<typeof nextProfile>) => {
          const companyId = profile.company_id || current?.company_id || sessionCompanyId || null;
          const isSuperAdmin = profile.is_super_admin === true || current?.is_super_admin === true || sessionIsSuperAdmin;
          if (companyId === profile.company_id && isSuperAdmin === profile.is_super_admin) {
            return profile;
          }
          return { ...profile, company_id: companyId, is_super_admin: isSuperAdmin };
        };

        if (authBootstrapProfilesEqual(current, nextProfile)) {
          return current;
        }
        // Don't clobber an optimistic company_id with a stale null refresh
        // (or a missing profile row right after signup / onboard).
        if (current?.company_id && (!nextProfile || !nextProfile.company_id)) {
          appPerfAuthContextUpdate("user");
          if (!nextProfile) return current;
          return withSessionMembership({ ...nextProfile, company_id: current.company_id });
        }
        appPerfAuthContextUpdate("user");
        if (!nextProfile) {
          if (!current && (sessionCompanyId || sessionIsSuperAdmin)) {
            return {
              id: userId,
              company_id: sessionCompanyId,
              full_name: null,
              is_super_admin: sessionIsSuperAdmin,
              preferred_language: null,
              preferred_theme: null,
              timezone: null,
              avatar_url: null,
            };
          }
          return nextProfile;
        }
        return withSessionMembership(nextProfile);
      });

      if (isStale()) return;

      setCompany((current) => {
        if (
          current?.id === nextCompany?.id
          && current?.name === nextCompany?.name
          && current?.status === nextCompany?.status
          && current?.subscription_status === nextCompany?.subscription_status
          && current?.approval_status === nextCompany?.approval_status
          && current?.suspension_reason === nextCompany?.suspension_reason
          && current?.approval_rejection_reason === nextCompany?.approval_rejection_reason
          && current?.subdomain === nextCompany?.subdomain
        ) {
          return current;
        }
        if (current?.id && !nextCompany) {
          return current;
        }
        appPerfAuthContextUpdate("user");
        return nextCompany;
      });

      if (isStale()) return;

      setRoles((current) => {
        if (arraysEqualById(current, nextRoles)) return current;
        appPerfAuthContextUpdate("permissions");
        return nextRoles;
      });

      if (isStale()) return;

      setPermissions((current) => {
        if (permissionsEqual(current, nextPermissions)) return current;
        appPerfAuthContextUpdate("permissions");
        return nextPermissions;
      });

      if (queryClient && nextProfile) {
        seedMyProfileFromAuth(queryClient, nextProfile, nextCompany, userId);
      }

      loadedUserIdRef.current = userId;
      loadedIdentityRef.current = createAuthIdentitySnapshot(
        userId,
        nextProfile?.company_id ?? null,
        nextRoles,
      );

      if (trigger === "SIGNED_IN" && nextProfile?.is_super_admin) {
        void supabase.rpc("record_platform_admin_login");
      }

      if (mode === "bootstrap") {
        bootstrapCompleteRef.current = true;
        logOmniAuthBootstrapOnce({
          userEmail: latestSessionRef.current?.user?.email ?? session?.user?.email ?? null,
          profileCompanyId: nextProfile?.company_id ?? null,
          companyId: nextCompany?.id ?? null,
          companyName: nextCompany?.name ?? null,
        });
      }
    } catch (error) {
      if (isStale()) return;

      const message = error instanceof Error ? error.message : String(error);
      appPerfReloadError(trigger, mode, message);
      console.warn("Unable to load RBAC context", error);

      if (mode === "bootstrap" || message === "opened_company_context_required") {
        clearAuthContext();
        loadedUserIdRef.current = null;
      }
    } finally {
      if (!isStale()) {
        if (mode === "bootstrap") {
          setIsLoading(false);
        } else {
          setIsRefreshing(false);
        }
        appPerfReloadEnd(trigger, mode);
      }
    }
  };

  const commitSession = (event: AuthChangeEvent, nextSession: Session | null) => {
    latestSessionRef.current = nextSession;

    setSession((current) => {
      if (event === "TOKEN_REFRESHED" && isAuthUserVisibleEqual(current, nextSession)) {
        wbDebug("auth session preserved", { event, reason: "token-only refresh" });
        return current;
      }
      if (current !== nextSession) {
        appPerfAuthContextUpdate("session");
      }
      return nextSession;
    });
  };

  useEffect(() => {
    const handleAuthStateChange = async (event: AuthChangeEvent, nextSession: Session | null) => {
      if (event === "TOKEN_REFRESHED") {
        appPerfTokenRefreshed(nextSession?.user?.id ?? null);
        wbDebug("TOKEN_REFRESHED", { userId: nextSession?.user?.id ?? null });
      }

      wbDebug("auth state change", { event, userId: nextSession?.user?.id ?? null });
      commitSession(event, nextSession);

      if (event === "SIGNED_OUT" || !nextSession?.user) {
        invalidateInFlightAuthLoads();
        clearAuthContext();
        loadedUserIdRef.current = null;
        bootstrapCompleteRef.current = false;
        setIsLoading(false);
        setIsRefreshing(false);
        return;
      }

      const nextUserId = nextSession.user.id;
      const { profile: currentProfile, roles: currentRoles } = identityRef.current;

      if (
        event === "TOKEN_REFRESHED"
        && shouldSkipTokenRefreshReload({
          loadedUserId: loadedUserIdRef.current,
          nextUserId,
          hasProfile: currentProfile !== null,
          loadedIdentity: loadedIdentityRef.current,
          profileCompanyId: currentProfile?.company_id ?? null,
          roles: currentRoles,
        })
      ) {
        appPerfTokenRefreshSkipped(nextUserId, "identity unchanged");
        wbDebug("auth state change SKIP reload", { event, reason: "token refresh identity unchanged" });
        return;
      }

      if (event === "TOKEN_REFRESHED") {
        wbDebug("auth state change RELOAD", { event, mode: "background", reason: "token refresh identity changed" });
        await loadAuthContext(nextUserId, "background", event);
        return;
      }

      if (event === "SIGNED_IN" && shouldSkipAuthContextReload() && loadedUserIdRef.current === nextUserId) {
        loadedUserIdRef.current = nextUserId;
        return;
      }

      const userChanged = loadedUserIdRef.current !== null && loadedUserIdRef.current !== nextUserId;
      const shouldReload =
        event === "INITIAL_SESSION"
        || event === "SIGNED_IN"
        || event === "USER_UPDATED"
        || event === "PASSWORD_RECOVERY"
        || userChanged
        || loadedUserIdRef.current === null;

      if (!shouldReload) {
        wbDebug("auth state change SKIP reload", { event });
        return;
      }

      const mode: LoadAuthMode =
        event === "INITIAL_SESSION" ? "bootstrap" : "background";

      wbDebug("auth state change RELOAD", { event, mode });

      if (event === "SIGNED_IN" || userChanged) {
        invalidateInFlightAuthLoads();
        if (mode === "bootstrap") {
          clearAuthContext();
        }
      }

      await loadAuthContext(nextUserId, mode, event);
    };

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, nextSession) => {
      void handleAuthStateChange(event, nextSession);
    });

    return () => subscription.unsubscribe();
  }, [queryClient]);

  const signIn = useCallback(async (email: string, password: string) => {
    // Mark identity as pending before SIGNED_IN so onboarding gate does not flash.
    setIsRefreshing(true);
    const result = await supabase.auth.signInWithPassword({ email, password });
    if (result.error) {
      setIsRefreshing(false);
    }
    return {
      error: result.error
        ? { message: result.error.message, code: result.error.code, status: result.error.status }
        : null,
    };
  }, []);

  const signUp = useCallback(
    async (
      email: string,
      password: string,
      options?: {
        fullName?: string;
        firstName?: string;
        middleName?: string;
        lastName?: string;
        jobTitle?: string;
        phone?: string;
        preferredLanguage?: string;
        companyOnboarding?: Record<string, unknown>;
      },
    ) => {
      const firstName = options?.firstName?.trim() || undefined;
      const middleName = options?.middleName?.trim() || undefined;
      const lastName = options?.lastName?.trim() || undefined;
      const fullName =
        [firstName, middleName, lastName].filter(Boolean).join(" ") ||
        options?.fullName?.trim() ||
        undefined;
      const jobTitle = options?.jobTitle?.trim() || "Owner";
      const phone = options?.phone?.trim() || undefined;
      const preferredLanguage = options?.preferredLanguage?.trim() || undefined;
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          emailRedirectTo: getAuthRedirectUrl("/auth/callback"),
          data: {
            ...(fullName ? { full_name: fullName } : {}),
            ...(firstName ? { first_name: firstName } : {}),
            ...(middleName ? { middle_name: middleName } : {}),
            ...(lastName ? { last_name: lastName } : {}),
            job_title: jobTitle,
            ...(phone ? { phone } : {}),
            ...(preferredLanguage ? { preferred_language: preferredLanguage } : {}),
            ...(options?.companyOnboarding ? { company_onboarding: options.companyOnboarding } : {}),
          },
        },
      });

      // Ensure the client has the session before any follow-up RPCs (onboard).
      if (data.session) {
        await supabase.auth.setSession({
          access_token: data.session.access_token,
          refresh_token: data.session.refresh_token,
        });
        latestSessionRef.current = data.session;
        setSession(data.session);
      }

      const delivery = data as {
        created?: boolean;
        emailDelivery?: string;
        emailDeliveryReason?: string | null;
      } | null;
      return {
        error: error ? { message: error.message, code: error.code, status: error.status } : null,
        needsEmailConfirmation: Boolean(data.user && !data.session),
        session: data.session ?? null,
        created: delivery?.created !== false,
        emailDelivery: delivery?.emailDelivery ?? "not_attempted",
        emailDeliveryReason: delivery?.emailDeliveryReason ?? null,
      };
    },
    [],
  );

  const applyCompanyMembership = useCallback(
    (input: { companyId: string; companyName?: string | null }) => {
      const companyId = input.companyId.trim();
      if (!companyId) return;

      setProfile((current) => {
        if (!current) {
          const userId = latestSessionRef.current?.user?.id;
          if (!userId) return current;
          return {
            id: userId,
            company_id: companyId,
            full_name: null,
            is_super_admin: false,
            preferred_language: null,
            preferred_theme: null,
            timezone: null,
            avatar_url: null,
          };
        }
        if (current.company_id === companyId) return current;
        return { ...current, company_id: companyId };
      });

      setCompany({
        id: companyId,
        name: input.companyName ?? null,
        logo_url: null,
        status: "Trial",
        subscription_status: null,
        billing_cycle: null,
        subscription_expires_at: null,
        approval_status: null,
      });

      if (queryClient) {
        queryClient.setQueryData(
          ["my-profile"],
          (existing: { company_id?: string | null } | undefined) =>
            existing ? { ...existing, company_id: companyId } : existing,
        );
        void queryClient.invalidateQueries({ queryKey: ["rbac"] });
        void queryClient.invalidateQueries({ queryKey: ["companies"] });
      }
    },
    [queryClient],
  );

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
    invalidateInFlightAuthLoads();
    clearAuthContext();
    loadedUserIdRef.current = null;
    latestSessionRef.current = null;
    bootstrapCompleteRef.current = false;
    setSession(null);
    setIsLoading(false);
    setIsRefreshing(false);
  }, []);

  const refreshAuthContext = useCallback(async () => {
    const userId = latestSessionRef.current?.user?.id ?? session?.user?.id;
    if (!userId) return;
    await loadAuthContext(userId, "background", "manual");
  }, [session?.user?.id]);

  const displayName =
    [profile?.first_name, profile?.middle_name, profile?.last_name]
      .map((part) => part?.trim() ?? "")
      .filter(Boolean)
      .join(" ") ||
    profile?.full_name ||
    session?.user?.email?.split("@")[0] ||
    "User";

  const sessionValue = useMemo<SessionContextValue>(
    () => ({
      session,
      user: session?.user ?? null,
      isLoading,
    }),
    [session, isLoading],
  );

  const userValue = useMemo<UserContextValue>(() => {
    const sessionUser = session?.user as
      | { companyId?: string | null; isSuperAdmin?: boolean }
      | undefined;
    const claims = readFirstPartyAccessClaims(session?.access_token);
    return {
      profile,
      company,
      displayName,
      isSuperAdmin:
        profile?.is_super_admin === true
        || sessionUser?.isSuperAdmin === true
        || claims.isSuperAdmin,
    };
  }, [profile, company, displayName, session?.user, session?.access_token]);

  const permissionsValue = useMemo<PermissionsContextValue>(
    () => ({
      roles,
      permissions,
      isRefreshing,
    }),
    [roles, permissions, isRefreshing],
  );

  const actionsValue = useMemo<AuthActionsContextValue>(
    () => ({
      signIn,
      signUp,
      signOut,
      refreshAuthContext,
      applyCompanyMembership,
    }),
    [signIn, signUp, signOut, refreshAuthContext, applyCompanyMembership],
  );

  useEffect(() => {
    appPerfProviderRender("AuthProvider");
  });

  useEffect(() => {
    omniCompanyTrace("AuthContext.provider", {
      userId: session?.user?.id ?? null,
      userEmail: session?.user?.email ?? null,
      profileCompanyId: profile?.company_id ?? null,
      companyRecordId: company?.id ?? null,
      companyId: profile?.company_id ?? null,
      extra: {
        profileId: profile?.id ?? null,
        companyName: company?.name ?? null,
        isLoading,
        isRefreshing,
      },
    });
  }, [session?.user?.id, session?.user?.email, profile, company, isLoading, isRefreshing]);

  return (
    <SessionContext.Provider value={sessionValue}>
      <UserContext.Provider value={userValue}>
        <PermissionsContext.Provider value={permissionsValue}>
          <AuthActionsContext.Provider value={actionsValue}>
            {children}
          </AuthActionsContext.Provider>
        </PermissionsContext.Provider>
      </UserContext.Provider>
    </SessionContext.Provider>
  );
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("useSession must be used inside AuthProvider");
  return ctx;
}

export function useUser(): UserContextValue {
  const ctx = useContext(UserContext);
  if (!ctx) throw new Error("useUser must be used inside AuthProvider");
  return ctx;
}

export function usePermissionsContext(): PermissionsContextValue {
  const ctx = useContext(PermissionsContext);
  if (!ctx) throw new Error("usePermissionsContext must be used inside AuthProvider");
  return ctx;
}

export function useAuthActions(): AuthActionsContextValue {
  const ctx = useContext(AuthActionsContext);
  if (!ctx) throw new Error("useAuthActions must be used inside AuthProvider");
  return ctx;
}

/** Prefer slice hooks (useSession, useUser, usePermissionsContext, useAuthActions). */
export function useAuth(): AuthContextType {
  const sessionCtx = useSession();
  const userCtx = useUser();
  const permissionsCtx = usePermissionsContext();
  const actionsCtx = useAuthActions();

  useEffect(() => {
    omniCompanyTrace("useAuth", {
      userId: sessionCtx.user?.id ?? null,
      userEmail: sessionCtx.user?.email ?? null,
      profileCompanyId: userCtx.profile?.company_id ?? null,
      companyRecordId: userCtx.company?.id ?? null,
      companyId: userCtx.profile?.company_id ?? null,
      extra: { profileId: userCtx.profile?.id ?? null, companyName: userCtx.company?.name ?? null },
    });
  }, [
    sessionCtx.user?.id,
    sessionCtx.user?.email,
    userCtx.profile?.company_id,
    userCtx.profile?.id,
    userCtx.company?.id,
    userCtx.company?.name,
  ]);

  return {
    ...sessionCtx,
    ...userCtx,
    ...permissionsCtx,
    ...actionsCtx,
  };
}
