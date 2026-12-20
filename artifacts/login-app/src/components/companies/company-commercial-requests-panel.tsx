import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  useCompanyCommercialRequests,
  useReviewCompanyCommercialRequest,
} from "@/hooks/companies/use-company-commercial-requests";
import { useCompanyPayablePreview } from "@/hooks/companies/use-company-commercial-terms";
import { useCompanyResourceOccupancy } from "@/hooks/billing/use-company-resource-occupancy";
import { formatBillingSubscriptionCurrency } from "@/lib/billing/format";
import { readPayableNumber } from "@/lib/billing/invoice-payment-discount";

export function CompanyCommercialRequestsPanel({ companyId }: { companyId?: string | null }) {
  const { t } = useTranslation("common");
  const requests = useCompanyCommercialRequests(companyId ?? null, "pending", true);
  const review = useReviewCompanyCommercialRequest();
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="space-y-3">
      <div>
        <h2 className="text-base font-semibold">{t("companies.requests.title")}</h2>
        <p className="text-sm text-muted-foreground">{t("companies.requests.subtitle")}</p>
      </div>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {(requests.data ?? []).length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("companies.requests.empty")}</p>
      ) : (
        (requests.data ?? []).map((row) => (
          <RequestReviewCard
            key={row.id}
            companyId={row.company_id}
            companyName={row.company_name}
            requestType={row.request_type}
            target={row.target_key}
            payload={row.payload}
            reason={row.reason}
            note={notes[row.id] ?? ""}
            pending={review.isPending}
            onNote={(value) => setNotes((current) => ({ ...current, [row.id]: value }))}
            onReview={(decision) => {
              setError(null);
              review.mutate(
                { requestId: row.id, decision, note: notes[row.id] ?? "" },
                { onError: (err) => setError(err.message) },
              );
            }}
          />
        ))
      )}
    </div>
  );
}

function RequestReviewCard(props: {
  companyId: string;
  companyName: string | null;
  requestType: string;
  target: string;
  payload: Record<string, unknown>;
  reason: string | null;
  note: string;
  pending: boolean;
  onNote: (value: string) => void;
  onReview: (decision: "approved" | "rejected") => void;
}) {
  const { t } = useTranslation("common");
  const payable = useCompanyPayablePreview(props.companyId, true);
  const occupancy = useCompanyResourceOccupancy(props.companyId, true);
  const currency = typeof payable.data?.currency === "string" ? payable.data.currency : null;

  return (
    <div className="space-y-3 rounded-xl border border-border/60 p-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-medium">{props.companyName || props.companyId}</p>
          <p>
            {t(`companyWorkspace.requests.types.${props.requestType}`)} · {props.target}
            {props.payload?.included_quantity != null || props.payload?.requested_limit != null
              ? ` · ${String(props.payload.included_quantity ?? props.payload.requested_limit)}`
              : ""}
          </p>
          {props.reason ? <p className="text-muted-foreground">{props.reason}</p> : null}
        </div>
        <div className="text-end text-muted-foreground">
          <p>
            {t("companies.commercial.catalogPrice")}:{" "}
            {formatBillingSubscriptionCurrency(readPayableNumber(payable.data?.list_amount), currency)}
          </p>
          <p>
            {t("companies.commercial.agreedPrice")}:{" "}
            {formatBillingSubscriptionCurrency(readPayableNumber(payable.data?.payable_amount), currency)}
          </p>
          <p>
            {t("companyWorkspace.requests.users")}: {occupancy.data?.users?.current_count ?? "—"} / {occupancy.data?.users?.max_allowed ?? "—"}
          </p>
          <p>
            {t("companyWorkspace.requests.branches")}: {occupancy.data?.branches?.current_count ?? "—"} / {occupancy.data?.branches?.max_allowed ?? "—"}
          </p>
        </div>
      </div>
      {props.requestType === "package_upgrade" ? (
        <p className="text-muted-foreground">{t("companies.requests.upgradeApprovalNote")}</p>
      ) : null}
      <textarea
        className="min-h-16 w-full rounded-md border border-border bg-background px-3 py-2"
        value={props.note}
        placeholder={t("companies.requests.note")}
        onChange={(event) => props.onNote(event.target.value)}
      />
      <div className="flex gap-2">
        <Button type="button" disabled={props.pending} onClick={() => props.onReview("approved")}>
          {t("companies.requests.approve")}
        </Button>
        <Button type="button" variant="outline" disabled={props.pending} onClick={() => props.onReview("rejected")}>
          {t("companies.requests.reject")}
        </Button>
      </div>
    </div>
  );
}
