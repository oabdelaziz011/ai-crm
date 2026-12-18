import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import { DashboardCard } from "@/components/dashboard/ui";
import type { MonthlyPoint } from "@/lib/dashboard/executive-metrics";
import type { ReactNode } from "react";

type ExecutiveTrendChartProps = {
  chartId: string;
  title: string;
  subtitle?: string;
  icon?: ReactNode;
  data: MonthlyPoint[];
  loading?: boolean;
  valueFormatter?: (value: number) => string;
  emptyLabel: string;
  color?: string;
};

const chartConfig = {
  value: {
    label: "Value",
    color: "hsl(var(--primary))",
  },
};

export function ExecutiveTrendChart({
  title,
  subtitle,
  icon,
  data,
  loading,
  valueFormatter = (v) => String(v),
  emptyLabel,
  color = "hsl(var(--primary))",
  chartId,
}: ExecutiveTrendChartProps) {
  const gradientId = `exec-fill-${chartId}`;
  const hasData = data.some((point) => point.value > 0);
  const maxValue = Math.max(...data.map((d) => d.value), 1);
  const yMax = Math.max(1, Math.ceil(maxValue));
  const integerAxis = data.every((point) => Number.isInteger(point.value));

  const formatTick = (v: number) => {
    if (v >= 1000) return `${Math.round(v / 1000)}k`;
    if (integerAxis) return String(Math.round(v));
    return Number(v).toLocaleString(undefined, { maximumFractionDigits: 0 });
  };

  return (
    <DashboardCard className="flex h-full flex-col p-3 md:p-4">
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold">
            {icon}
            <span className="truncate">{title}</span>
          </h3>
          {subtitle && (
            <p className="mt-0.5 truncate text-[11px] text-muted-foreground">{subtitle}</p>
          )}
        </div>
      </div>

      {loading ? (
        <div className="flex flex-1 items-end gap-2 pb-4">
          {Array.from({ length: 7 }).map((_, i) => (
            <div
              key={i}
              className="flex-1 animate-pulse rounded-t-md bg-muted"
              style={{ height: `${30 + (i % 3) * 20}%` }}
            />
          ))}
        </div>
      ) : !hasData ? (
        <div className="flex flex-1 items-center justify-center py-8">
          <p className="text-sm text-muted-foreground">{emptyLabel}</p>
        </div>
      ) : (
        <ChartContainer config={chartConfig} className="aspect-auto h-[160px] w-full">
          <AreaChart data={data} margin={{ top: 6, right: 4, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity={0.28} />
                <stop offset="100%" stopColor={color} stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-border/40" />
            <XAxis
              dataKey="label"
              tickLine={false}
              axisLine={false}
              tickMargin={6}
              className="text-[11px]"
            />
            <YAxis
              tickLine={false}
              axisLine={false}
              tickMargin={6}
              width={36}
              allowDecimals={!integerAxis}
              domain={[0, yMax]}
              tickFormatter={formatTick}
              className="text-[11px]"
            />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  formatter={(value) => valueFormatter(Number(value))}
                  labelFormatter={(label) => label}
                />
              }
            />
            <Area
              type="monotone"
              dataKey="value"
              stroke={color}
              strokeWidth={2}
              fill={`url(#${gradientId})`}
              dot={false}
              activeDot={{ r: 3, strokeWidth: 0 }}
            />
          </AreaChart>
        </ChartContainer>
      )}
    </DashboardCard>
  );
}
