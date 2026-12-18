import { useEffect, useState } from "react";
import { Loader2, RefreshCw, Save } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { DashboardCard } from "@/components/dashboard/ui";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/lib/supabase";
import { resolveAuthenticatedApiBase } from "@/lib/api-server/normalize-api-base";

type EvolutionProfile = {
  connectionState: string;
  phoneNumber: string | null;
  displayName: string | null;
  about: string | null;
  profilePictureUrl: string | null;
  providerConfirmed: boolean;
  syncedAt: string;
  unsupportedFields: string[];
  lastError: string | null;
  capabilities: Record<string, boolean>;
};

async function postEvolutionProfile(
  path: string,
  body: Record<string, unknown>,
  fallbackError: string,
): Promise<EvolutionProfile> {
  const base = resolveAuthenticatedApiBase();
  if (!base) throw new Error(fallbackError);
  const { data } = await supabase.auth.getSession();
  let firstParty = "";
  try {
    const raw = localStorage.getItem("valueor.first-party.session");
    firstParty = raw ? String((JSON.parse(raw) as { access_token?: string }).access_token ?? "") : "";
  } catch {
    firstParty = "";
  }
  const token = data.session?.access_token || firstParty;
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    credentials: "include",
    body: JSON.stringify(body),
  });
  const payload = (await response.json()) as { profile?: EvolutionProfile; message?: string };
  if (!response.ok || !payload.profile) throw new Error(payload.message ?? fallbackError);
  return payload.profile;
}

function localizeEvolutionProfileError(
  t: (key: string) => string,
  message: string,
): string {
  if (message.includes("not connected")) return t("notifications.whatsapp.settings.evolutionProfile.notConnected");
  if (message.includes("not paired") || message.includes("Scan the QR")) return t("notifications.whatsapp.settings.evolutionProfile.notPaired");
  if (message.includes("lookup failed")) return t("notifications.whatsapp.settings.evolutionProfile.lookupFailed");
  return message;
}

export function WhatsAppEvolutionBusinessProfilePanel({ companyId }: { companyId: string }) {
  const { t } = useTranslation("common");
  const { toast } = useToast();
  const [profile, setProfile] = useState<EvolutionProfile | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [about, setAbout] = useState("");
  const [pictureBase64, setPictureBase64] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await postEvolutionProfile(
        "/whatsapp/evolution/business-profile/get",
        { companyId },
        t("notifications.whatsapp.settings.evolutionProfile.loadFailed"),
      );
      setProfile(next);
      setDisplayName(next.displayName ?? "");
      setAbout(next.about ?? "");
    } catch (err) {
      setError(err instanceof Error ? err.message : t("notifications.whatsapp.settings.evolutionProfile.loadFailed"));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [companyId]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const next = await postEvolutionProfile(
        "/whatsapp/evolution/business-profile/update",
        {
          companyId,
          displayName,
          about,
          ...(pictureBase64 ? { pictureBase64 } : {}),
        },
        t("notifications.whatsapp.settings.evolutionProfile.saveFailed"),
      );
      if (!next.providerConfirmed) {
        throw new Error(t("notifications.whatsapp.settings.evolutionProfile.notConfirmed"));
      }
      setProfile(next);
      setDisplayName(next.displayName ?? "");
      setAbout(next.about ?? "");
      setPictureBase64("");
      toast({ title: t("notifications.whatsapp.settings.evolutionProfile.updated") });
    } catch (err) {
      const message = err instanceof Error ? err.message : t("notifications.whatsapp.settings.evolutionProfile.saveFailed");
      setError(message);
      toast({
        title: t("notifications.whatsapp.settings.evolutionProfile.updateFailed"),
        description: message,
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <DashboardCard className="space-y-4 p-6" data-testid="whatsapp-evolution-business-profile">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">{t("notifications.whatsapp.settings.evolutionProfile.title")}</h3>
        <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
          {t("notifications.whatsapp.settings.businessProfile.sync")}
        </Button>
      </div>
      {loading ? <p className="text-sm text-muted-foreground">{t("notifications.loading")}</p> : null}
      {error ? <p className="text-sm text-rose-600">{error}</p> : null}
      {profile ? (
        <div className="space-y-3 text-sm">
          <p>
            {t("notifications.whatsapp.settings.evolutionProfile.connection", {
              state: profile.connectionState,
              confirmation: profile.providerConfirmed
                ? t("notifications.whatsapp.settings.evolutionProfile.confirmed")
                : t("notifications.whatsapp.settings.evolutionProfile.unconfirmed"),
            })}
          </p>
          <p className="text-xs text-muted-foreground">
            {t("notifications.whatsapp.settings.evolutionProfile.lastSync", { value: profile.syncedAt })}
          </p>
          {profile.lastError ? <p className="text-amber-700">{localizeEvolutionProfileError(t, profile.lastError)}</p> : null}
          <div className="space-y-2">
            <Label>{t("notifications.whatsapp.settings.evolutionProfile.displayName")}</Label>
            <Input value={displayName} onChange={(event) => setDisplayName(event.target.value)} disabled={!profile.providerConfirmed} />
          </div>
          <div className="space-y-2">
            <Label>{t("notifications.whatsapp.settings.evolutionProfile.about")}</Label>
            <Textarea value={about} onChange={(event) => setAbout(event.target.value)} disabled={!profile.providerConfirmed} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="evolution-profile-picture">{t("notifications.whatsapp.settings.evolutionProfile.picture")}</Label>
            <Input
              id="evolution-profile-picture"
              type="file"
              accept="image/jpeg,image/png"
              disabled={!profile.providerConfirmed}
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (!file) {
                  setPictureBase64("");
                  return;
                }
                const reader = new FileReader();
                reader.onload = () => {
                  const value = String(reader.result ?? "");
                  setPictureBase64(value.includes(",") ? value.slice(value.indexOf(",") + 1) : value);
                };
                reader.readAsDataURL(file);
              }}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            {t("notifications.whatsapp.settings.evolutionProfile.unsupported", {
              fields: profile.unsupportedFields.join(", "),
            })}
          </p>
          <Button onClick={() => void save()} disabled={!profile.providerConfirmed || saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            {t("notifications.whatsapp.settings.evolutionProfile.save")}
          </Button>
        </div>
      ) : null}
    </DashboardCard>
  );
}
