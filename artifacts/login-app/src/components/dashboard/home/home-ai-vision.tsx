import { ChevronLeft, ChevronRight, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { DashboardCard } from "@/components/dashboard/ui";
import type { HomeAiSuggestionSeverity } from "@/lib/dashboard/home/derive-home-ai-suggestions";

export type HomeAiVisionItem = {
  id: string;
  severity: HomeAiSuggestionSeverity;
  title: string;
  body: string;
  ctaLabel: string;
  href: string;
};

const SEVERITY: Record<
  HomeAiSuggestionSeverity,
  { rail: string; chip: string; dot: string }
> = {
  warning: {
    rail: "from-amber-500 to-amber-300",
    chip: "border-amber-200/70 bg-amber-50/70 dark:border-amber-500/20 dark:bg-amber-500/10",
    dot: "bg-amber-500",
  },
  info: {
    rail: "from-sky-500 to-sky-300",
    chip: "border-sky-200/70 bg-sky-50/70 dark:border-sky-500/20 dark:bg-sky-500/10",
    dot: "bg-sky-500",
  },
  success: {
    rail: "from-emerald-500 to-emerald-300",
    chip: "border-emerald-200/70 bg-emerald-50/70 dark:border-emerald-500/20 dark:bg-emerald-500/10",
    dot: "bg-emerald-500",
  },
};

export type HomeAiVisionProps = {
  title: string;
  subtitle?: string;
  items: HomeAiVisionItem[];
  onNavigate: (href: string) => void;
  askAiLabel?: string;
  onAskAi?: () => void;
  /** `wide` = full-bleed row with multi-column suggestion tiles */
  layout?: "stack" | "wide";
  className?: string;
};

/**
 * AI Vision — permission-scoped deterministic suggestions for the home services column.
 */
export function HomeAiVision({
  title,
  subtitle,
  items,
  onNavigate,
  askAiLabel,
  onAskAi,
  layout = "stack",
  className,
}: HomeAiVisionProps) {
  const wide = layout === "wide";
  return (
    <DashboardCard
      className={cn(
        "relative overflow-hidden rounded-2xl border-primary/15 p-4 shadow-sm",
        "bg-[linear-gradient(145deg,hsl(var(--primary)/0.10)_0%,hsl(var(--card))_48%,hsl(var(--card))_100%)]",
        wide && "w-full p-4 sm:p-5",
        className,
      )}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute -end-10 -top-12 size-36 rounded-full bg-primary/10 blur-3xl"
      />

      <div className="relative z-[1] mb-3 flex items-start gap-2.5">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-primary/15 text-primary shadow-sm ring-1 ring-primary/10">
          <Sparkles className="size-4" aria-hidden />
        </span>
        <div className="min-w-0">
          <h3
            className={cn(
              "font-semibold tracking-tight text-foreground",
              wide ? "text-base sm:text-lg" : "text-sm",
            )}
          >
            {title}
          </h3>
          {subtitle ? (
            <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground sm:text-xs">
              {subtitle}
            </p>
          ) : null}
        </div>
      </div>

      <ul
        className={cn(
          "relative z-[1]",
          wide
            ? "grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3"
            : "space-y-2",
        )}
      >
        {items.map((item) => {
          const tone = SEVERITY[item.severity];
          return (
            <li key={item.id}>
              <button
                type="button"
                onClick={() => onNavigate(item.href)}
                className={cn(
                  "group relative flex h-full w-full flex-col gap-1.5 overflow-hidden rounded-xl border px-3 py-2.5 text-start transition",
                  "hover:-translate-y-0.5 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  tone.chip,
                )}
              >
                <span
                  aria-hidden
                  className={cn("absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r", tone.rail)}
                />
                <span className="flex items-start justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2">
                    <span className={cn("mt-0.5 size-1.5 shrink-0 rounded-full", tone.dot)} />
                    <span className="truncate text-xs font-semibold text-foreground sm:text-sm">
                      {item.title}
                    </span>
                  </span>
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/70 rtl:hidden" aria-hidden />
                  <ChevronLeft className="hidden size-3.5 shrink-0 text-muted-foreground/70 rtl:block" aria-hidden />
                </span>
                <span className="line-clamp-2 text-[11px] leading-snug text-muted-foreground sm:text-xs">
                  {item.body}
                </span>
                <span className="text-[11px] font-semibold text-primary">{item.ctaLabel}</span>
              </button>
            </li>
          );
        })}
      </ul>

      {askAiLabel && onAskAi ? (
        <div className="relative z-[1] mt-3 border-t border-border/60 pt-2.5">
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto min-h-0 gap-1 px-0 py-0 text-sm"
            onClick={onAskAi}
          >
            {askAiLabel}
            <ChevronRight className="size-3.5 rtl:hidden" aria-hidden />
            <ChevronLeft className="hidden size-3.5 rtl:block" aria-hidden />
          </Button>
        </div>
      ) : null}
    </DashboardCard>
  );
}
