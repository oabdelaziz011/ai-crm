export type MobileDownloadConfig = {
  /** Direct signed APK URL (legacy / enterprise sideload). */
  androidApkUrl?: string | null;
  androidVersion?: string | null;
  /** Official App Store product page (https). */
  appStoreUrl?: string | null;
  /** Official Google Play product page (https). */
  playStoreUrl?: string | null;
};

export type StoreBadgeStatus = "ready" | "coming_soon";

export type MobileDownloadModel = {
  androidStatus: "ready" | "pending";
  androidUrl: string | null;
  androidVersion: string | null;
  showQr: boolean;
  iosStatus: "app_store_pending";
  appStoreStatus: StoreBadgeStatus;
  appStoreUrl: string | null;
  playStoreStatus: StoreBadgeStatus;
  playStoreUrl: string | null;
};

const HTTPS_APK_URL = /^https:\/\/[a-z0-9.-]+(?::\d+)?\/.+\.apk(?:\?.*)?$/i;
const HTTPS_PAGE_URL = /^https:\/\/[a-z0-9.-]+(?::\d+)?(?:\/.*)?$/i;

function resolveHttpsPage(raw: string | null | undefined): string | null {
  const url = (raw ?? "").trim();
  return HTTPS_PAGE_URL.test(url) ? url : null;
}

export function resolveMobileDownload(config: MobileDownloadConfig | null | undefined): MobileDownloadModel {
  const apkUrl = (config?.androidApkUrl ?? "").trim();
  const version = (config?.androidVersion ?? "").trim();
  const apkReady = HTTPS_APK_URL.test(apkUrl);
  const appStoreUrl = resolveHttpsPage(config?.appStoreUrl);
  const playStoreUrl = resolveHttpsPage(config?.playStoreUrl);

  return {
    androidStatus: apkReady ? "ready" : "pending",
    androidUrl: apkReady ? apkUrl : null,
    androidVersion: version || null,
    showQr: apkReady,
    iosStatus: "app_store_pending",
    appStoreStatus: appStoreUrl ? "ready" : "coming_soon",
    appStoreUrl,
    playStoreStatus: playStoreUrl ? "ready" : "coming_soon",
    playStoreUrl,
  };
}
