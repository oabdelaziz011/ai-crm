import type { ElementType } from "react";
import { ArrowDownRight, ArrowUpRight, Info } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

type HomeKpiCardProps = {
  label: string;
  value: string | number;
  icon: ElementType;
  loading?: boolean;
  onClick?: () => void;
  unavailable?: boolean;
  info?: string;
  accent?: "teal" | "sky" | "amber" | "violet";
  trend?: {
    changePct: number;
    trendUp: boolean;
    comparisonLabel: string;
    periodLabel: string;
  } | null;
};

const ACCENT = {
  teal: "from-primary/70 to-primary/20",
  sky: "from-sky-500/70 to-sky-400/20",
  amber: "from-amber-500/70 to-amber-400/20",
  violet: "from-violet-500/70 to-violet-400/20",
} as const;

export function HomeKpiCard({
  label,
  value,
  icon: Icon,
  loading,
  onClick,
  unavailable,
  info,
  accent = "teal",
  trend,
}: HomeKpiCardProps) {
  const Wrapper = onClick ? "button" : "div";

  return (
    <Wrapper
      type={onClick ? "button" : undefined}
      onClick={onClick}
      className={cn(
        "group relative flex min-h-[118px] flex-col justify-between overflow-hidden rounded-2xl border border-border/70 bg-card px-4 py-3.5 text-start shadow-sm transition",
        onClick
          && "cursor-pointer hover:-translate-y-0.5 hover:border-primary/35 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
      )}
    >
      <span
        aria-hidden
        className={cn("absolute inset-x-0 top-0 h-[3px] bg-gradient-to-r", ACCENT[accent])}
      />
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1">
          <p className="line-clamp-2 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground sm:text-xs">
            {label}
          </p>
          {info ? (
            <TooltipProvider delayDuration={200}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <span
                    role="img"
                    aria-label={info}
                    className="inline-flex text-muted-foreground/70"
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => e.stopPropagation()}
                  >
                    <Info className="size-3.5" />
                  </span>
                </TooltipTrigger>
                <TooltipContent className="max-w-[220px] text-xs">{info}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
          ) : null}
        </div>
        <div className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-muted/60 text-primary transition group-hover:bg-primary/10">
          <Icon className="size-3.5" />
        </div>
      </div>
      <div>
        {loading ? (
          <div className="mt-1 h-7 w-16 animate-pulse rounded bg-muted" />
        ) : (
          <p
            className={cn(
              "text-[1.65rem] font-bold tabular-nums tracking-tight text-foreground",
              unavailable && "text-muted-foreground",
            )}
          >
            {value}
          </p>
        )}
        {trend && !unavailable && !loading ? (
          <p
            className={cn(
              "mt-1 flex items-center gap-0.5 text-[11px] font-medium",
              trend.trendUp ? "text-emerald-600" : "text-rose-600",
            )}
          >
            {trend.trendUp ? (
              <ArrowUpRight className="size-3.5" aria-hidden />
            ) : (
              <ArrowDownRight className="size-3.5" aria-hidden />
            )}
            <span>
              {trend.changePct > 0 ? "+" : ""}
              {trend.changePct.toFixed(0)}%
            </span>
            <span className="ms-1 font-normal text-muted-foreground">{trend.periodLabel}</span>
          </p>
        ) : (
          <p className="mt-1 text-[10px] text-muted-foreground/80">
            {/* spacer keeps card rhythm when no trend */}
            &nbsp;
          </p>
        )}
      </div>
    </Wrapper>
  );
}

export function HomeKpiSkeleton() {
  return (
    <div className="flex min-h-[118px] flex-col justify-between rounded-2xl border border-border/70 bg-card px-4 py-3.5">
      <div className="h-3 w-24 animate-pulse rounded bg-muted" />
      <div className="h-7 w-16 animate-pulse rounded bg-muted" />
    </div>
  );
}
