import type { ElementType } from "react";
import { cn } from "@/lib/utils";
import { DashboardCard } from "@/components/dashboard/ui";

export type HomeOverviewMetric = {
  id: string;
  label: string;
  value: string | number;
  hint?: string;
};

export type HomeOverviewCardProps = {
  id: string;
  title: string;
  icon: ElementType<{ className?: string }>;
  metrics: HomeOverviewMetric[];
  onClick?: () => void;
  className?: string;
};

export function HomeOverviewCard({
  title,
  icon: Icon,
  metrics,
  onClick,
  className,
}: HomeOverviewCardProps) {
  const Wrapper = onClick ? "button" : "div";
  return (
    <Wrapper
      type={onClick ? "button" : undefined}
      onClick={onClick}
      className={cn(
        "rounded-[18px] border border-border/80 bg-card p-4 text-start shadow-sm transition-colors",
        onClick && "hover:border-primary/35 hover:bg-muted/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        className,
      )}
    >
      <div className="mb-3 flex items-center gap-2">
        <span className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Icon className="size-4" />
        </span>
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {metrics.map((metric) => (
          <div key={metric.id} className="rounded-xl bg-muted/40 px-2.5 py-2">
            <p className="text-[11px] text-muted-foreground">{metric.label}</p>
            <p className="mt-0.5 text-lg font-bold tabular-nums leading-none text-foreground">
              {metric.value}
            </p>
            {metric.hint ? (
              <p className="mt-1 text-[10px] text-muted-foreground">{metric.hint}</p>
            ) : null}
          </div>
        ))}
      </div>
    </Wrapper>
  );
}

export function HomeOverviewSkeleton() {
  return (
    <DashboardCard className="h-[148px] animate-pulse rounded-[18px] bg-muted/40 p-4">
      <span className="sr-only">Loading</span>
    </DashboardCard>
  );
}
