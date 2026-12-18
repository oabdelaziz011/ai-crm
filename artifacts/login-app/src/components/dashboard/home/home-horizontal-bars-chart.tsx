import { BarChart3 } from "lucide-react";
import { Bar, BarChart, CartesianGrid, LabelList, XAxis, YAxis } from "recharts";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import { DashboardCard } from "@/components/dashboard/ui";
import { HomeChartEmpty } from "@/components/dashboard/home/home-chart-empty";

export type HomeHorizontalBarPoint = {
  label: string;
  value: number;
  secondary?: number;
};

type HomeHorizontalBarsChartProps = {
  title: string;
  subtitle?: string;
  data: HomeHorizontalBarPoint[];
  loading?: boolean;
  emptyLabel: string;
  valueFormatter?: (value: number) => string;
  badgeLabel?: string;
  tall?: boolean;
};

const chartConfig = {
  value: { label: "Value", color: "hsl(var(--primary))" },
};

export function HomeHorizontalBarsChart({
  title,
  subtitle,
  data,
  loading,
  emptyLabel,
  valueFormatter,
  badgeLabel,
  tall,
}: HomeHorizontalBarsChartProps) {
  const hasData = data.some((d) => d.value > 0 || (d.secondary ?? 0) > 0);
  const empty = !loading && !hasData;
  const chartH = tall ? "h-[220px]" : "h-[168px]";
  const fmt = valueFormatter ?? ((v: number) => v.toLocaleString());

  return (
    <DashboardCard
      className={`flex h-full flex-col rounded-[18px] p-4 shadow-sm sm:p-5 ${empty ? "min-h-[160px]" : tall ? "min-h-[280px]" : "min-h-[240px]"}`}
    >
      <div className="mb-2 flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-base font-semibold leading-tight sm:text-lg">{title}</h3>
          {subtitle ? <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">{subtitle}</p> : null}
        </div>
        {badgeLabel && !empty ? (
          <span className="shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-primary">
            {badgeLabel}
          </span>
        ) : null}
      </div>
      {loading ? (
        <div className={`flex ${chartH} flex-col justify-center gap-3`}>
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-4 animate-pulse rounded bg-muted" style={{ width: `${55 + i * 10}%` }} />
          ))}
        </div>
      ) : empty ? (
        <HomeChartEmpty label={emptyLabel} icon={BarChart3} />
      ) : (
        <ChartContainer config={chartConfig} className={`aspect-auto ${chartH} w-full`}>
          <BarChart
            data={data}
            layout="vertical"
            margin={{ top: 4, right: 36, left: 4, bottom: 0 }}
          >
            <CartesianGrid horizontal={false} strokeDasharray="3 3" className="stroke-border/40" />
            <XAxis type="number" hide domain={[0, "dataMax"]} />
            <YAxis
              type="category"
              dataKey="label"
              width={88}
              tickLine={false}
              axisLine={false}
              className="text-[11px]"
            />
            <ChartTooltip
              content={
                <ChartTooltipContent
                  formatter={(value) => fmt(Number(value))}
                />
              }
            />
            <Bar dataKey="value" fill="hsl(var(--primary))" radius={[0, 6, 6, 0]} maxBarSize={22}>
              <LabelList
                dataKey="value"
                position="right"
                className="fill-foreground text-[10px]"
                formatter={(v: number) => fmt(Number(v))}
              />
            </Bar>
          </BarChart>
        </ChartContainer>
      )}
    </DashboardCard>
  );
}
