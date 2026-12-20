import { useMyProfile } from "@/hooks/use-my-profile";
import { useTranslation } from "react-i18next";
import { ProfilePersonalForm } from "@/components/profile/profile-personal-form";
import { DashboardCard, DashboardErrorBanner, DashboardTableSkeleton } from "@/components/dashboard/ui";

export function SettingsPersonalProfilePage() {
  const { t } = useTranslation("common");
  const { data: profile, isLoading, isFetching, error } = useMyProfile();
  // Auth bootstrap seeds a partial profile without email, phone, job title, or department.
  const profileReady = Boolean(profile?.id && profile.email);

  if (isLoading || (isFetching && !profileReady)) {
    return (
      <DashboardCard className="p-6">
        <DashboardTableSkeleton rows={6} />
      </DashboardCard>
    );
  }

  if (error || !profileReady || !profile) {
    return <DashboardErrorBanner message={error?.message ?? t("profiles.loadFailed")} />;
  }

  return <ProfilePersonalForm profile={profile} />;
}
