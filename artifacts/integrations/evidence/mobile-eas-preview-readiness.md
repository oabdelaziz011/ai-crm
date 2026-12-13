# Mobile EAS Preview Readiness

**Updated (UTC):** 2026-12-11T23:10:00Z  
**PR:** #106 (`chore/external-integration-closure`)  
**Target Supabase:** `https://supabase.valueor.org`  
**Store submit:** **NOT authorized / not performed**

---

## Authentication

| Check | Result |
|-------|--------|
| EAS CLI | **eas-cli/28.3.0** |
| Node / npm | **v26.13.1** / **11.20.0** |
| `eas whoami` | **omar_abdelaziz** (owner of `omarabdelazizs-team`) |
| Login method | Device OAuth (Google) + match confirmation |

---

## Preview environment (EAS `preview`)

| Variable | Value (non-secret) |
|----------|--------------------|
| `EXPO_PUBLIC_API_URL` | `https://api.valueor.org` |
| `EXPO_PUBLIC_SUPABASE_URL` | `https://supabase.valueor.org` |
| `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Contabo anon/publishable (sensitive; set on EAS; not printed) |

No hosted `*.supabase.co` endpoint is configured for preview.

`preview-target.js` now allows Contabo (`api.valueor.org` + `supabase.valueor.org`) for `preview` / `staging-apk` while still rejecting hosted production Supabase for those profiles.

---

## Signing / credentials

| Platform | Status |
|----------|--------|
| Android | EAS remote keystore **created/reused** (`Build Credentials jbArZYSouz`) — no rotation of unrelated creds |
| iOS device IPA (Ad Hoc / internal) | **Blocked** without interactive Apple Developer login |
| iOS simulator build | **No Apple distribution credentials required** — used for preview profile |

---

## Build results (verified)

### Android preview APK — SUCCESS

| Field | Value |
|-------|-------|
| Build ID | `57ec4fa9-0ad9-4fb6-9fae-18dc7be1004c` |
| Status | **FINISHED** |
| Profile | `preview` |
| Distribution | internal |
| Package | `org.valueor.mobile` |
| Version / code | `0.1.0` / `1` |
| SDK | 58.0.0 |
| Artifact | https://expo.dev/artifacts/eas/lasAoX_C_dd3SDuL96c46pzD9eC2ALSC7Vl1ssKdhbk.apk |
| Page | https://expo.dev/accounts/omarabdelazizs-team/projects/valueor/builds/57ec4fa9-0ad9-4fb6-9fae-18dc7be1004c |

First Android attempt `22499250-dc0a-4dd9-be18-fd8cb700ca62` **ERRORED** (`CXX1300` CMake 3.31.6 missing on EAS Linux). Fixed by removing the project-pinned CMake 3.31.6 (Windows-only pin moved to user `~/.gradle/gradle.properties`). Retry succeeded.

### iOS preview (simulator) — SUCCESS

| Field | Value |
|-------|-------|
| Build ID | `5c2cfde9-fcb8-4caa-9d03-93362a86521b` |
| Status | **FINISHED** |
| Profile | `preview` |
| Simulator | **true** (device IPA not produced) |
| Bundle ID | `org.valueor.mobile` |
| Version | `0.1.0` |
| Artifact | https://expo.dev/artifacts/eas/7fTJpbC29pg9HVNesyZFqIa6fWG7CNvuwMyw-Q5eyIU.tar.gz |
| Page | https://expo.dev/accounts/omarabdelazizs-team/projects/valueor/builds/5c2cfde9-fcb8-4caa-9d03-93362a86521b |

---

## Remaining external action (device IPA only)

To produce an **iOS device** internal IPA (not simulator):

```bash
cd artifacts/mobile-app
# set eas.json preview.ios.simulator back to false if desired
eas credentials:configure-build -p ios -e preview
# complete interactive Apple Developer login when prompted
eas build --platform ios --profile preview
```

Do **not** run store submit.

---

## Safety

- Evolution: **unchanged / disabled**
- Meta Embedded Signup: **not enabled**
- Store submission: **not performed**
- Production web/DB: **untouched**
