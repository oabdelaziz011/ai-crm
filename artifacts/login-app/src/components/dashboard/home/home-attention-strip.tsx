import type { ElementType } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { DashboardCard } from "@/components/dashboard/ui";

export type HomeAttentionTone = "green" | "orange" | "blue" | "violet" | "rose" | "amber";

export type HomeAttentionItem = {
  id: string;
  count: number;
  label: string;
  href: string;
  tone: HomeAttentionTone;
  icon: ElementType<{ className?: string }>;
};

export type HomeAttentionStripProps = {
  items: HomeAttentionItem[];
  onNavigate: (href: string) => void;
  title: string;
  className?: string;
  /** Compact one-line empty (no huge card). */
  emptyLabel?: string;
};

const TONE_CLASSES: Record<HomeAttentionTone, { chip: string; icon: string }> = {
  green: {
    chip: "border-emerald-200/80 bg-emerald-50/90 hover:bg-emerald-100 dark:border-emerald-500/25 dark:bg-emerald-500/10",
    icon: "bg-emerald-100 text-emerald-700 dark:bg-emerald-500/25 dark:text-emerald-300",
  },
  orange: {
    chip: "border-orange-200/80 bg-orange-50/90 hover:bg-orange-100 dark:border-orange-500/25 dark:bg-orange-500/10",
    icon: "bg-orange-100 text-orange-700 dark:bg-orange-500/25 dark:text-orange-300",
  },
  amber: {
    chip: "border-amber-200/80 bg-amber-50/90 hover:bg-amber-100 dark:border-amber-500/25 dark:bg-amber-500/10",
    icon: "bg-amber-100 text-amber-700 dark:bg-amber-500/25 dark:text-amber-300",
  },
  blue: {
    chip: "border-sky-200/80 bg-sky-50/90 hover:bg-sky-100 dark:border-sky-500/25 dark:bg-sky-500/10",
    icon: "bg-sky-100 text-sky-700 dark:bg-sky-500/25 dark:text-sky-300",
  },
  violet: {
    chip: "border-violet-200/80 bg-violet-50/90 hover:bg-violet-100 dark:border-violet-500/25 dark:bg-violet-500/10",
    icon: "bg-violet-100 text-violet-700 dark:bg-violet-500/25 dark:text-violet-300",
  },
  rose: {
    chip: "border-rose-200/80 bg-rose-50/90 hover:bg-rose-100 dark:border-rose-500/25 dark:bg-rose-500/10",
    icon: "bg-rose-100 text-rose-700 dark:bg-rose-500/25 dark:text-rose-300",
  },
};

export function HomeAttentionStrip({
  items,
  onNavigate,
  title,
  className,
  emptyLabel,
}: HomeAttentionStripProps) {
  if (items.length === 0) {
    if (!emptyLabel) return null;
    return (
      <DashboardCard className={cn("rounded-2xl px-4 py-3 shadow-sm", className)}>
        <p className="text-sm text-muted-foreground">{emptyLabel}</p>
      </DashboardCard>
    );
  }

  return (
    <DashboardCard
      className={cn(
        "flex max-h-[180px] flex-col rounded-2xl bg-card p-4 shadow-sm",
        className,
      )}
    >
      <h3 className="mb-2.5 text-sm font-semibold text-foreground">{title}</h3>
      <div className="grid flex-1 grid-cols-2 content-start gap-2 sm:grid-cols-2">
        {items.slice(0, 4).map((item) => {
          const tone = TONE_CLASSES[item.tone];
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.href)}
              className={cn(
                "group flex min-h-[64px] min-w-0 flex-col items-start justify-between gap-1 rounded-xl border px-2.5 py-2 text-start transition-colors",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                tone.chip,
              )}
            >
              <span className="flex w-full items-center justify-between gap-1">
                <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-lg", tone.icon)}>
                  <Icon className="size-3.5" />
                </span>
                <ChevronRight className="size-3 shrink-0 text-muted-foreground/80 rtl:hidden" aria-hidden />
                <ChevronLeft className="hidden size-3 shrink-0 text-muted-foreground/80 rtl:block" aria-hidden />
              </span>
              <span className="text-lg font-bold leading-none tabular-nums tracking-tight text-foreground">
                {item.count.toLocaleString()}
              </span>
              <span className="w-full truncate text-[11px] font-medium text-muted-foreground">
                {item.label}
              </span>
            </button>
          );
        })}
      </div>
    </DashboardCard>
  );
}
