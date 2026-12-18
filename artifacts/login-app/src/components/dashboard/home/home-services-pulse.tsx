import type { ElementType } from "react";
import { ChevronLeft, ChevronRight, Package } from "lucide-react";
import { Cell, Pie, PieChart } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { Button } from "@/components/ui/button";
import { DashboardCard } from "@/components/dashboard/ui";
import { cn } from "@/lib/utils";

export type HomeServiceTileTone = "teal" | "amber" | "sky" | "violet" | "rose";

export type HomeServiceTile = {
  id: string;
  label: string;
  value: number | null;
  href: string;
  icon: ElementType<{ className?: string }>;
  tone: HomeServiceTileTone;
};

const TILE_TONE: Record<HomeServiceTileTone, string> = {
  teal: "border-primary/20 bg-primary/[0.06] text-primary",
  amber: "border-amber-200/70 bg-amber-50/80 text-amber-700 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-300",
  sky: "border-sky-200/70 bg-sky-50/80 text-sky-700 dark:border-sky-500/20 dark:bg-sky-500/10 dark:text-sky-300",
  violet: "border-violet-200/70 bg-violet-50/80 text-violet-700 dark:border-violet-500/20 dark:bg-violet-500/10 dark:text-violet-300",
  rose: "border-rose-200/70 bg-rose-50/80 text-rose-700 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-300",
};

const chartConfig = { count: { label: "Count" } };

export type HomeServicesPulseProps = {
  title: string;
  tiles: HomeServiceTile[];
  productsActive: number | null;
  productsInactive: number | null;
  productsTitle: string;
  activeLabel: string;
  inactiveLabel: string;
  emptyCatalogLabel: string;
  manageCatalogLabel: string;
  onManageCatalog: () => void;
  onNavigate: (href: string) => void;
  loading?: boolean;
  className?: string;
};

/**
 * Services pulse — colorful module tiles + products mini-donut (or catalog CTA when empty).
 */
export function HomeServicesPulse({
  title,
  tiles,
  productsActive,
  productsInactive,
  productsTitle,
  activeLabel,
  inactiveLabel,
  emptyCatalogLabel,
  manageCatalogLabel,
  onManageCatalog,
  onNavigate,
  loading,
  className,
}: HomeServicesPulseProps) {
  const active = productsActive ?? 0;
  const inactive = productsInactive ?? 0;
  const known =
    productsActive != null || productsInactive != null;
  const productTotal = known ? active + inactive : null;
  const hasProducts = productTotal != null && productTotal > 0;

  const productData = hasProducts
    ? [
        { key: "active", label: activeLabel, value: active, color: "#07865F" },
        { key: "inactive", label: inactiveLabel, value: inactive, color: "#68737D" },
      ].filter((row) => row.value > 0)
    : [];

  return (
    <DashboardCard
      className={cn("rounded-2xl border-border/70 p-4 shadow-sm", className)}
    >
      <div className="mb-3 flex items-center gap-2">
        <span className="flex size-8 items-center justify-center rounded-xl bg-primary/10 text-primary">
          <Package className="size-4" aria-hidden />
        </span>
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      </div>

      <div className="grid grid-cols-2 gap-2">
        {loading && tiles.length === 0
          ? Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="h-[72px] animate-pulse rounded-xl bg-muted" />
            ))
          : tiles.slice(0, 4).map((tile) => {
              const Icon = tile.icon;
              return (
                <button
                  key={tile.id}
                  type="button"
                  onClick={() => onNavigate(tile.href)}
                  className={cn(
                    "flex min-h-[72px] flex-col justify-between rounded-xl border px-3 py-2.5 text-start transition",
                    "hover:-translate-y-0.5 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    TILE_TONE[tile.tone],
                  )}
                >
                  <span className="flex items-center justify-between gap-1">
                    <Icon className="size-3.5 opacity-90" aria-hidden />
                    <ChevronRight className="size-3 opacity-60 rtl:hidden" aria-hidden />
                    <ChevronLeft className="hidden size-3 opacity-60 rtl:block" aria-hidden />
                  </span>
                  <span>
                    <span className="block text-lg font-bold tabular-nums tracking-tight text-foreground">
                      {tile.value == null ? "—" : tile.value.toLocaleString()}
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] font-medium text-muted-foreground">
                      {tile.label}
                    </span>
                  </span>
                </button>
              );
            })}
      </div>

      <div className="mt-3 rounded-xl border border-border/60 bg-muted/15 p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <p className="text-xs font-semibold text-foreground">{productsTitle}</p>
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto px-0 py-0 text-xs"
            onClick={onManageCatalog}
          >
            {manageCatalogLabel}
          </Button>
        </div>

        {loading && !known ? (
          <div className="h-20 animate-pulse rounded-lg bg-muted" />
        ) : hasProducts ? (
          <div className="flex items-center gap-3">
            <div className="relative shrink-0">
              <ChartContainer config={chartConfig} className="aspect-square h-[88px] w-[88px]">
                <PieChart>
                  <Pie
                    data={productData}
                    dataKey="value"
                    nameKey="label"
                    innerRadius={24}
                    outerRadius={38}
                    paddingAngle={2}
                    strokeWidth={0}
                  >
                    {productData.map((entry) => (
                      <Cell key={entry.key} fill={entry.color} />
                    ))}
                  </Pie>
                  <ChartTooltip content={<ChartTooltipContent />} />
                </PieChart>
              </ChartContainer>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                <span className="text-sm font-bold tabular-nums">{productTotal!.toLocaleString()}</span>
              </div>
            </div>
            <ul className="min-w-0 flex-1 space-y-1.5">
              {productData.map((row) => (
                <li key={row.key} className="flex items-center justify-between gap-2 text-xs">
                  <span className="flex min-w-0 items-center gap-2">
                    <span
                      className="size-2 shrink-0 rounded-full"
                      style={{ backgroundColor: row.color }}
                      aria-hidden
                    />
                    <span className="truncate text-muted-foreground">{row.label}</span>
                  </span>
                  <span className="font-semibold tabular-nums text-foreground">
                    {row.value.toLocaleString()}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="py-2 text-sm leading-snug text-muted-foreground">{emptyCatalogLabel}</p>
        )}
      </div>
    </DashboardCard>
  );
}
