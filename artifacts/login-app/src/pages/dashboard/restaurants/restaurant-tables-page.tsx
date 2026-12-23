import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { EnterpriseEmptyState } from "@/components/enterprise";
import { Armchair } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { restaurantRpcRows } from "@/lib/restaurants/restaurant-menu";
import {
  RESTAURANT_POS_MANAGE,
  RESTAURANT_TABLES_MANAGE,
  RESTAURANT_TABLES_VIEW,
  type RestaurantTableRow,
} from "@/lib/restaurants/restaurant-phase7";
import {
  callRestaurantRpc,
  RESTAURANT_SELECT_CLASS,
  RestaurantBranchSelect,
  RestaurantPageHeader,
  RestaurantQueryError,
  useRestaurantBranches,
  useRestaurantOpsErrors,
  useRestaurantPageAccess,
  useRestaurantPageGate,
} from "./restaurant-ops-shared";
import { RestaurantReceiptPrint } from "./restaurant-receipt-print";
import { RestaurantPageFrame, RestaurantStatusBadge, RestaurantSurface } from "./restaurant-ui";

const TABLES_KEY = "restaurant-tables";
const CAPACITY_PRESETS = ["2", "4", "6", "8"];
const TABLES_PAGE_SIZE = 8;

export function RestaurantTablesPage() {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { showError } = useRestaurantOpsErrors();
  const access = useRestaurantPageAccess([RESTAURANT_TABLES_VIEW, RESTAURANT_TABLES_MANAGE, RESTAURANT_POS_MANAGE]);
  const { companyId } = access;
  const canManage = access.can(RESTAURANT_TABLES_MANAGE);
  const canClose = canManage || access.can(RESTAURANT_POS_MANAGE);
  const ready = Boolean(companyId) && access.isReady && access.canView;
  const branchState = useRestaurantBranches(companyId, ready);
  const { branchId } = branchState;

  const [editId, setEditId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [capacity, setCapacity] = useState("2");
  const [active, setActive] = useState(true);
  const [settleTable, setSettleTable] = useState<RestaurantTableRow | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<"cash" | "terminal">("cash");
  const [receiptOrderId, setReceiptOrderId] = useState<string | null>(null);
  const [occupancyFilter, setOccupancyFilter] = useState<"all" | "vacant" | "occupied">("all");
  const [page, setPage] = useState(1);

  const tablesQuery = useQuery({
    queryKey: [TABLES_KEY, companyId, branchId],
    enabled: ready && Boolean(branchId),
    refetchInterval: 15_000,
    queryFn: async () =>
      restaurantRpcRows<RestaurantTableRow>(
        await callRestaurantRpc("restaurant_table_list", { p_branch_id: branchId }),
      ),
  });

  const resetForm = () => {
    setEditId(null);
    setName("");
    setCapacity("2");
    setActive(true);
  };

  const onSettled = () => queryClient.invalidateQueries({ queryKey: [TABLES_KEY, companyId] });

  const save = useMutation({
    mutationFn: () => callRestaurantRpc("restaurant_table_save", {
      p_id: editId === "new" ? null : editId,
      p_branch_id: branchId,
      p_name: name.trim(),
      p_capacity: Number(capacity),
      p_is_active: active,
    }),
    onSuccess: () => {
      resetForm();
      toast({ title: t("restaurantTables.saved") });
    },
    onError: (error: Error) => showError(t("restaurantTables.saveFailed"), error),
    onSettled,
  });

  const settle = useMutation({
    mutationFn: (tableId: string) => callRestaurantRpc("restaurant_table_settle", {
      p_table_id: tableId,
      p_payment_method: paymentMethod,
    }) as Promise<{ order_id?: string | null }>,
    onSuccess: (result) => {
      toast({ title: t("restaurantTables.closed") });
      setSettleTable(null);
      if (result?.order_id) setReceiptOrderId(result.order_id);
    },
    onError: (error: Error) => showError(t("restaurantTables.closeFailed"), error),
    onSettled,
  });

  const tables = tablesQuery.data ?? [];
  const counts = useMemo(() => ({
    vacant: tables.filter((table) => table.is_active && table.occupancy === "vacant").length,
    occupied: tables.filter((table) => table.occupancy === "occupied").length,
    inactive: tables.filter((table) => !table.is_active).length,
  }), [tables]);

  const gate = useRestaurantPageGate(access);
  if (gate) return <RestaurantPageFrame>{gate}</RestaurantPageFrame>;

  const filteredTables = tables.filter((table) => {
    if (occupancyFilter === "vacant") return table.is_active && table.occupancy === "vacant";
    if (occupancyFilter === "occupied") return table.occupancy === "occupied";
    return true;
  });
  const pageCount = Math.max(1, Math.ceil(filteredTables.length / TABLES_PAGE_SIZE));
  const safePage = Math.min(page, pageCount);
  const start = (safePage - 1) * TABLES_PAGE_SIZE;
  const pageTables = filteredTables.slice(start, start + TABLES_PAGE_SIZE);
  const from = filteredTables.length === 0 ? 0 : start + 1;
  const to = Math.min(start + TABLES_PAGE_SIZE, filteredTables.length);
  const validCapacity = /^\d+$/.test(capacity) && Number(capacity) >= 1 && Number(capacity) <= 200;

  const tone = (table: RestaurantTableRow) => {
    if (!table.is_active) return "border-border/50 bg-muted/40";
    if (table.occupancy === "occupied") return "border-amber-500/40 bg-amber-500/10";
    return "border-emerald-500/30 bg-emerald-500/10";
  };

  return (
    <RestaurantPageFrame>
      <RestaurantPageHeader
        title={t("restaurantTables.title")}
        subtitle={t("restaurantTables.subtitle")}
        actions={canManage && branchId ? (
          <Button type="button" onClick={() => { resetForm(); setEditId("new"); }}>{t("restaurantTables.newTitle")}</Button>
        ) : null}
      />
      <RestaurantBranchSelect
        id="restaurant-tables-branch"
        state={{
          ...branchState,
          setBranchId: (next) => {
            resetForm();
            setOccupancyFilter("all");
            setPage(1);
            branchState.setBranchId(next);
          },
        }}
      />

      <div className="grid gap-3 sm:grid-cols-3">
        <RestaurantSurface className="p-4">
          <p className="text-sm text-muted-foreground">{t("restaurantTables.occupancy.vacant")}</p>
          <p className="text-2xl font-semibold">{counts.vacant}</p>
        </RestaurantSurface>
        <RestaurantSurface className="p-4">
          <p className="text-sm text-muted-foreground">{t("restaurantTables.occupancy.occupied")}</p>
          <p className="text-2xl font-semibold">{counts.occupied}</p>
        </RestaurantSurface>
        <RestaurantSurface className="p-4">
          <p className="text-sm text-muted-foreground">{t("restaurantTables.inactive")}</p>
          <p className="text-2xl font-semibold">{counts.inactive}</p>
        </RestaurantSurface>
      </div>

      <RestaurantSurface className="grid gap-3 p-4">
        <h2 className="text-lg font-semibold">{t("restaurantTables.list")}</h2>
        <RestaurantQueryError error={tablesQuery.error} />
        <div className="grid max-w-xs gap-1">
          <Label htmlFor="restaurant-tables-occupancy">{t("restaurantTables.filterLabel")}</Label>
          <select
            id="restaurant-tables-occupancy"
            className={RESTAURANT_SELECT_CLASS}
            value={occupancyFilter}
            onChange={(event) => {
              setOccupancyFilter(event.target.value as typeof occupancyFilter);
              setPage(1);
            }}
          >
            <option value="all">{t("restaurantTables.filterAll")}</option>
            <option value="vacant">{t("restaurantTables.occupancy.vacant")}</option>
            <option value="occupied">{t("restaurantTables.occupancy.occupied")}</option>
          </select>
        </div>
        {tablesQuery.isSuccess && filteredTables.length === 0 ? (
          <EnterpriseEmptyState compact icon={<Armchair className="size-6" aria-hidden />} title={tables.length === 0 ? t("restaurantTables.empty") : t("restaurantTables.filterEmpty")} description={t("restaurantTables.subtitle")} />
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {pageTables.map((table) => (
            <article
              key={table.id}
              className={`grid gap-3 rounded-2xl border p-4 shadow-sm ${tone(table)}`}
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-lg font-semibold">{table.name}</p>
                  <p className="text-sm text-muted-foreground">
                    {t("restaurantTables.seats", { count: table.capacity })}
                  </p>
                </div>
                <Armchair className="size-5 text-muted-foreground" aria-hidden />
              </div>
              <RestaurantStatusBadge
                status={table.is_active ? table.occupancy : "inactive"}
                label={table.is_active ? t(`restaurantTables.occupancy.${table.occupancy}`) : t("restaurantTables.inactive")}
              />
              <div className="flex flex-wrap gap-2">
                {canManage ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setEditId(table.id);
                      setName(table.name);
                      setCapacity(String(table.capacity));
                      setActive(table.is_active);
                    }}
                  >
                    {t("restaurantTables.edit")}
                  </Button>
                ) : null}
                {canClose && table.occupancy === "occupied" ? (
                  <Button type="button" onClick={() => { setPaymentMethod("cash"); setSettleTable(table); }}>
                    {t("restaurantTables.settle")}
                  </Button>
                ) : null}
              </div>
            </article>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <p className="text-sm text-muted-foreground">
            {t("restaurantTables.pageCount", { from, to, total: filteredTables.length })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" disabled={safePage <= 1} onClick={() => setPage(safePage - 1)}>
              {t("restaurantTables.prevPage")}
            </Button>
            {Array.from({ length: pageCount }, (_, index) => index + 1).map((pageNumber) => (
              <Button
                key={pageNumber}
                type="button"
                size="sm"
                variant={pageNumber === safePage ? "default" : "outline"}
                onClick={() => setPage(pageNumber)}
              >
                {pageNumber}
              </Button>
            ))}
            <Button type="button" variant="outline" size="sm" disabled={safePage >= pageCount} onClick={() => setPage(safePage + 1)}>
              {t("restaurantTables.nextPage")}
            </Button>
          </div>
        </div>
      </RestaurantSurface>

      <Dialog open={Boolean(editId)} onOpenChange={(open) => { if (!open) resetForm(); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editId && editId !== "new" ? t("restaurantTables.editTitle") : t("restaurantTables.newTitle")}</DialogTitle>
          </DialogHeader>
          <section className="grid gap-4">
            <p className="text-sm text-muted-foreground">{t("restaurantTables.formHint")}</p>
            <div className="grid gap-2">
              <Label htmlFor="restaurant-table-name">{t("restaurantTables.name")}</Label>
              <Input id="restaurant-table-name" maxLength={60} value={name} onChange={(event) => setName(event.target.value)} placeholder={t("restaurantTables.nameHint")} />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="restaurant-table-capacity">{t("restaurantTables.capacity")}</Label>
              <div className="flex flex-wrap gap-2">
                {CAPACITY_PRESETS.map((preset) => (
                  <Button key={preset} type="button" size="sm" variant={capacity === preset ? "default" : "outline"} onClick={() => setCapacity(preset)}>
                    {preset}
                  </Button>
                ))}
              </div>
              <Input
                id="restaurant-table-capacity"
                inputMode="numeric"
                value={capacity}
                onChange={(event) => setCapacity(event.target.value)}
              />
            </div>
            <div className="flex items-center justify-between gap-4 rounded-xl border border-border/60 px-3 py-2">
              <div>
                <Label htmlFor="restaurant-table-active">{t("restaurantTables.active")}</Label>
                <p className="text-xs text-muted-foreground">{t("restaurantTables.activeHint")}</p>
              </div>
              <Switch id="restaurant-table-active" checked={active} onCheckedChange={setActive} />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="button" disabled={save.isPending || !name.trim() || !validCapacity} onClick={() => save.mutate()}>
                {t("restaurantTables.save")}
              </Button>
              {editId ? (
                <Button type="button" variant="outline" onClick={resetForm}>{t("restaurantTables.cancel")}</Button>
              ) : null}
            </div>
          </section>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(settleTable)} onOpenChange={(open) => { if (!open) setSettleTable(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("restaurantTables.settleTitle", { name: settleTable?.name ?? "" })}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3">
            <p className="text-sm text-muted-foreground">{t("restaurantTables.settleHint")}</p>
            <Label htmlFor="restaurant-table-pay">{t("restaurantPos.paymentMethod")}</Label>
            <select
              id="restaurant-table-pay"
              className={RESTAURANT_SELECT_CLASS}
              value={paymentMethod}
              onChange={(event) => setPaymentMethod(event.target.value as "cash" | "terminal")}
            >
              <option value="cash">{t("restaurantOps.paymentMethods.cash")}</option>
              <option value="terminal">{t("restaurantOps.paymentMethods.terminal")}</option>
            </select>
            <Button type="button" disabled={settle.isPending || !settleTable} onClick={() => settleTable && settle.mutate(settleTable.id)}>
              {t("restaurantTables.settle")}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(receiptOrderId)} onOpenChange={(open) => { if (!open) setReceiptOrderId(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("restaurantPos.printAsk")}</DialogTitle>
          </DialogHeader>
          {receiptOrderId ? <RestaurantReceiptPrint orderId={receiptOrderId} /> : null}
        </DialogContent>
      </Dialog>
    </RestaurantPageFrame>
  );
}

export default RestaurantTablesPage;
