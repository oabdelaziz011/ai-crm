import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { resolveMobileDownload } from "./mobile-download";

describe("login mobile download", () => {
  it("keeps store badges coming soon until verified https store URLs are configured", () => {
    const pending = resolveMobileDownload({
      androidApkUrl: "",
      androidVersion: "0.1.0",
      appStoreUrl: "",
      playStoreUrl: "http://play.google.com/store/apps/details?id=org.valueor.mobile",
    });
    assert.equal(pending.appStoreStatus, "coming_soon");
    assert.equal(pending.appStoreUrl, null);
    assert.equal(pending.playStoreStatus, "coming_soon");
    assert.equal(pending.playStoreUrl, null);
    assert.equal(pending.androidStatus, "pending");
    assert.equal(pending.showQr, false);
  });

  it("hides APK download controls until a verified https APK URL is configured", () => {
    const pending = resolveMobileDownload({ androidApkUrl: "", androidVersion: "0.1.0" });
    assert.equal(pending.androidStatus, "pending");
    assert.equal(pending.androidUrl, null);
    assert.equal(pending.showQr, false);
    assert.equal(pending.iosStatus, "app_store_pending");

    const insecure = resolveMobileDownload({ androidApkUrl: "http://downloads.valueor.org/valueor.apk" });
    assert.equal(insecure.androidUrl, null);
    const fake = resolveMobileDownload({ androidApkUrl: "https://example.com/not-an-apk" });
    assert.equal(fake.showQr, false);
  });

  it("enables store badges only for https App Store / Play URLs", () => {
    const ready = resolveMobileDownload({
      appStoreUrl: "https://apps.apple.com/app/id000000000",
      playStoreUrl: "https://play.google.com/store/apps/details?id=org.valueor.mobile",
    });
    assert.equal(ready.appStoreStatus, "ready");
    assert.equal(ready.appStoreUrl, "https://apps.apple.com/app/id000000000");
    assert.equal(ready.playStoreStatus, "ready");
    assert.match(String(ready.playStoreUrl), /^https:\/\/play\.google\.com\//);
  });

  it("shows the Android URL and QR only for an https apk", () => {
    const ready = resolveMobileDownload({
      androidApkUrl: "https://downloads.valueor.org/android/valueor-0.1.0.apk",
      androidVersion: "0.1.0",
    });
    assert.equal(ready.androidStatus, "ready");
    assert.equal(ready.showQr, true);
    assert.equal(ready.androidVersion, "0.1.0");
    assert.equal(JSON.stringify(ready).includes(".ipa"), false);
  });
});
