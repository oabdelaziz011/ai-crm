import { Suspense } from "react";
import { Redirect, Route, Switch } from "wouter";
import { LEADS_DEFAULT_NESTED_PATH, LEADS_ROUTE_REGISTRY } from "@/config/leads-route-registry";
import { LeadsSubNav } from "@/components/leads/layout/leads-sub-nav";
import { DashboardPageFallback } from "@/components/dashboard/dashboard-page-fallback";
import { NEST_INDEX } from "@/lib/routing";
import { useAuthUser } from "@/hooks/use-rbac";
import { useAuth } from "@/context/auth-context";
import { useLeadsRealtime } from "@/hooks/leads/use-leads-realtime";
import { useOpportunitiesRealtime } from "@/hooks/opportunities/use-opportunities-realtime";

function GuardedLeadsRoute({ route }: { route: (typeof LEADS_ROUTE_REGISTRY)[number] }) {
  const { hasPermission, isSuperAdmin } = useAuthUser();
  if (route.permission && !isSuperAdmin && !hasPermission(route.permission)) {
    return null;
  }
  const Page = route.Page;
  return <Page />;
}

/** Routing shell only — view tabs + nested outlet. No dashboard chrome. */
export function LeadsLayout() {
  const { company } = useAuth();
  useLeadsRealtime(company?.id ?? null);
  useOpportunitiesRealtime(company?.id ?? null);

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col gap-4">
      <LeadsSubNav />
      <Suspense fallback={<DashboardPageFallback />}>
        <div className="flex min-h-0 flex-1 flex-col">
          <Switch>
            <Route path={NEST_INDEX}>
              <Redirect to={LEADS_DEFAULT_NESTED_PATH} />
            </Route>
            {/* Legacy Pipeline / Dashboard tabs → Kanban (metrics live there now). */}
            <Route path="/pipeline">
              <Redirect to="/kanban" />
            </Route>
            <Route path="/dashboard">
              <Redirect to="/kanban" />
            </Route>
            {/* Follow-up drafts moved under Sales settings. */}
            <Route path="/follow-up-drafts">
              <Redirect to="~/dashboard/settings/sales/follow-up?tab=drafts" />
            </Route>
            {LEADS_ROUTE_REGISTRY.map((route) => (
              <Route key={route.id} path={route.nestedPath}>
                <GuardedLeadsRoute route={route} />
              </Route>
            ))}
          </Switch>
        </div>
      </Suspense>
    </div>
  );
}
