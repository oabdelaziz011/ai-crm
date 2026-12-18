import type { ElementType } from "react";
import { ChevronLeft, ChevronRight, MessageSquare } from "lucide-react";
import { Cell, Pie, PieChart } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { Button } from "@/components/ui/button";
import { DashboardCard } from "@/components/dashboard/ui";
import { cn } from "@/lib/utils";

export type HomeInboxPreviewRow = {
  id: string;
  label: string;
  icon: ElementType<{ className?: string }>;
  href?: string;
  subtitle?: string;
  meta?: string;
  unread?: boolean;
  timeLabel?: string;
  iconClassName?: string;
};

export type HomeInboxChannelSegment = {
  channel: string;
  label: string;
  count: number;
};

export type HomeInboxStatusSegment = {
  key: string;
  label: string;
  count: number;
};

const CHANNEL_COLORS: Record<string, string> = {
  whatsapp: "#25D366",
  web: "#07865F",
  email: "#3689CE",
  other: "#68737D",
};

const STATUS_COLORS = ["#E99A27", "#3689CE", "#07865F", "#7C3AED", "#DC4545", "#68737D", "#0EA5E9"];

const chartConfig = { count: { label: "Count" } };

export type HomeInboxCommandProps = {
  title: string;
  channelTitle: string;
  statusTitle?: string;
  previewRows: HomeInboxPreviewRow[];
  channelSegments: HomeInboxChannelSegment[];
  statusSegments?: HomeInboxStatusSegment[];
  unreadTotal?: number | null;
  loading?: boolean;
  emptyPreviewLabel: string;
  emptyChannelLabel: string;
  totalLabel: string;
  footerLabel: string;
  onFooterClick: () => void;
  onRowClick?: (row: HomeInboxPreviewRow) => void;
  className?: string;
};

/**
 * Inbox command center — colorful channel/status donuts + compact preview list.
 */
