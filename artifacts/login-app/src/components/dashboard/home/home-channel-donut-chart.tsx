import { MessageSquare } from "lucide-react";
import { Cell, Pie, PieChart } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { DashboardCard } from "@/components/dashboard/ui";
import { HomeChartEmpty } from "@/components/dashboard/home/home-chart-empty";

export type HomeChannelSegment = {
  channel: string;
  label: string;
  count: number;
};

type HomeChannelDonutChartProps = {
  title: string;
  segments: HomeChannelSegment[];
  loading?: boolean;
  emptyLabel: string;
  totalLabel: string;
};

function colorForChannel(channel: string, index: number): string {
  const key = channel.toLowerCase();
  if (key.includes("whatsapp") || key === "wa") return "#25D366";
  if (key.includes("email") || key === "mail") return "#3689CE";
  if (key.includes("web") || key.includes("site") || key.includes("chat") || key === "widget") {
    return "#07865F";
  }
  if (key.includes("instagram") || key.includes("phone") || key.includes("messenger")) {
    return "#E99A27";
  }
  const fallback = ["#07865F", "#3689CE", "#E99A27", "#68737D", "#7C3AED", "#DC4545"];
  return fallback[index % fallback.length];
}

const chartConfig = {
  count: { label: "Count" },
};

export function HomeChannelDonutChart({
  title,
  segments,
  loading,
  emptyLabel,
  totalLabel,
}: HomeChannelDonutChartProps) {
  const total = segments.reduce((s, row) => s + row.count, 0);
  const data = segments.filter((s) => s.count > 0);
  const empty = !loading && (total <= 0 || data.length === 0);

  return (
    <DashboardCard
      className={`flex h-full flex-col rounded-[18px] p-4 shadow-sm sm:p-5 ${empty ? "min-h-[180px]" : "min-h-[240px]"}`}
    >
      <h3 className="mb-2 text-base font-semibold leading-tight sm:text-lg">{title}</h3>
      {loading ? (
        <div className="flex h-[160px] items-center justify-center">
          <div className="size-24 animate-pulse rounded-full bg-muted" />
        </div>
      ) : empty ? (
        <HomeChartEmpty label={emptyLabel} icon={MessageSquare} />
      ) : (
        <div className="flex min-h-[168px] flex-1 flex-col items-center gap-3 sm:flex-row sm:items-center">
          <div className="relative shrink-0">
            <ChartContainer config={chartConfig} className="aspect-square h-[140px] w-[140px]">
              <PieChart>
                <Pie
                  data={data}
                  dataKey="count"
                  nameKey="label"
                  innerRadius={42}
                  outerRadius={64}
                  paddingAngle={2}
                  strokeWidth={0}
                >
                  {data.map((entry, index) => (
                    <Cell key={entry.channel} fill={colorForChannel(entry.channel, index)} />
                  ))}
                </Pie>
                <ChartTooltip content={<ChartTooltipContent />} />
              </PieChart>
            </ChartContainer>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-base font-bold tabular-nums sm:text-lg">{total.toLocaleString()}</span>
              <span className="text-[10px] text-muted-foreground">{totalLabel}</span>
            </div>
          </div>
          <ul className="w-full min-w-0 flex-1 space-y-1.5">
            {data.map((row, index) => {
              const pct = total > 0 ? Math.round((row.count / total) * 100) : 0;
              return (
                <li key={row.channel} className="flex items-center justify-between gap-2 text-sm">
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className="size-2.5 shrink-0 rounded-full"
                      style={{ backgroundColor: colorForChannel(row.channel, index) }}
                    />
                    <span className="truncate text-muted-foreground">{row.label}</span>
                  </span>
                  <span className="shrink-0 tabular-nums text-foreground">
                    <span className="font-semibold">{row.count.toLocaleString()}</span>
                    <span className="ms-1.5 text-muted-foreground">{pct}%</span>
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </DashboardCard>
  );
}
