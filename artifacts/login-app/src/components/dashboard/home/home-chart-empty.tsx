import type { ElementType } from "react";
import { BarChart3 } from "lucide-react";

/** Compact polished empty state for analytics cards — avoids huge blank chart areas. */
export function HomeChartEmpty({
  label,
  icon: Icon = BarChart3,
}: {
  label: string;
  icon?: ElementType<{ className?: string }>;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-3 py-6 text-center">
      <span className="flex size-10 items-center justify-center rounded-full bg-muted/80 text-muted-foreground">
        <Icon className="size-5" aria-hidden />
      </span>
      <p className="max-w-[16rem] text-xs leading-snug text-muted-foreground">{label}</p>
    </div>
  );
}
