import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { useCompanyPermissionAuth } from "@/hooks/billing/use-company-permission-auth";
import { RESTAURANT_RECEIPTS_PRINT, type RestaurantReceiptPayload } from "@/lib/restaurants/restaurant-phase7";
import {
  buildRestaurantReceiptHtml,
  printRestaurantDocument,
  type RestaurantPaperSize,
} from "@/lib/restaurants/restaurant-print";
import { callRestaurantRpc, useRestaurantOpsErrors } from "./restaurant-ops-shared";

export function RestaurantPaperSelect({
  value,
  onChange,
}: {
  value: RestaurantPaperSize;
  onChange: (value: RestaurantPaperSize) => void;
}) {
  const { t } = useTranslation("common");
  return (
    <select
      aria-label={t("restaurantPrint.paper")}
      className="flex h-10 w-36 rounded-md border border-input bg-background px-3 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      value={value}
      onChange={(event) => onChange(event.target.value === "a4" ? "a4" : "80mm")}
    >
      <option value="80mm">{t("restaurantPrint.paper80")}</option>
      <option value="a4">{t("restaurantPrint.paperA4")}</option>
    </select>
  );
}

/** Always reloads the receipt so the printed payment status is the current one. */
export function RestaurantReceiptPrint({ orderId, onBeforePrint }: { orderId: string; onBeforePrint?: () => void }) {
  const { t, i18n } = useTranslation("common");
  const { hasCompanyPermission } = useCompanyPermissionAuth();
  const { showError } = useRestaurantOpsErrors();
  const [paper, setPaper] = useState<RestaurantPaperSize>("80mm");

  const print = useMutation({
    mutationFn: async () => {
      const data = await callRestaurantRpc("restaurant_order_receipt_payload", { p_order_id: orderId });
      if (!data || typeof data !== "object") throw new Error("order_not_found");
      printRestaurantDocument(
        buildRestaurantReceiptHtml(data as RestaurantReceiptPayload, { t, locale: i18n.language, paper }),
      );
    },
    onError: (error: Error) => showError(t("restaurantPrint.failed"), error),
  });

  if (!hasCompanyPermission(RESTAURANT_RECEIPTS_PRINT)) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <RestaurantPaperSelect value={paper} onChange={setPaper} />
      <Button type="button" variant="outline" disabled={print.isPending} onClick={() => { onBeforePrint?.(); print.mutate(); }}>
        {t("restaurantPrint.printReceipt")}
      </Button>
    </div>
  );
}
