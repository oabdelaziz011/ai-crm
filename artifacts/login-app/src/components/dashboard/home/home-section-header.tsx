import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type HomeSectionHeaderProps = {
  eyebrow?: string;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
};

/** Compact editorial section header for the home dashboard. */
export function HomeSectionHeader({
  eyebrow,
  title,
  description,
  action,
  className,
}: HomeSectionHeaderProps) {
  return (
    <div className={cn("mb-3 flex flex-wrap items-end justify-between gap-2", className)}>
      <div className="min-w-0">
        {eyebrow ? (
          <p className="mb-0.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-primary/80">
            {eyebrow}
          </p>
        ) : null}
        <h2 className="text-[15px] font-semibold tracking-tight text-foreground sm:text-base">
          {title}
        </h2>
        {description ? (
          <p className="mt-0.5 max-w-2xl text-[11px] leading-snug text-muted-foreground sm:text-xs">
            {description}
          </p>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
