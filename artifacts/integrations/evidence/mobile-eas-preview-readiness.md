# Mobile EAS Preview Readiness

**Updated (UTC):** 2026-12-11T22:22:00Z  
**PR:** #106 (`chore/external-integration-closure`)  
**Target Supabase:** `https://supabase.valueor.org`  
**Store submit:** **NOT authorized**

---

## Environment readiness (this pass)

| Check | Result |
|-------|--------|
| Node.js | **v26.13.1** |
| npm | **11.20.0** |
| Project-local `eas-cli` dependency | **Absent** (not in `artifacts/mobile-app/package.json`) |
| Global `eas` before install | **Missing** |
| Global install | **Done:** `npm install --global eas-cli@latest` |
| Installed CLI | **eas-cli/28.3.0** (win32-x64, node-v26.13.1) |
| `eas.json` CLI requirement | `>= 16.17.0` → **satisfied** |
| `eas whoami` | **Not logged in** (CLI available; auth still required) |
| Unit / release-env tests | Prior evidence **40/40** + **3/3** (not re-run; no mobile code change) |
| iOS/Android preview builds | **Not started** |
| Evolution | **Unchanged / disabled** |

---

## Configuration audit (no secrets printed)

| Item | Value |
|------|-------|
| Expo slug | `valueor` |
| Expo owner | `omarabdelazizs-team` |
| EAS projectId | `1f249759-6e18-499f-a046-e652a8524cfd` |
| App version | `0.1.0` |
| iOS bundle ID | `org.valueor.mobile` |
| Android package | `org.valueor.mobile` |
| Android versionCode | `1` |
| Scheme | `valueor` |
| Runtime version | `appVersion` policy |

### Build profiles (`eas.json`)

| Profile | Distribution | Android | iOS | EAS env name |
|---------|--------------|---------|-----|--------------|
| `development` | internal | APK + dev client | simulator | `development` |
| `preview` | internal | APK | device | `preview` |
| `staging-apk` | internal | APK | — | `preview` |
| `production` | **store** | AAB | device | `production` |

Do **not** use `production` profile without store approval.

### Required public env (EAS project environments / secrets)

Must be set in EAS for the chosen profile (values not printed here):

- `EXPO_PUBLIC_API_URL` → `https://api.valueor.org`
- `EXPO_PUBLIC_SUPABASE_URL` → `https://supabase.valueor.org`
- `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` → Contabo publishable/anon key

`app.config.ts` refuses non-production-ready targets. `prepare-mobile-release-env.mjs` prefers `process.env` (EAS) over checkout `.env`.

### Signing

- iOS: Apple distribution credentials managed by EAS (unverified until login)  
- Android: Play/upload keystore via EAS credentials (unverified until login)  
- No signing material inspected or printed  

---

## Exact next command (manual)

CLI is installed. Authenticate as the Expo account that owns `omarabdelazizs-team` / project `1f249759-…`:

```bash
eas login
eas whoami
```

Then (only after login + env secrets confirmed; still no store submit):

```bash
cd artifacts/mobile-app
eas build --platform android --profile preview
eas build --platform ios --profile preview
```

---

## What still blocks preview builds

1. **EAS authentication** (`eas login`) — now the primary blocker  
2. Confirm EAS `preview` environment has Contabo `EXPO_PUBLIC_*` values  
3. Confirm Apple/Android credentials on the Expo account  
4. Build quota / budget approval if applicable  

**Builds are not ready or completed** until artifacts exist and are verified.
