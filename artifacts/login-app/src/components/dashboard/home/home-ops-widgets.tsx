import { ChevronLeft, ChevronRight } from "lucide-react";
import type { ElementType, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { DashboardCard } from "@/components/dashboard/ui";

/** Any icon component accepting `className` (e.g. a lucide-react icon). */
type IconComponent = ElementType<{ className?: string }>;

function WidgetCard({
  title,
  badge,
  children,
  footerLabel,
  onFooterClick,
  className,
  compact,
}: {
  title: string;
  badge?: string;
  children: ReactNode;
  footerLabel?: string;
  onFooterClick?: () => void;
  className?: string;
  compact?: boolean;
}) {
  return (
    <DashboardCard
      className={cn(
        "flex h-full flex-col rounded-2xl bg-card p-4 shadow-sm",
        compact ? "min-h-0" : "min-h-0",
        className,
      )}
    >
      <div className="mb-3 flex min-h-[1.5rem] items-center justify-between gap-2">
        <h3 className="truncate text-base font-semibold text-foreground">{title}</h3>
        {badge ? (
          <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-primary">
            {badge}
          </span>
        ) : null}
      </div>
      <div className="min-h-0 flex-1">{children}</div>
      {footerLabel && onFooterClick ? (
        <div className="mt-3 border-t border-border/60 pt-3">
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto min-h-0 gap-1 px-0 py-0 text-sm"
            onClick={onFooterClick}
          >
            {footerLabel}
            <ChevronRight className="size-3.5 rtl:hidden" aria-hidden />
            <ChevronLeft className="hidden size-3.5 rtl:block" aria-hidden />
          </Button>
        </div>
      ) : null}
    </DashboardCard>
  );
}

function ListSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <div className="space-y-2" aria-busy="true">
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-2">
          <div className="size-7 shrink-0 animate-pulse rounded-md bg-muted" />
          <div className="h-3 flex-1 animate-pulse rounded bg-muted" />
        </div>
      ))}
    </div>
  );
}

