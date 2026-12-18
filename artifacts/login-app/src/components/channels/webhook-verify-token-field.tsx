import { useState } from "react";
import { Copy, Eye, EyeOff, Loader2, Sparkles } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { isCopyableWebhookVerifyToken } from "@/lib/channels/webhook-verify-token-field";

type Props = {
  id: string;
  label: string;
  value: string;
  hasStoredToken: boolean;
  onChange: (value: string) => void;
  onGenerate: () => void;
  /** Optional: load the currently stored token for Meta paste without rotating. */
  onRevealStored?: () => Promise<string>;
  hint?: string;
};

/**
 * Masked-by-default webhook verify token control with Copy + Show/Hide.
 * Copy only writes clipboard when the field holds plaintext (never a mask placeholder).
 * Does not log the token.
 */
export function WebhookVerifyTokenField({
  id,
  label,
  value,
  hasStoredToken,
  onChange,
  onGenerate,
  onRevealStored,
  hint,
}: Props) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const [revealed, setRevealed] = useState(false);
  const [copyBusy, setCopyBusy] = useState(false);
  const [revealBusy, setRevealBusy] = useState(false);

  const canCopy = isCopyableWebhookVerifyToken(value);
  const canRevealStored = Boolean(onRevealStored) && hasStoredToken && !canCopy;

  const onReveal = async () => {
    if (!onRevealStored || revealBusy) return;
    setRevealBusy(true);
    try {
      const plaintext = (await onRevealStored()).trim();
      if (!isCopyableWebhookVerifyToken(plaintext)) {
        throw new Error("revealed_token_invalid");
      }
      onChange(plaintext);
      setRevealed(true);
      toast({
        title: t("notifications.webhookVerifyToken.revealed"),
        description: t("notifications.webhookVerifyToken.revealedHint"),
      });
    } catch {
      toast({
        title: t("notifications.webhookVerifyToken.revealFailed"),
        variant: "destructive",
      });
    } finally {
      setRevealBusy(false);
    }
  };

  const onCopy = async () => {
    if (!canCopy) {
      toast({
        title: t("notifications.webhookVerifyToken.copyUnavailable"),
        description: canRevealStored
          ? t("notifications.webhookVerifyToken.copyUnavailableReveal")
          : t("notifications.webhookVerifyToken.copyUnavailableGenerate"),
        variant: "destructive",
      });
      return;
    }
    const plaintext = value.trim();
    setCopyBusy(true);
    try {
      await navigator.clipboard.writeText(plaintext);
      toast({
        title: t("notifications.webhookVerifyToken.copied"),
        description: t("notifications.webhookVerifyToken.copiedHint"),
      });
    } catch {
      toast({
        title: t("notifications.webhookVerifyToken.copyFailed"),
        variant: "destructive",
      });
    } finally {
      setCopyBusy(false);
    }
  };

  return (
    <div className="space-y-2 sm:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" onClick={onGenerate}>
            <Sparkles className="mr-1.5 h-3.5 w-3.5" />
            {t("notifications.webhookVerifyToken.generate")}
          </Button>
          {canRevealStored ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={revealBusy}
              onClick={() => void onReveal()}
              aria-label={t("notifications.webhookVerifyToken.revealAria")}
            >
              {revealBusy ? (
                <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
              ) : (
                <Eye className="mr-1.5 h-3.5 w-3.5" />
              )}
              {t("notifications.webhookVerifyToken.reveal")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!canCopy || copyBusy}
            onClick={() => void onCopy()}
            aria-label={t("notifications.webhookVerifyToken.copyAria")}
          >
            {copyBusy ? (
              <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
            ) : (
              <Copy className="mr-1.5 h-3.5 w-3.5" />
            )}
            {t("notifications.webhookVerifyToken.copy")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!canCopy}
            onClick={() => setRevealed((prev) => !prev)}
            aria-pressed={revealed}
            aria-label={
              revealed
                ? t("notifications.webhookVerifyToken.hideAria")
                : t("notifications.webhookVerifyToken.showAria")
            }
          >
            {revealed ? (
              <EyeOff className="mr-1.5 h-3.5 w-3.5" />
            ) : (
              <Eye className="mr-1.5 h-3.5 w-3.5" />
            )}
            {revealed
              ? t("notifications.webhookVerifyToken.hide")
              : t("notifications.webhookVerifyToken.show")}
          </Button>
        </div>
      </div>
      <Input
        id={id}
        type={revealed && canCopy ? "text" : "password"}
        value={value}
        autoComplete="new-password"
        spellCheck={false}
        placeholder={
          hasStoredToken
            ? t("notifications.webhookVerifyToken.storedPlaceholder")
            : ""
        }
        onChange={(event) => {
          setRevealed(false);
          onChange(event.target.value);
        }}
      />
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
      <p className="text-xs text-muted-foreground">
        {canRevealStored
          ? t("notifications.webhookVerifyToken.copyWorkflowReveal")
          : t("notifications.webhookVerifyToken.copyWorkflowGenerate")}
      </p>
    </div>
  );
}
