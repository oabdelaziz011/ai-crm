#!/bin/bash
set -euo pipefail
# Scoped RC: copy live tree → new labeled release → overlay tarball → rebuild → stamp metadata → atomic flip.
# Never runs official systemd-release-deploy.sh against a dirty tree.

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
FULL_SHA="${VALUEOR_RC_COMMIT:?VALUEOR_RC_COMMIT full SHA required}"
LABEL="${VALUEOR_RC_LABEL:-fp-reconcile1}"
SHORT="${FULL_SHA:0:16}"
SRC=/opt/valueor-current
PREV_API=$(readlink -f /opt/valueor-current)
PREV_FE=$(readlink -f /var/www/valueor)
DEST="/opt/valueor-releases/${SHORT}-${LABEL}"
OVERLAY_TGZ="${VALUEOR_RC_OVERLAY_TGZ:-/tmp/reconcile-rc-overlay.tgz}"
BASE_RELEASE_NAME=$(basename "$PREV_API")

echo "STAMP=$STAMP FULL_SHA=$FULL_SHA DEST=$DEST BASE=$BASE_RELEASE_NAME"
if [[ ! "$FULL_SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "VALUEOR_RC_COMMIT must be a full 40-char SHA"
  exit 2
fi
if [[ "$PREV_API" == "$DEST" ]]; then
  echo "Refusing to rebuild the live release directory in place."
  exit 2
fi
test -f "$OVERLAY_TGZ"

rm -rf "$DEST"
mkdir -p "$DEST"
rsync -a --delete "$SRC/" "$DEST/"
tar -xzf "$OVERLAY_TGZ" -C "$DEST"

# Main-based overlays must not drop Contabo first-party mounts that exist only on the live tree.
# If the overlay replaced routes/index.ts without first-party routers, restore mounts from the pre-overlay copy.
INDEX_SRC="$DEST/artifacts/api-server/src/routes/index.ts"
INDEX_LIVE="$SRC/artifacts/api-server/src/routes/index.ts"
if [[ -f "$INDEX_SRC" && -f "$INDEX_LIVE" ]]; then
  if ! grep -q 'firstPartyAuthRouter' "$INDEX_SRC" && grep -q 'firstPartyAuthRouter' "$INDEX_LIVE"; then
    echo "Preserving first-party route mounts from live tree into overlayed routes/index.ts"
    cp -a "$INDEX_LIVE" "$INDEX_SRC"
  fi
fi

export FULL_SHA STAMP BASE_RELEASE_NAME
cd "$DEST"
node <<'NODE'
const { writeFileSync } = require("fs");
const { buildReleaseSourceJson } = require("./scripts/lib/systemd-release.mjs");
const body = buildReleaseSourceJson({
  commit: process.env.FULL_SHA,
  releaseId: process.env.FULL_SHA,
  baseRelease: process.env.BASE_RELEASE_NAME,
  overlay: "scoped",
  stampedAt: process.env.STAMP,
});
writeFileSync("RELEASE_SOURCE.json", JSON.stringify(body, null, 2) + "\n");
console.log("RELEASE_SOURCE", body);
NODE

rm -rf "$DEST/node_modules" "$DEST/artifacts/api-server/node_modules" "$DEST/artifacts/login-app/node_modules"
pnpm install --offline --frozen-lockfile
cd "$DEST/artifacts/api-server"
node ./build.mjs
test -f "$DEST/artifacts/api-server/dist/main.mjs"

export VITE_API_SERVER_URL=https://api.valueor.org
export VITE_APP_ORIGIN=https://valueor.org
export VITE_SITE_URL=https://valueor.org
export VITE_AUTH_HOST_ROOT=valueor.org
export VITE_WEBHOOK_BASE_URL=https://webhook.valueor.org
export VALUEOR_RELEASE_ID="$FULL_SHA"
export GITHUB_SHA="$FULL_SHA"
export VITE_SUPABASE_URL=
export VITE_SUPABASE_ANON_KEY=
export VITE_SUPABASE_PUBLISHABLE_KEY=
cd "$DEST"
pnpm --dir artifacts/login-app build
DIST="$DEST/artifacts/login-app/dist/public"
test -f "$DIST/index.html"
test -f "$DIST/version.json"

python3 - <<PY
import json
from pathlib import Path
full = "$FULL_SHA"
v = json.loads(Path("$DIST/version.json").read_text())
assert v.get("sha") == full, v
assert v.get("commit") == full, v
assert v.get("release_id") == full, v
print("version.json ok", v)
src = json.loads(Path("$DEST/RELEASE_SOURCE.json").read_text())
assert src.get("commit") == full, src
assert src.get("overlay") == "scoped", src
print("RELEASE_SOURCE ok", src)
PY

ln -sfn "$DEST" /opt/valueor-current
systemctl restart valueor-api
sleep 4
systemctl is-active valueor-api
curl -sS -o /tmp/health-after.json -w "health=%{http_code}\n" https://api.valueor.org/api/health
cat /tmp/health-after.json
echo

bash /opt/valueor/deploy/vps/publish-frontend-release.sh "$FULL_SHA" "$DIST" "$LABEL"
echo "NOW_API=$(readlink -f /opt/valueor-current)"
echo "NOW_FE=$(readlink -f /var/www/valueor)"
curl -sS https://valueor.org/version.json
echo
echo DEPLOY_RC_DONE