function EmptyState({ label, actionLabel, onAction }: { label: string; actionLabel?: string; onAction?: () => void }) {
  return (
    <div className="flex h-full min-h-[88px] flex-col items-center justify-center gap-2 px-2 py-3">
      <p className="text-center text-sm leading-snug text-muted-foreground">{label}</p>
      {actionLabel && onAction ? (
        <Button type="button" variant="outline" size="sm" className="h-8" onClick={onAction}>
          {actionLabel}
        </Button>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Quick actions grid                                                         */
/* -------------------------------------------------------------------------- */

export type HomeQuickActionTone = "teal" | "sky" | "amber" | "violet" | "rose";

export type HomeQuickAction = {
  id: string;
  label: string;
  href?: string;
  icon: IconComponent;
  onClick?: () => void;
  tone?: HomeQuickActionTone;
};

export type HomeQuickActionsGridProps = {
  title: string;
  actions: HomeQuickAction[];
  onNavigate?: (href: string) => void;
};

const ACTION_TONE: Record<HomeQuickActionTone, string> = {
  teal: "bg-primary/15 text-primary",
  sky: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  amber: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  violet: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  rose: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
};

const ACTION_TONE_CYCLE: HomeQuickActionTone[] = ["teal", "sky", "amber", "violet"];

export function HomeQuickActionsGrid({ title, actions, onNavigate }: HomeQuickActionsGridProps) {
  const list = actions.slice(0, 4);
  return (
    <WidgetCard title={title} compact>
      <div className="flex flex-col gap-1.5">
        {list.map((action, index) => {
          const Icon = action.icon;
          const tone = action.tone ?? ACTION_TONE_CYCLE[index % ACTION_TONE_CYCLE.length];
          return (
            <button
              key={action.id}
              type="button"
              title={action.label}
              onClick={() => {
                if (action.onClick) action.onClick();
                else if (action.href && onNavigate) onNavigate(action.href);
              }}
              className="flex min-h-[44px] w-full items-center gap-3 rounded-xl border border-border/70 bg-card px-3 py-2 text-start transition hover:border-primary/35 hover:bg-primary/[0.03] hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span
                className={cn(
                  "flex size-8 shrink-0 items-center justify-center rounded-xl",
                  ACTION_TONE[tone],
                )}
              >
                <Icon className="size-3.5" />
              </span>
              <span className="min-w-0 flex-1 truncate text-sm font-medium leading-snug text-foreground">
                {action.label}
              </span>
              <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/70 rtl:hidden" aria-hidden />
              <ChevronLeft className="hidden size-3.5 shrink-0 text-muted-foreground/70 rtl:block" aria-hidden />
            </button>
          );
        })}
      </div>
    </WidgetCard>
  );
}

/* -------------------------------------------------------------------------- */
/* Today's appointments                                                       */
/* -------------------------------------------------------------------------- */

export type HomeAppointmentItem = {
  id: string;
  time: string;
  title: string;
  subtitle?: string;
  statusLabel?: string;
  href?: string;
};

export type HomeTodayAppointmentsProps = {
  title: string;
  items: HomeAppointmentItem[];
  loading?: boolean;
  emptyLabel: string;
  footerLabel?: string;
  onFooterClick?: () => void;
  onItemClick?: (item: HomeAppointmentItem) => void;
};

export function HomeTodayAppointments({
  title,
  items,
  loading,
  emptyLabel,
  footerLabel,
  onFooterClick,
  onItemClick,
}: HomeTodayAppointmentsProps) {
  return (
    <WidgetCard
      title={title}
      footerLabel={items.length > 0 ? footerLabel : undefined}
      onFooterClick={items.length > 0 ? onFooterClick : undefined}
      compact={items.length === 0}
    >
      {loading ? (
        <ListSkeleton />
      ) : items.length === 0 ? (
        <EmptyState label={emptyLabel} actionLabel={footerLabel} onAction={onFooterClick} />
      ) : (
        <ul className="divide-y divide-border/60">
          {items.map((item) => {
            const content = (
              <>
                <span className="w-12 shrink-0 rounded-md bg-primary/10 px-1.5 py-1 text-center text-[11px] font-semibold tabular-nums text-primary">
                  {item.time}
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-xs font-medium text-foreground">{item.title}</span>
                  {item.subtitle ? (
                    <span className="truncate text-[11px] text-muted-foreground">{item.subtitle}</span>
                  ) : null}
                </span>
                {item.statusLabel ? (
                  <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                    {item.statusLabel}
                  </span>
                ) : null}
              </>
            );
            return (
              <li key={item.id}>
                {onItemClick ? (
                  <button
                    type="button"
                    onClick={() => onItemClick(item)}
                    className="flex w-full items-center gap-2 py-2 text-start hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {content}
                  </button>
                ) : (
                  <div className="flex items-center gap-2 py-2">{content}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </WidgetCard>
  );
}

/* -------------------------------------------------------------------------- */
/* Unified inbox list                                                         */
/* -------------------------------------------------------------------------- */

export type HomeInboxChannelRow = {
  id: string;
  label: string;
  count: number;
  icon: IconComponent;
  iconClassName?: string;
  href?: string;
  subtitle?: string;
  timeLabel?: string;
  meta?: string;
  unread?: boolean;
};

export type HomeInboxChannelSummaryProps = {
  title: string;
  rows: HomeInboxChannelRow[];
  unreadTotal?: number | null;
  loading?: boolean;
  emptyLabel: string;
  footerLabel?: string;
  onFooterClick?: () => void;
  onRowClick?: (row: HomeInboxChannelRow) => void;
};

export function HomeInboxChannelSummary({
  title,
  rows,
  unreadTotal,
  loading,
  emptyLabel,
  footerLabel,
  onFooterClick,
  onRowClick,
}: HomeInboxChannelSummaryProps) {
  return (
    <WidgetCard
      title={title}
      badge={unreadTotal != null && unreadTotal > 0 ? unreadTotal.toLocaleString() : undefined}
      footerLabel={footerLabel}
      onFooterClick={onFooterClick}
      compact
      className="max-h-[240px]"
    >
      {loading ? (
        <ListSkeleton />
      ) : rows.length === 0 ? (
        <EmptyState label={emptyLabel} actionLabel={footerLabel} onAction={onFooterClick} />
      ) : (
        <ul className="divide-y divide-border/60">
          {rows.map((row) => {
            const Icon = row.icon;
            const content = (
              <>
                <span
                  className={cn(
                    "flex size-8 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary",
                    row.iconClassName,
                  )}
                >
                  <Icon className="size-3.5" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-center justify-between gap-2">
                    <span className={cn("truncate text-xs font-medium sm:text-sm", row.unread ? "text-foreground" : "text-foreground/90")}>
                      {row.label}
                    </span>
                    {row.timeLabel ? (
                      <span className="shrink-0 text-[11px] text-muted-foreground">{row.timeLabel}</span>
                    ) : null}
                  </span>
                  {row.subtitle ? (
                    <span className="truncate text-[11px] text-muted-foreground">{row.subtitle}</span>
                  ) : null}
                  {row.meta ? (
                    <span className="truncate text-[10px] text-muted-foreground/90">{row.meta}</span>
                  ) : null}
                </span>
                {row.unread ? (
                  <span className="size-2 shrink-0 rounded-full bg-primary" aria-hidden />
                ) : null}
              </>
            );
            return (
              <li key={row.id}>
                {onRowClick ? (
                  <button
                    type="button"
                    onClick={() => onRowClick(row)}
                    className="flex w-full items-center gap-2 py-2.5 text-start hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {content}
                  </button>
                ) : (
                  <div className="flex items-center gap-2 py-2.5">{content}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </WidgetCard>
  );
}

/* -------------------------------------------------------------------------- */
/* Latest activity                                                            */
/* -------------------------------------------------------------------------- */

export type HomeActivityTone = "teal" | "sky" | "amber" | "violet" | "rose";

export type HomeActivityItem = {
  id: string;
  title: string;
  timeLabel: string;
  icon?: IconComponent;
  href?: string;
  tone?: HomeActivityTone;
};

export type HomeLatestActivityListProps = {
  title: string;
  items: HomeActivityItem[];
  loading?: boolean;
  emptyLabel: string;
  footerLabel?: string;
  onFooterClick?: () => void;
  onItemClick?: (item: HomeActivityItem) => void;
};

const ACTIVITY_TONE: Record<HomeActivityTone, string> = {
  teal: "bg-primary/15 text-primary",
  sky: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  amber: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  violet: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  rose: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
};

export function HomeLatestActivityList({
  title,
  items,
  loading,
  emptyLabel,
  footerLabel,
  onFooterClick,
  onItemClick,
}: HomeLatestActivityListProps) {
  return (
    <WidgetCard
      title={title}
      footerLabel={items.length > 0 ? footerLabel : undefined}
      onFooterClick={items.length > 0 ? onFooterClick : undefined}
      compact
      className="overflow-hidden"
    >
      {loading ? (
        <ListSkeleton />
      ) : items.length === 0 ? (
        <EmptyState label={emptyLabel} />
      ) : (
        <ul className="relative max-h-[200px] space-y-0.5 overflow-y-auto overflow-x-hidden pe-1 before:absolute before:inset-y-2 before:start-[15px] before:w-px before:bg-border/70">
          {items.map((item) => {
            const Icon = item.icon;
            const tone = item.tone ?? "teal";
            const content = (
              <>
                {Icon ? (
                  <span
                    className={cn(
                      "relative z-[1] flex size-7 shrink-0 items-center justify-center rounded-full ring-2 ring-card",
                      ACTIVITY_TONE[tone],
                    )}
                  >
                    <Icon className="size-3.5" />
                  </span>
                ) : (
                  <span
                    className={cn(
                      "relative z-[1] mx-2 size-2.5 shrink-0 rounded-full ring-2 ring-card",
                      tone === "amber"
                        ? "bg-amber-500"
                        : tone === "sky"
                          ? "bg-sky-500"
                          : tone === "violet"
                            ? "bg-violet-500"
                            : tone === "rose"
                              ? "bg-rose-500"
                              : "bg-primary",
                    )}
                  />
                )}
                <span
                  className="min-w-0 flex-1 truncate text-xs text-foreground"
                  title={item.title}
                >
                  {item.title}
                </span>
                <span className="shrink-0 whitespace-nowrap text-[11px] text-muted-foreground">
                  {item.timeLabel}
                </span>
              </>
            );
            return (
              <li key={item.id} className="min-w-0">
                {onItemClick ? (
                  <button
                    type="button"
                    onClick={() => onItemClick(item)}
                    className="flex w-full min-w-0 items-center gap-2 overflow-hidden rounded-lg px-0.5 py-1.5 text-start hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {content}
                  </button>
                ) : (
                  <div className="flex min-w-0 items-center gap-2 overflow-hidden px-0.5 py-1.5">
                    {content}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </WidgetCard>
  );
}

/* -------------------------------------------------------------------------- */
/* Follow-ups / pending tasks                                                 */
/* -------------------------------------------------------------------------- */

export type HomeFollowUpItem = {
  id: string;
  title: string;
  subtitle?: string;
  priorityLabel?: string;
  href?: string;
  icon?: IconComponent;
};

export type HomeFollowUpsListProps = {
  title: string;
  items: HomeFollowUpItem[];
  loading?: boolean;
  emptyLabel: string;
  footerLabel?: string;
  onFooterClick?: () => void;
  onItemClick?: (item: HomeFollowUpItem) => void;
};

export function HomeFollowUpsList({
  title,
  items,
  loading,
  emptyLabel,
  footerLabel,
  onFooterClick,
  onItemClick,
}: HomeFollowUpsListProps) {
  return (
    <WidgetCard
      title={title}
      badge={items.length > 0 ? items.length.toLocaleString() : undefined}
      footerLabel={items.length > 0 ? footerLabel : undefined}
      onFooterClick={items.length > 0 ? onFooterClick : undefined}
      compact={items.length === 0}
    >
      {loading ? (
        <ListSkeleton />
      ) : items.length === 0 ? (
        <EmptyState label={emptyLabel} />
      ) : (
        <ul className="divide-y divide-border/60">
          {items.map((item) => {
            const Icon = item.icon;
            const content = (
              <>
                {Icon ? (
                  <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-amber-500/10 text-amber-700 dark:text-amber-300">
                    <Icon className="size-3.5" />
                  </span>
                ) : null}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-xs font-medium text-foreground">{item.title}</span>
                  {item.subtitle ? (
                    <span className="truncate text-[11px] text-muted-foreground">{item.subtitle}</span>
                  ) : null}
                </span>
                {item.priorityLabel ? (
                  <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">
                    {item.priorityLabel}
                  </span>
                ) : null}
              </>
            );
            return (
              <li key={item.id}>
                {onItemClick ? (
                  <button
                    type="button"
                    onClick={() => onItemClick(item)}
                    className="flex w-full items-center gap-2 py-2 text-start hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {content}
                  </button>
                ) : (
                  <div className="flex items-center gap-2 py-2">{content}</div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </WidgetCard>
  );
}
