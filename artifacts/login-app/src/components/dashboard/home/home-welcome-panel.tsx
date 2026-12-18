import type { ReactNode } from "react";
import { ArrowRight, Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { DashboardCard } from "@/components/dashboard/ui";

export type HomeWelcomeFocusChip = {
  id: string;
  label: string;
  value: string | number;
  onClick?: () => void;
};

export type HomeWelcomePanelProps = {
  dateLabel: string;
  greeting: string;
  subtitle: string;
  companyLabel?: string;
  ctaLabel?: string;
  onCtaClick?: () => void;
  focusChips?: HomeWelcomeFocusChip[];
  trailing?: ReactNode;
  className?: string;
};

/**
 * Designer welcome band — compact hero with optional live focus chips.
 * Target height ~120–150px depending on chips.
 */
export function HomeWelcomePanel({
  dateLabel,
  greeting,
  subtitle,
  companyLabel,
  ctaLabel,
  onCtaClick,
  focusChips,
  trailing,
  className,
}: HomeWelcomePanelProps) {
  const chips = (focusChips ?? []).filter((c) => c.value !== 0 && c.value !== "0");

  return (
    <DashboardCard
      className={cn(
        "relative overflow-hidden rounded-2xl border-primary/15 px-5 py-4 shadow-sm sm:px-6 sm:py-5",
        "bg-[linear-gradient(125deg,hsl(var(--primary)/0.14)_0%,hsl(var(--card))_42%,hsl(var(--card))_100%)]",
        className,
      )}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute -end-16 -top-20 size-56 rounded-full bg-primary/10 blur-3xl"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute -bottom-20 -start-10 size-44 rounded-full bg-sky-500/5 blur-3xl"
      />

      <div className="relative z-[1] flex flex-col gap-3">
        <div className="flex w-full min-w-0 flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <span className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-2xl bg-primary/15 text-primary shadow-sm ring-1 ring-primary/10">
              <Sparkles className="size-4" aria-hidden />
            </span>
            <div className="min-w-0">
              <p className="text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
                {dateLabel}
              </p>
              <h1 className="mt-1 text-xl font-bold leading-tight tracking-tight text-foreground sm:text-[1.35rem]">
                {greeting}
              </h1>
              <p className="mt-1 max-w-2xl text-sm leading-snug text-muted-foreground">
                {companyLabel ? (
                  <span className="font-semibold text-foreground/90">{companyLabel}</span>
                ) : null}
                {companyLabel ? <span className="mx-1.5 text-border">·</span> : null}
                <span>{subtitle}</span>
              </p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {trailing}
            {ctaLabel && onCtaClick ? (
              <Button
                type="button"
                size="sm"
                className="h-9 gap-1.5 rounded-xl px-3.5 text-sm font-semibold shadow-sm"
                onClick={onCtaClick}
              >
                {ctaLabel}
                <ArrowRight className="size-3.5 rtl:rotate-180" aria-hidden />
              </Button>
            ) : null}
          </div>
        </div>

        {chips.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {chips.slice(0, 4).map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={chip.onClick}
                disabled={!chip.onClick}
                className={cn(
                  "inline-flex items-center gap-2 rounded-full border border-primary/15 bg-card/80 px-3 py-1 text-xs shadow-sm backdrop-blur",
                  chip.onClick && "cursor-pointer transition hover:border-primary/40 hover:bg-primary/5",
                )}
              >
                <span className="font-bold tabular-nums text-primary">{chip.value}</span>
                <span className="text-muted-foreground">{chip.label}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </DashboardCard>
  );
}
