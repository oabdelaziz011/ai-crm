import { useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { ModulePageHeader } from "@/components/dashboard/module-page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export const RESTAURANT_PAGE_CLASS = "flex w-full min-w-0 flex-col gap-5 text-start";

export const RESTAURANT_SURFACE_CLASS =
  "overflow-hidden rounded-2xl border border-border/60 bg-card shadow-sm";

export const RESTAURANT_TOOLBAR_CLASS =
  "grid gap-3 rounded-2xl border border-border/60 bg-card p-4 sm:grid-cols-2 xl:grid-cols-4";

export function RestaurantPageFrame({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  const { i18n } = useTranslation("common");
  return (
    <div dir={i18n.dir()} className={cn(RESTAURANT_PAGE_CLASS, className)}>
      {children}
    </div>
  );
}

export function RestaurantPageShell({
  title,
  subtitle,
  actions,
  children,
  className,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <RestaurantPageFrame className={className}>
      <ModulePageHeader title={title} subtitle={subtitle} actions={actions} />
      {children}
    </RestaurantPageFrame>
  );
}

export function RestaurantSurface({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <div className={cn(RESTAURANT_SURFACE_CLASS, className)}>{children}</div>;
}

const STATUS_TONE: Record<string, string> = {
  pending: "border-transparent bg-amber-500/15 text-amber-700 dark:text-amber-300",
  new: "border-transparent bg-amber-500/15 text-amber-700 dark:text-amber-300",
  confirmed: "border-transparent bg-sky-500/15 text-sky-700 dark:text-sky-300",
  preparing: "border-transparent bg-sky-500/15 text-sky-700 dark:text-sky-300",
  ready: "border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  ready_for_pickup: "border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  served: "border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  out_for_delivery: "border-transparent bg-violet-500/15 text-violet-700 dark:text-violet-300",
  assigned: "border-transparent bg-violet-500/15 text-violet-700 dark:text-violet-300",
  picked_up: "border-transparent bg-violet-500/15 text-violet-700 dark:text-violet-300",
  unassigned: "border-transparent bg-amber-500/15 text-amber-700 dark:text-amber-300",
  returned: "border-transparent bg-amber-500/15 text-amber-700 dark:text-amber-300",
  delivered: "border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  completed: "border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  cancelled: "border-transparent bg-destructive/15 text-destructive",
  unpaid: "border-transparent bg-muted text-muted-foreground",
  cod_pending: "border-transparent bg-amber-500/15 text-amber-700 dark:text-amber-300",
  cash_pending: "border-transparent bg-amber-500/15 text-amber-700 dark:text-amber-300",
  processing: "border-transparent bg-amber-500/15 text-amber-700 dark:text-amber-300",
  paid: "border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  failed: "border-transparent bg-destructive/15 text-destructive",
  verified: "border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  disconnected: "border-transparent bg-muted text-muted-foreground",
  expired: "border-transparent bg-muted text-muted-foreground",
  refunded: "border-transparent bg-muted text-muted-foreground",
  partially_refunded: "border-transparent bg-amber-500/15 text-amber-700 dark:text-amber-300",
  occupied: "border-transparent bg-amber-500/15 text-amber-800 dark:text-amber-200",
  vacant: "border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  available: "border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  connected: "border-transparent bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  inactive: "border-transparent bg-muted text-muted-foreground",
};

export function RestaurantStatusBadge({
  status,
  label,
}: {
  status: string;
  label: string;
}) {
  return (
    <Badge variant="outline" className={cn("w-fit font-medium", STATUS_TONE[status] ?? "bg-muted text-muted-foreground")}>
      {label}
    </Badge>
  );
}

export function RestaurantTableSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="grid gap-2 p-4">
      {Array.from({ length: rows }).map((_, index) => (
        <Skeleton key={index} className="h-14 w-full rounded-xl" />
      ))}
    </div>
  );
}

export function RestaurantDataTable({
  columns,
  children,
}: {
  columns: string[];
  children: ReactNode;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[44rem] text-start text-sm">
        <thead className="border-b border-border/60 bg-muted/30 text-xs font-semibold text-muted-foreground">
          <tr>
            {columns.map((column) => (
              <th key={column} className="px-4 py-3 text-start font-semibold">{column}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border/50">{children}</tbody>
      </table>
    </div>
  );
}

export function RestaurantFilePicker({
  id,
  accept,
  multiple,
  disabled,
  files,
  onFiles,
  compact = false,
}: {
  id: string;
  accept: string;
  multiple?: boolean;
  disabled?: boolean;
  files: File[];
  onFiles: (files: File[]) => void;
  compact?: boolean;
}) {
  const { t } = useTranslation("common");
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <div className={compact ? "flex min-w-0 items-center gap-2" : "grid gap-2"}>
      <input
        ref={inputRef}
        id={id}
        type="file"
        className="sr-only"
        multiple={multiple}
        accept={accept}
        disabled={disabled}
        onChange={(event) => onFiles(Array.from(event.target.files ?? []))}
      />
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Button type="button" variant="outline" className={compact ? "h-8" : undefined} disabled={disabled} onClick={() => inputRef.current?.click()}>
          {t("restaurantMenu.import.chooseFileButton")}
        </Button>
        <p className="truncate text-xs text-muted-foreground">
          {files.length > 0
            ? t("restaurantMenu.import.filesSelected", { count: files.length })
            : t("restaurantMenu.import.noFileChosen")}
        </p>
      </div>
    </div>
  );
}

export const RESTAURANT_CURRENCIES = [
  "EGP",
  "SAR",
  "AED",
  "USD",
  "EUR",
  "GBP",
  "KWD",
  "QAR",
  "BHD",
  "OMR",
  "JOD",
] as const;
