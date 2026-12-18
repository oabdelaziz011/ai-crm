import { BarChart3 } from "lucide-react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import { DashboardCard } from "@/components/dashboard/ui";
import { HomeChartEmpty } from "@/components/dashboard/home/home-chart-empty";

export type HomeBarPoint = { label: string; value: number };

type HomeBookingsBarChartProps = {
  title: string;
  subtitle?: string;
  data: HomeBarPoint[];
  loading?: boolean;
  emptyLabel: string;
};

const chartConfig = {
  value: { label: "Value", color: "hsl(var(--primary))" },
};

const CHART_H = "h-[200px]";

export function HomeBookingsBarChart({
  title,
  subtitle,
  data,
  loading,
  emptyLabel,
}: HomeBookingsBarChartProps) {
  const hasData = data.some((d) => d.value > 0);
  const maxValue = Math.max(...data.map((d) => d.value), 1);
  const total = data.reduce((s, d) => s + d.value, 0);
  const empty = !loading && !hasData;

  return (
    <DashboardCard
      className={`flex h-full flex-col rounded-2xl p-4 shadow-sm ${empty ? "min-h-[120px]" : "min-h-[250px] max-h-[280px]"}`}
    >
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-base font-semibold leading-tight sm:text-lg">{title}</h3>
          {subtitle ? <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">{subtitle}</p> : null}
        </div>
        {!empty ? (
          <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-primary">
            {total.toLocaleString()}
          </span>
        ) : null}
      </div>
      {loading ? (
        <div className={`flex ${CHART_H} items-end gap-2 pb-2`}>
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="flex-1 animate-pulse rounded-t-md bg-muted"
              style={{ height: `${35 + (i % 3) * 18}%` }}
            />
          ))}
        </div>
      ) : empty ? (
        <HomeChartEmpty label={emptyLabel} icon={BarChart3} />
      ) : (
        <ChartContainer config={chartConfig} className={`aspect-auto ${CHART_H} w-full`}>
          <BarChart data={data} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
            <CartesianGrid vertical={false} strokeDasharray="3 3" className="stroke-border/40" />
            <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={6} className="text-[11px]" />
            <YAxis
              allowDecimals={false}
              tickLine={false}
              axisLine={false}
              width={28}
              domain={[0, Math.ceil(maxValue)]}
              tickFormatter={(v) => String(Math.round(Number(v)))}
              className="text-[11px]"
            />
            <ChartTooltip content={<ChartTooltipContent />} />
            <Bar dataKey="value" fill="hsl(var(--primary))" radius={[6, 6, 0, 0]} maxBarSize={42} />
          </BarChart>
        </ChartContainer>
      )}
    </DashboardCard>
  );
}
