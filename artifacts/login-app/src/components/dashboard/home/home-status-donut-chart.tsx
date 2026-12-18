import { PieChart as PieIcon } from "lucide-react";
import { Cell, Pie, PieChart } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { DashboardCard } from "@/components/dashboard/ui";
import { HomeChartEmpty } from "@/components/dashboard/home/home-chart-empty";

export type HomeStatusSegment = {
  key: string;
  label: string;
  count: number;
  amount?: number;
};

type HomeStatusDonutChartProps = {
  title: string;
  subtitle?: string;
  segments: HomeStatusSegment[];
  loading?: boolean;
  emptyLabel: string;
  totalLabel: string;
  /** Prefer amount totals when present. */
  useAmount?: boolean;
  amountFormatter?: (value: number) => string;
};

const COLORS = ["#07865F", "#3689CE", "#E99A27", "#DC4545", "#7C3AED", "#68737D", "#0EA5E9"];

const chartConfig = {
  value: { label: "Value" },
};

export function HomeStatusDonutChart({
  title,
  subtitle,
  segments,
  loading,
  emptyLabel,
  totalLabel,
  useAmount,
  amountFormatter,
}: HomeStatusDonutChartProps) {
  const data = segments
    .map((s) => ({
      ...s,
      value: useAmount ? Number(s.amount ?? 0) : s.count,
    }))
    .filter((s) => s.value > 0);
  const total = data.reduce((sum, row) => sum + row.value, 0);
  const empty = !loading && (total <= 0 || data.length === 0);
  const fmt = amountFormatter ?? ((v: number) => v.toLocaleString());

  return (
    <DashboardCard
      className={`flex h-full flex-col rounded-[18px] p-4 shadow-sm sm:p-5 ${empty ? "min-h-[160px]" : "min-h-[240px]"}`}
    >
      <div className="mb-2">
        <h3 className="text-base font-semibold leading-tight sm:text-lg">{title}</h3>
        {subtitle ? <p className="mt-0.5 text-xs text-muted-foreground sm:text-sm">{subtitle}</p> : null}
      </div>
      {loading ? (
        <div className="flex h-[160px] items-center justify-center">
          <div className="size-24 animate-pulse rounded-full bg-muted" />
        </div>
      ) : empty ? (
        <HomeChartEmpty label={emptyLabel} icon={PieIcon} />
      ) : (
        <div className="flex min-h-[168px] flex-1 flex-col items-center gap-3 sm:flex-row sm:items-center">
          <div className="relative shrink-0">
            <ChartContainer config={chartConfig} className="aspect-square h-[140px] w-[140px]">
              <PieChart>
                <Pie
                  data={data}
                  dataKey="value"
                  nameKey="label"
                  innerRadius={42}
                  outerRadius={64}
                  paddingAngle={2}
                  strokeWidth={0}
                >
                  {data.map((entry, index) => (
                    <Cell key={entry.key} fill={COLORS[index % COLORS.length]} />
                  ))}
                </Pie>
                <ChartTooltip
                  content={
                    <ChartTooltipContent
                      formatter={(value) => (useAmount ? fmt(Number(value)) : Number(value).toLocaleString())}
                    />
                  }
                />
              </PieChart>
            </ChartContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-[10px] text-muted-foreground">{totalLabel}</span>
              <span className="text-sm font-semibold tabular-nums">
                {useAmount ? fmt(total) : total.toLocaleString()}
              </span>
            </div>
          </div>
          <ul className="w-full min-w-0 space-y-1.5 text-sm">
            {data.map((row, index) => (
              <li key={row.key} className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ background: COLORS[index % COLORS.length] }}
                    aria-hidden
                  />
                  <span className="truncate text-muted-foreground">{row.label}</span>
                </span>
                <span className="shrink-0 font-semibold tabular-nums">
                  {useAmount ? fmt(row.value) : row.count.toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </DashboardCard>
  );
}
