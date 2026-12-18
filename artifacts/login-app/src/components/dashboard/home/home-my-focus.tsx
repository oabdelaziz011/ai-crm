import type { ElementType } from "react";
import { CheckCircle2, ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { DashboardCard } from "@/components/dashboard/ui";

export type HomeFocusTone = "teal" | "amber" | "rose" | "sky" | "violet";

export type HomeFocusItem = {
  id: string;
  label: string;
  count: number;
  href: string;
  tone: HomeFocusTone;
  icon: ElementType<{ className?: string }>;
  hint?: string;
};

const TONE: Record<HomeFocusTone, { rail: string; chip: string; icon: string }> = {
  teal: {
    rail: "from-primary/80 to-primary/30",
    chip: "border-primary/20 bg-primary/[0.06] hover:bg-primary/10",
    icon: "bg-primary/15 text-primary",
  },
  amber: {
    rail: "from-amber-500 to-amber-300",
    chip: "border-amber-200/70 bg-amber-50/80 hover:bg-amber-100/80 dark:border-amber-500/20 dark:bg-amber-500/10",
    icon: "bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300",
  },
  rose: {
    rail: "from-rose-500 to-rose-300",
    chip: "border-rose-200/70 bg-rose-50/80 hover:bg-rose-100/80 dark:border-rose-500/20 dark:bg-rose-500/10",
    icon: "bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300",
  },
  sky: {
    rail: "from-sky-500 to-sky-300",
    chip: "border-sky-200/70 bg-sky-50/80 hover:bg-sky-100/80 dark:border-sky-500/20 dark:bg-sky-500/10",
    icon: "bg-sky-100 text-sky-700 dark:bg-sky-500/20 dark:text-sky-300",
  },
  violet: {
    rail: "from-violet-500 to-violet-300",
    chip: "border-violet-200/70 bg-violet-50/80 hover:bg-violet-100/80 dark:border-violet-500/20 dark:bg-violet-500/10",
    icon: "bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300",
  },
};

export type HomeMyFocusProps = {
  title: string;
  subtitle?: string;
  items: HomeFocusItem[];
  onNavigate: (href: string) => void;
  emptyLabel: string;
  className?: string;
};

/**
 * Personal focus strip — colorful chips when live; thin clear banner when empty.
 */
export function HomeMyFocus({
  title,
  subtitle,
  items,
  onNavigate,
  emptyLabel,
  className,
}: HomeMyFocusProps) {
  const live = items.filter((i) => i.count > 0);

  if (live.length === 0) {
    return (
      <div
        className={cn(
          "flex min-h-[52px] items-center gap-3 rounded-xl border border-emerald-200/60 bg-emerald-50/70 px-3 py-2.5 dark:border-emerald-500/20 dark:bg-emerald-500/10",
          className,
        )}
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
          <CheckCircle2 className="size-4" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">{emptyLabel}</p>
          {subtitle ? (
            <p className="truncate text-[11px] text-muted-foreground">{subtitle}</p>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <DashboardCard
      className={cn(
        "relative overflow-hidden rounded-2xl border-border/70 p-3.5 shadow-sm",
        className,
      )}
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-y-0 start-0 w-1 bg-gradient-to-b from-primary via-primary/60 to-transparent"
      />
      <div className="mb-2.5 flex items-baseline justify-between gap-2 ps-2">
        <h3 className="text-sm font-semibold tracking-tight text-foreground">{title}</h3>
        {subtitle ? (
          <p className="truncate text-[11px] text-muted-foreground">{subtitle}</p>
        ) : null}
      </div>
      <div className="grid grid-cols-2 gap-2 xl:grid-cols-4">
        {live.slice(0, 4).map((item) => {
          const tone = TONE[item.tone];
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.href)}
              className={cn(
                "group relative flex min-h-[84px] flex-col justify-between overflow-hidden rounded-xl border px-3 py-2.5 text-start transition",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                "hover:-translate-y-0.5 hover:shadow-sm",
                tone.chip,
              )}
            >
              <span
                aria-hidden
                className={cn("absolute inset-x-0 top-0 h-0.5 bg-gradient-to-r", tone.rail)}
              />
              <span className="flex w-full items-center justify-between gap-1">
                <span className={cn("flex size-7 items-center justify-center rounded-lg", tone.icon)}>
                  <Icon className="size-3.5" />
                </span>
                <ChevronRight className="size-3 text-muted-foreground/70 rtl:hidden" aria-hidden />
                <ChevronLeft className="hidden size-3 text-muted-foreground/70 rtl:block" aria-hidden />
              </span>
              <span>
                <span className="block text-xl font-bold tabular-nums tracking-tight text-foreground">
                  {item.count.toLocaleString()}
                </span>
                <span className="mt-0.5 block truncate text-[11px] font-medium text-muted-foreground">
                  {item.label}
                </span>
                {item.hint ? (
                  <span className="mt-0.5 block truncate text-[10px] text-muted-foreground/80">
                    {item.hint}
                  </span>
                ) : null}
              </span>
            </button>
          );
        })}
      </div>
    </DashboardCard>
  );
}