export function HomeInboxCommand({
  title,
  channelTitle,
  statusTitle,
  previewRows,
  channelSegments,
  statusSegments = [],
  unreadTotal,
  loading,
  emptyPreviewLabel,
  emptyChannelLabel,
  totalLabel,
  footerLabel,
  onFooterClick,
  onRowClick,
  className,
}: HomeInboxCommandProps) {
  const channels = channelSegments.filter((s) => s.count > 0);
  const channelTotal = channels.reduce((sum, row) => sum + row.count, 0);
  const statuses = statusSegments.filter((s) => s.count > 0);
  const statusTotal = statuses.reduce((sum, row) => sum + row.count, 0);
  const preview = previewRows.slice(0, 3);
  const showStatus = statuses.length > 0;

  return (
    <DashboardCard
      className={cn("relative overflow-hidden rounded-2xl border-border/70 p-4 shadow-sm", className)}
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-700 dark:text-sky-300">
            <MessageSquare className="size-4" aria-hidden />
          </span>
          <h3 className="truncate text-sm font-semibold text-foreground">{title}</h3>
        </div>
        {unreadTotal != null && unreadTotal > 0 ? (
          <span className="shrink-0 rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-amber-800 dark:text-amber-300">
            {unreadTotal.toLocaleString()}
          </span>
        ) : null}
      </div>

      <div
        className={cn(
          "grid gap-3",
          showStatus ? "lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]" : "lg:grid-cols-[140px_minmax(0,1fr)]",
        )}
      >
        {/* Channel + optional status donuts */}
        <div className={cn("grid gap-3", showStatus ? "grid-cols-2" : "grid-cols-1")}>
          <MiniDonut
            title={channelTitle}
            loading={loading}
            emptyLabel={emptyChannelLabel}
            totalLabel={totalLabel}
            total={channelTotal}
            data={channels.map((row) => ({
              key: row.channel,
              label: row.label,
              value: row.count,
              color: CHANNEL_COLORS[row.channel] ?? CHANNEL_COLORS.other,
            }))}
          />
          {showStatus ? (
            <MiniDonut
              title={statusTitle ?? "Status"}
              loading={loading}
              emptyLabel={emptyChannelLabel}
              totalLabel={totalLabel}
              total={statusTotal}
              data={statuses.map((row, index) => ({
                key: row.key,
                label: row.label,
                value: row.count,
                color: STATUS_COLORS[index % STATUS_COLORS.length],
              }))}
            />
          ) : null}
        </div>

        {/* Preview list */}
        <div className="min-w-0 rounded-xl border border-border/60 bg-muted/15 p-2.5">
          {loading && preview.length === 0 ? (
            <div className="space-y-2" aria-busy="true">
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="h-10 animate-pulse rounded-lg bg-muted" />
              ))}
            </div>
          ) : preview.length === 0 ? (
            <p className="px-1 py-6 text-center text-sm text-muted-foreground">{emptyPreviewLabel}</p>
          ) : (
            <ul className="divide-y divide-border/50">
              {preview.map((row) => {
                const Icon = row.icon;
                return (
                  <li key={row.id}>
                    <button
                      type="button"
                      onClick={() => onRowClick?.(row)}
                      className="flex w-full items-center gap-2 rounded-lg px-1.5 py-2 text-start transition hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span
                        className={cn(
                          "flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary",
                          row.iconClassName,
                        )}
                      >
                        <Icon className="size-3.5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-2">
                          <span
                            className={cn(
                              "truncate text-xs font-medium",
                              row.unread ? "text-foreground" : "text-foreground/90",
                            )}
                          >
                            {row.label}
                          </span>
                          {row.timeLabel ? (
                            <span className="shrink-0 text-[10px] text-muted-foreground">
                              {row.timeLabel}
                            </span>
                          ) : null}
                        </span>
                        {row.subtitle ? (
                          <span className="mt-0.5 block truncate text-[11px] text-muted-foreground">
                            {row.subtitle}
                          </span>
                        ) : null}
                        {row.meta ? (
                          <span className="mt-0.5 block truncate text-[10px] text-muted-foreground/80">
                            {row.meta}
                          </span>
                        ) : null}
                      </span>
                      {row.unread ? (
                        <span className="size-2 shrink-0 rounded-full bg-amber-500" aria-hidden />
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      <div className="mt-3 border-t border-border/60 pt-2.5">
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
    </DashboardCard>
  );
}

type MiniDonutDatum = {
  key: string;
  label: string;
  value: number;
  color: string;
};

function MiniDonut({
  title,
  loading,
  emptyLabel,
  totalLabel,
  total,
  data,
}: {
  title: string;
  loading?: boolean;
  emptyLabel: string;
  totalLabel: string;
  total: number;
  data: MiniDonutDatum[];
}) {
  if (loading && data.length === 0) {
    return (
      <div className="flex flex-col items-center rounded-xl border border-border/60 bg-card/60 p-2">
        <p className="mb-1 w-full truncate text-[11px] font-medium text-muted-foreground">{title}</p>
        <div className="size-[96px] animate-pulse rounded-full bg-muted" />
      </div>
    );
  }

  if (total <= 0 || data.length === 0) {
    return (
      <div className="flex min-h-[132px] flex-col items-center justify-center rounded-xl border border-dashed border-border/60 bg-muted/10 p-3 text-center">
        <p className="mb-1 text-[11px] font-medium text-muted-foreground">{title}</p>
        <p className="text-xs text-muted-foreground">{emptyLabel}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col rounded-xl border border-border/60 bg-card/60 p-2">
      <p className="mb-1 truncate text-[11px] font-medium text-muted-foreground">{title}</p>
      <div className="relative mx-auto">
        <ChartContainer config={chartConfig} className="aspect-square h-[100px] w-[100px]">
          <PieChart>
            <Pie
              data={data}
              dataKey="value"
              nameKey="label"
              innerRadius={28}
              outerRadius={44}
              paddingAngle={2}
              strokeWidth={0}
            >
              {data.map((entry) => (
                <Cell key={entry.key} fill={entry.color} />
              ))}
            </Pie>
            <ChartTooltip content={<ChartTooltipContent />} />
          </PieChart>
        </ChartContainer>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <span className="text-sm font-bold tabular-nums text-foreground">{total.toLocaleString()}</span>
          <span className="text-[9px] text-muted-foreground">{totalLabel}</span>
        </div>
      </div>
      <ul className="mt-1 space-y-0.5">
        {data.slice(0, 3).map((row) => (
          <li key={row.key} className="flex items-center justify-between gap-1 text-[10px]">
            <span className="flex min-w-0 items-center gap-1.5">
              <span
                className="size-1.5 shrink-0 rounded-full"
                style={{ backgroundColor: row.color }}
                aria-hidden
              />
              <span className="truncate text-muted-foreground">{row.label}</span>
            </span>
            <span className="shrink-0 font-semibold tabular-nums text-foreground">
              {row.value.toLocaleString()}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
