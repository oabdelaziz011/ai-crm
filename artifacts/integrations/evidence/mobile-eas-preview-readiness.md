# Mobile EAS Preview Readiness

**Status:** Local tests green; EAS builds **BLOCKED** on authentication  
**Target Supabase:** `https://supabase.valueor.org`  
**Store submit:** **NOT authorized** in this workstream  

---

## Verified locally

| Check | Result |
|-------|--------|
| Unit tests | **40/40 PASS** (re-run this campaign / prior verified) |
| Release-public-env | **3/3 PASS**; Contabo host accepted as production-public |
| `eas whoami` | **Blocked:** `eas` executable not installed (single attempt; no retry) |
| `prepare-mobile-release-env.mjs` | Prefers `process.env` / EAS env over checkout `.env` |

---

## Exact user commands

```bash
cd artifacts/mobile-app
npm install --global eas-cli
eas login
eas whoami

# Ensure EAS project env for preview/production includes:
# EXPO_PUBLIC_API_URL=https://api.valueor.org
# EXPO_PUBLIC_SUPABASE_URL=https://supabase.valueor.org
# EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<Contabo anon / publishable key>

eas build --platform android --profile preview
eas build --platform ios --profile preview
```

Profiles (`eas.json`):
- `preview` — internal distribution; Android APK; physical iOS  
- `staging-apk` — Android APK only  
- `production` — store (do **not** run without store approval)

---

## After builds complete

1. Record build IDs from EAS dashboard/CLI  
2. Install preview artifacts on devices  
3. Smoke: login, refresh, conversation list, attachment upload against `supabase.valueor.org`  
4. Document defects  
5. **Do not** `eas submit` without explicit approval  

---

## Blocker

**External:** Operator must install EAS CLI, run `eas login` with access to the
ValueOR Expo project, confirm signing credentials/quota, and explicitly
authorize each preview build. No build was started.
