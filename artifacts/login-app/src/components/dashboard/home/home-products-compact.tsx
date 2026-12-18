import { Package } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DashboardCard } from "@/components/dashboard/ui";

export type HomeProductsCompactProps = {
  title: string;
  totalLabel: string;
  activeLabel: string;
  inactiveLabel: string;
  total: number | null;
  active: number | null;
  inactive: number | null;
  loading?: boolean;
  unavailableLabel?: string;
  viewLabel: string;
  onView: () => void;
};

export function HomeProductsCompact({
  title,
  totalLabel,
  activeLabel,
  inactiveLabel,
  total,
  active,
  inactive,
  loading,
  unavailableLabel,
  viewLabel,
  onView,
}: HomeProductsCompactProps) {
  const resolvedTotal =
    total != null
      ? total
      : active != null || inactive != null
        ? Number(active ?? 0) + Number(inactive ?? 0)
        : null;

  return (
    <DashboardCard className="flex max-h-[240px] flex-col rounded-2xl p-4 shadow-sm">
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Package className="size-4" aria-hidden />
          </span>
          <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        </div>
        <Button type="button" variant="link" size="sm" className="h-auto px-0 py-0 text-sm" onClick={onView}>
          {viewLabel}
        </Button>
      </div>
      {loading ? (
        <div className="grid grid-cols-3 gap-2">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="h-16 animate-pulse rounded-xl bg-muted" />
          ))}
        </div>
      ) : resolvedTotal == null && active == null ? (
        <p className="py-4 text-center text-sm text-muted-foreground">
          {unavailableLabel ?? "—"}
        </p>
      ) : (
        <div className="grid grid-cols-3 gap-2">
          <Stat label={totalLabel} value={resolvedTotal} />
          <Stat label={activeLabel} value={active} />
          <Stat label={inactiveLabel} value={inactive} />
        </div>
      )}
    </DashboardCard>
  );
}

function Stat({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="rounded-xl border border-border/70 bg-muted/20 px-2.5 py-3 text-center">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="mt-1 text-xl font-semibold tabular-nums text-foreground">
        {value == null ? "—" : value.toLocaleString()}
      </p>
    </div>
  );
}
