import { Component, lazy, Suspense, useEffect, type ErrorInfo, type ReactNode } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createAppQueryClient } from "@/lib/react-query/create-query-client";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/not-found";
import { Route, Switch, Router as WouterRouter, Redirect, useLocation } from "wouter";
import Login from "@/pages/login";
import Register from "@/pages/register";
import VerifyEmail from "@/pages/verify-email";
import ForgotPassword from "@/pages/forgot-password";
import AuthCallback from "@/pages/auth-callback";
import ResetPassword from "@/pages/reset-password";
import AccessDeniedPage from "@/pages/access-denied";
import { PUBLIC_BOOKING_ROUTES } from "@/config/customer-portal-route-registry";
import { PUBLIC_LEGAL_ROUTES } from "@/config/public-legal-route-registry";
import { AuthProvider, useAuth } from "@/context/auth-context";
import { AppThemeProvider } from "@/components/theme/theme-provider";
import {
  hasPendingPasswordSetupIntent,
  isPublicUnauthenticatedPath,
  RESET_PASSWORD_PATH,
} from "@/lib/auth-redirect";
import { resolveWebsiteSlugFromHostname } from "@/lib/website/website-model";
import { TenantPublicHostGate } from "@/components/platform/tenant-public-host-gate";
import { parseCompanyHost } from "@/lib/platform/company-subdomain";
import { usePermissions } from "@/hooks/use-rbac";
import { Loader2 } from "lucide-react";
import { DocumentTitleManager } from "@/components/document-title-manager";
import {
  clearStaleDynamicImportReloadGuard,
  isStaleDynamicImportError,
  recoverStaleDynamicImportOnce,
} from "@/lib/bundle/stale-dynamic-import";

const DashboardApp = lazy(() => import("@/pages/dashboard"));
const WorkflowBuilderDebugPage = lazy(() => import("@/pages/debug/workflow-builder-debug-page"));

const queryClient = createAppQueryClient();

function RouteFallback() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <Loader2 className="w-8 h-8 animate-spin text-primary" />
    </div>
  );
}

function LazyRoute({ component: Component }: { component: React.ComponentType }) {
  return (
    <Suspense fallback={<RouteFallback />}>
      <Component />
    </Suspense>
  );
}

class AppErrorBoundary extends Component<{ children: ReactNode }, { hasError: boolean; errorMessage: string | null }> {
  constructor(props: { children: ReactNode }) {
    super(props);
    this.state = { hasError: false, errorMessage: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, errorMessage: error?.message ?? "Unknown error" };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("[AppErrorBoundary]", error, errorInfo);
    if (isStaleDynamicImportError(error) && recoverStaleDynamicImportOnce()) {
      return;
    }
  }

  componentDidMount(): void {
    if (!this.state.hasError) {
      clearStaleDynamicImportReloadGuard();
    }
  }

  componentDidUpdate(): void {
    if (!this.state.hasError) {
      clearStaleDynamicImportReloadGuard();
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-background text-foreground p-6">
          <div className="w-full max-w-md rounded-2xl border border-border bg-card/40 p-6 text-center">
            <h1 className="text-xl font-semibold">Something went wrong</h1>
            <p className="mt-2 text-sm text-muted-foreground">Please refresh the page and try again.</p>
            {this.state.errorMessage ? (
              <pre className="mt-4 max-h-40 overflow-auto rounded-lg bg-muted/60 p-3 text-start text-xs text-destructive">
                {this.state.errorMessage}
              </pre>
            ) : null}
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

/** Redirects unauthenticated users to /login */
function ProtectedRoute({
  component: Component,
  requiredPermission,
  superAdminOnly,
}: {
  component: React.ComponentType;
  requiredPermission?: string;
  superAdminOnly?: boolean;
}) {
  const { user, isLoading } = useAuth();
  const { hasPermission, isSuperAdmin } = usePermissions();

  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-background">
        <Loader2 className="w-8 h-8 animate-spin text-primary" />
      </div>
    );
  }

  if (!user) {
    return <Redirect to="~/login" />;
  }

  if (superAdminOnly && !isSuperAdmin) {
    return <AccessDeniedPage requiredPermission="super_admin" />;
  }

  if (requiredPermission && !hasPermission(requiredPermission)) {
    return <AccessDeniedPage requiredPermission={requiredPermission} />;
  }

  return <LazyRoute component={Component} />;
}

/** Keeps invite/recovery users on the password setup route until they finish. */
function AuthFlowGuard({ children }: { children: ReactNode }) {
  const { user, isLoading } = useAuth();
  const [location, setLocation] = useLocation();

  useEffect(() => {
    if (isLoading || !user || isPublicUnauthenticatedPath(location)) {
      return;
    }

    if (hasPendingPasswordSetupIntent() && location !== RESET_PASSWORD_PATH) {
      setLocation(RESET_PASSWORD_PATH);
    }
  }, [user, isLoading, location, setLocation]);

  return children;
}

function ReservedWebsiteHostRedirect() {
  const [location, setLocation] = useLocation();
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (location.startsWith("/site/")) return;
    const slug = resolveWebsiteSlugFromHostname(window.location.hostname);
    if (!slug) return;
    setLocation(`/site/${slug}${window.location.search || ""}`);
  }, [location, setLocation]);
  return null;
}

function Router() {
  return (
    <AuthFlowGuard>
      <ReservedWebsiteHostRedirect />
      <Switch>
        <Route path="/" component={() => <Redirect to="/login" />} />
        <Route path="/login" component={() => <TenantPublicHostGate><Login /></TenantPublicHostGate>} />
        <Route
          path="/register"
          component={() => {
            if (typeof window !== "undefined" && parseCompanyHost(window.location.hostname).kind === "tenant") {
              window.location.replace("https://valueor.org/register");
              return null;
            }
            return <Register />;
          }}
        />
        <Route path="/verify-email" component={() => <TenantPublicHostGate><VerifyEmail /></TenantPublicHostGate>} />
        <Route path="/forgot-password" component={() => <TenantPublicHostGate><ForgotPassword /></TenantPublicHostGate>} />
        <Route path="/auth/callback" component={() => <TenantPublicHostGate><AuthCallback /></TenantPublicHostGate>} />
        <Route path="/reset-password" component={() => <TenantPublicHostGate><ResetPassword /></TenantPublicHostGate>} />
        {PUBLIC_LEGAL_ROUTES.map(({ path, Page }) => (
          <Route key={path} path={path} component={Page} />
        ))}
        <Route path="/debug/workflow-builder" component={() => <LazyRoute component={WorkflowBuilderDebugPage} />} />
        {PUBLIC_BOOKING_ROUTES.map(({ path, Page }) => (
          <Route key={path} path={path} component={Page} />
        ))}
        <Route path="/dashboard/permissions" component={() => <Redirect to="/dashboard/roles" />} />
        <Route
          path="/dashboard"
          nest
          component={() => <ProtectedRoute component={DashboardApp} />}
        />
        <Route component={NotFound} />
      </Switch>
    </AuthFlowGuard>
  );
}

function App() {
  return (
    <AppErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AuthProvider queryClient={queryClient}>
          <AppThemeProvider>
            <TooltipProvider>
              <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
                <DocumentTitleManager />
                <Router />
                <Toaster />
              </WouterRouter>
            </TooltipProvider>
          </AppThemeProvider>
        </AuthProvider>
      </QueryClientProvider>
    </AppErrorBoundary>
  );
}

export default App;
