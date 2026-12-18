import { useId } from "react";
import { TrendingUp } from "lucide-react";
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import { DashboardCard } from "@/components/dashboard/ui";
import { HomeChartEmpty } from "@/components/dashboard/home/home-chart-empty";
import type { MonthlyPoint } from "@/lib/dashboard/executive-metrics";

type HomeRevenueAreaChartProps = {
  title: string;
  subtitle?: string;
  data: MonthlyPoint[];
  loading?: boolean;
  emptyLabel: string;
  valueFormatter: (value: number) => string;
};

const chartConfig = {
  value: { label: "Value", color: "hsl(var(--primary))" },
};

const CHART_H = "h-[200px]";

export function HomeRevenueAreaChart({
  title,
  subtitle,
  data,
  loading,
  emptyLabel,
  valueFormatter,
}: HomeRevenueAreaChartProps) {
  const gradId = useId().replace(/:/g, "");
  const hasData = data.some((d) => d.value > 0);
  const maxValue = Math.max(...data.map((d) => d.value), 1);
  const empty = !loading && !hasData;

  return (
    <DashboardCard
      className={`flex h-full flex-col rounded-2xl p-4 shadow-sm ${empty ? "min-h-[120px]" : "min-h-[250px] max-h-[280px]"}`}
    >
      <div className="mb-2">
        <h3 className="text-base font-semibold leading-tight sm:text-lg">{title}</h3>
        {subtitle ? <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">{subtitle}</p> : null}
      </div>
      {loading ? (
        <div className={`flex ${CHART_H} items-end gap-2 pb-2`}>
          {Array.from({ length: 7 }).map((_, i) => (
            <div
              key={i}
              className="flex-1 animate-pulse rounded-t-md bg-muted"
              style={{ height: `${30 + (i % 3) * 20}%` }}
            />
          ))}
        </div>
      ) : empty ? (
        <HomeChartEmpty label={emptyLabel} icon={TrendingUp} />
      ) : (
        <ChartContainer config={chartConfig} className={`aspect-auto ${CHART_H} w-full`}>
          <AreaChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity={0.3} />
                <stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-border/40" />
            <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={6} className="text-[11px]" />
            <YAxis
              tickLine={false}
              axisLine={false}
              width={40}
              domain={[0, Math.ceil(maxValue)]}
              tickFormatter={(v) =>
                Number(v) >= 1000 ? `${Math.round(Number(v) / 1000)}k` : String(Math.round(Number(v)))
              }
              className="text-[11px]"
            />
            <ChartTooltip
              content={
                <ChartTooltipContent formatter={(value) => valueFormatter(Number(value))} />
              }
            />
            <Area
              type="monotone"
              dataKey="value"
              stroke="hsl(var(--primary))"
              strokeWidth={2}
              fill={`url(#${gradId})`}
              dot={false}
              activeDot={{ r: 3, strokeWidth: 0 }}
            />
          </AreaChart>
        </ChartContainer>
      )}
    </DashboardCard>
  );
}
