#!/usr/bin/env bash
# Permanent Contabo production deploy (Nginx + systemd + release directories).
# Must run as root via /usr/local/sbin/valueor-prod-deploy.
# Never invokes Docker, Compose, or Caddy. Never prints secret values.
set -euo pipefail

APP_DIR="${APP_DIR:-/opt/valueor}"
SHA="${1:?git sha required}"
ARTIFACTS_DIR="${VALUEOR_ARTIFACTS_DIR:-}"
ROOT_PREFIX="${VALUEOR_DEPLOY_ROOT:-}"
DRY_RUN="${VALUEOR_DRY_RUN:-0}"
SKIP_HEALTH="${VALUEOR_SKIP_HEALTH:-0}"
SKIP_RESTART="${VALUEOR_SKIP_RESTART:-0}"

if [[ ! "$SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "Refusing a ref that is not a full git SHA."
  exit 2
fi

if [[ "$(id -u)" -ne 0 && -z "$ROOT_PREFIX" ]]; then
  echo "systemd-release-deploy.sh must run as root (or with VALUEOR_DEPLOY_ROOT for isolated tests)."
  exit 2
fi

ENV_FILE="${APP_DIR}/.env"
if [[ -n "$ROOT_PREFIX" ]]; then
  ENV_FILE="${ROOT_PREFIX%/}/opt/valueor/.env"
fi

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Missing production env file (path only): ${ENV_FILE}"
  exit 2
fi

echo "[deploy] topology=nginx-systemd sha=${SHA}"

if [[ -z "$ROOT_PREFIX" ]]; then
  if [[ ! -d "${APP_DIR}/.git" ]]; then
    echo "Missing git checkout at ${APP_DIR}"
    exit 2
  fi
  # Keep deploy scripts on the approved SHA. Never print env or secret files.
  git -C "$APP_DIR" fetch --prune origin
  # Heal benign executable-bit drift from prior migration helper runs (invoked via bash).
  if [[ -f "${APP_DIR}/deploy/vps/apply-sales-followup-migrations.sh" ]]; then
    git -C "$APP_DIR" checkout -- deploy/vps/apply-sales-followup-migrations.sh 2>/dev/null || true
  fi
  if [[ -n "$(git -C "$APP_DIR" status --porcelain)" ]]; then
    echo "Server worktree is dirty. Refusing to deploy."
    git -C "$APP_DIR" status --short
    exit 2
  fi
  git -C "$APP_DIR" checkout --detach "$SHA"
  # Re-exec so marker/replace-frontend logic from the tooling SHA is active.
  # Without this, bash keeps running the pre-checkout script body and can
  # fall through to a full API+frontend deploy when only FE replace was intended.
  if [[ -z "${VALUEOR_DEPLOY_REEXEC:-}" ]]; then
    export VALUEOR_DEPLOY_REEXEC=1
    exec /bin/bash "${APP_DIR}/deploy/vps/systemd-release-deploy.sh" "$SHA"
  fi
fi

# Optional narrow Meta OAuth env overlays staged by VPS deploy (keys logged, values never).
ARTIFACTS_DIR="${VALUEOR_ARTIFACTS_DIR:-}"
UPSERT_JS="${APP_DIR}/deploy/vps/upsert-env-overlay.mjs"
INSTAGRAM_OVERLAY="${ARTIFACTS_DIR}/.instagram-login.env.overlay"
MESSENGER_OVERLAY="${ARTIFACTS_DIR}/.messenger-oauth.env.overlay"
WHATSAPP_OVERLAY="${ARTIFACTS_DIR}/.whatsapp-embedded-signup.env.overlay"
if [[ -n "$ARTIFACTS_DIR" && -f "$INSTAGRAM_OVERLAY" ]]; then
  if [[ ! -f "$UPSERT_JS" ]]; then
    echo "Missing ${UPSERT_JS} required to apply Instagram Login env overlay"
    exit 2
  fi
  echo "[deploy] applying Instagram Login env overlay (values not logged)"
  /usr/bin/node "$UPSERT_JS" --env "$ENV_FILE" --overlay "$INSTAGRAM_OVERLAY" \
    --allow-prefix META_INSTAGRAM_LOGIN_
  rm -f "$INSTAGRAM_OVERLAY"
fi
if [[ -n "$ARTIFACTS_DIR" && -f "$MESSENGER_OVERLAY" ]]; then
  if [[ ! -f "$UPSERT_JS" ]]; then
    echo "Missing ${UPSERT_JS} required to apply Messenger OAuth env overlay"
    exit 2
  fi
  echo "[deploy] applying Messenger OAuth env overlay (values not logged)"
  /usr/bin/node "$UPSERT_JS" --env "$ENV_FILE" --overlay "$MESSENGER_OVERLAY" \
    --allow-prefix META_MESSENGER_OAUTH_
  rm -f "$MESSENGER_OVERLAY"
fi
if [[ -n "$ARTIFACTS_DIR" && -f "$WHATSAPP_OVERLAY" ]]; then
  if [[ ! -f "$UPSERT_JS" ]]; then
    echo "Missing ${UPSERT_JS} required to apply WhatsApp Embedded Signup env overlay"
    exit 2
  fi
  echo "[deploy] applying WhatsApp Embedded Signup env overlay (values not logged)"
  /usr/bin/node "$UPSERT_JS" --env "$ENV_FILE" --overlay "$WHATSAPP_OVERLAY" \
    --allow-prefix WHATSAPP_EMBEDDED_SIGNUP_ \
    --allow-prefix WHATSAPP_COEXISTENCE_ \
    --allow-prefix META_EMBEDDED_SIGNUP_
  rm -f "$WHATSAPP_OVERLAY"
fi

# Validate env for the real production topology (no ACME_EMAIL required).
# Contabo cutover uses self-hosted Supabase (loopback DATABASE_URL +
# https://supabase.valueor.org). Default remains nginx-systemd for hosted Supabase.
# Frontend-only replaces do not restart API / migrate DB — skip full env validate so
# corrective FE installs are not blocked by .env drift unrelated to the FE artifact.
# Contabo full API+FE replace may also skip when /.skip-env-validate is staged: live
# systemd EnvironmentFile can diverge from /opt/valueor/.env while production is healthy.
REPLACE_MARKER_EARLY=""
SKIP_ENV_VALIDATE_MARKER=""
EMERGENCY_MARKER_EARLY=""
if [[ -n "${ARTIFACTS_DIR:-}" ]]; then
  REPLACE_MARKER_EARLY="${ARTIFACTS_DIR}/.replace-frontend-only"
  SKIP_ENV_VALIDATE_MARKER="${ARTIFACTS_DIR}/.skip-env-validate"
  EMERGENCY_MARKER_EARLY="${ARTIFACTS_DIR}/.contabo-api-emergency-restore"
fi
if [[ -n "$REPLACE_MARKER_EARLY" && -f "$REPLACE_MARKER_EARLY" ]]; then
  echo "[deploy] skip full env validate for replace-frontend-only"
elif [[ -n "$SKIP_ENV_VALIDATE_MARKER" && -f "$SKIP_ENV_VALIDATE_MARKER" ]]; then
  echo "[deploy] skip full env validate for .skip-env-validate marker"
elif [[ -n "$EMERGENCY_MARKER_EARLY" && -f "$EMERGENCY_MARKER_EARLY" ]]; then
  echo "[deploy] skip full env validate for .contabo-api-emergency-restore marker"
else
  DEPLOY_TOPOLOGY=nginx-systemd
  if grep -Eiq '^[[:space:]]*VALUEOR_TOPOLOGY[[:space:]]*=[[:space:]]*["'\'']?first-party-contabo["'\'']?' \
    "$ENV_FILE"; then
    DEPLOY_TOPOLOGY=first-party-contabo
  elif grep -Eiq '^[[:space:]]*VALUEOR_TOPOLOGY[[:space:]]*=[[:space:]]*["'\'']?selfhost-supabase["'\'']?' \
    "$ENV_FILE" \
    || grep -Eiq '^[[:space:]]*(SUPABASE_URL|VITE_SUPABASE_URL)[[:space:]]*=[[:space:]]*["'\'']?https://supabase\.valueor\.org' \
      "$ENV_FILE" \
    || grep -Eiq '^[[:space:]]*DATABASE_URL[[:space:]]*=.*(127\.0\.0\.1|localhost)' \
      "$ENV_FILE"; then
    DEPLOY_TOPOLOGY=selfhost-supabase
  fi
  echo "[deploy] validate topology=${DEPLOY_TOPOLOGY}"
  API_PID=""
  if command -v systemctl >/dev/null 2>&1; then
    API_PID="$(systemctl show -p MainPID --value valueor-api 2>/dev/null || true)"
  fi
  if [[ -f "${APP_DIR}/scripts/redacted-production-env.mjs" ]]; then
    echo "[deploy] redacted env inventory (values not logged)"
    if [[ -n "${API_PID}" && "${API_PID}" != "0" ]]; then
      /usr/bin/node "${APP_DIR}/scripts/redacted-production-env.mjs" inventory --env "$ENV_FILE" --pid "$API_PID"
      /usr/bin/node "${APP_DIR}/scripts/redacted-production-env.mjs" fill-missing-from-process --env "$ENV_FILE" --pid "$API_PID"
    else
      /usr/bin/node "${APP_DIR}/scripts/redacted-production-env.mjs" inventory --env "$ENV_FILE"
    fi
  fi
  /usr/bin/node "${APP_DIR}/scripts/validate-vps-config.mjs" --env "$ENV_FILE" --topology "$DEPLOY_TOPOLOGY"
fi

# Emergency API restore after a failed Contabo full replace. Marker staged by heal workflow.
# Dumps journal (root), restores previousApiRelease from deploy-state, restarts valueor-api.
EMERGENCY_MARKER=""
if [[ -n "${ARTIFACTS_DIR:-}" ]]; then
  EMERGENCY_MARKER="${ARTIFACTS_DIR}/.contabo-api-emergency-restore"
fi
if [[ -n "$EMERGENCY_MARKER" && -f "$EMERGENCY_MARKER" ]]; then
  echo "[deploy] mode=contabo-api-emergency-restore tooling_sha=${SHA}"
  STATE_FILE=/var/lib/valueor/deploy-state.json
  # Contabo release current pointer (see scripts/lib/systemd-release.mjs DEFAULT_PATHS).
  API_CURRENT=/opt/valueor-current
  SAFE_START=/etc/valueor/api-safe-start.sh
  echo "=== pre symlinks ==="
  ls -la /opt/valueor-current /var/www/valueor 2>/dev/null || true
  readlink /opt/valueor-current 2>/dev/null || true
  readlink /var/www/valueor 2>/dev/null || true
  echo "=== deploy-state ==="
  if [[ -f "$STATE_FILE" ]]; then
    /usr/bin/node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); for (const k of Object.keys(j).sort()) { if (/secret|key|token|password|url/i.test(k)) continue; console.log(k+"="+j[k]); }' "$STATE_FILE" || true
  else
    echo "deploy_state=missing"
  fi
  echo "=== journal pre (80) ==="
  journalctl -u valueor-api.service -n 80 --no-pager 2>/dev/null \
    | sed -E 's/(api[_-]?key|secret|token|password|authorization|bearer)[=: ]+[^ ,}"]+/\1=[redacted]/gi' || true
  echo "=== drop-ins ==="
  ls -la /etc/systemd/system/valueor-api.service.d/ 2>/dev/null || true
  for f in /etc/systemd/system/valueor-api.service.d/*.conf; do
    [[ -f "$f" ]] || continue
    echo "--- $f ---"
    sed -E 's/^(Environment=.*(SECRET|KEY|TOKEN|PASSWORD|DATABASE_URL)=).*/\1[redacted]/i' "$f" || true
  done
  # After automatic rollback, apiRelease is the last known-good pointer.
  # previousApiRelease may be the failed newer release — do not prefer it.
  TARGET_API=""
  if [[ -f "$STATE_FILE" ]]; then
    TARGET_API="$(/usr/bin/node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); process.stdout.write(String(j.apiRelease||""));' "$STATE_FILE" || true)"
  fi
  if [[ -z "$TARGET_API" || ! -d "$TARGET_API" ]]; then
    if [[ -d /opt/valueor-releases/c2245db2541b258f-fp-reconcile1 ]]; then
      TARGET_API=/opt/valueor-releases/c2245db2541b258f-fp-reconcile1
      echo "[deploy] fallback api=${TARGET_API}"
    else
      echo "No apiRelease available"
      rm -f "$EMERGENCY_MARKER" || true
      exit 2
    fi
  fi
  echo "[deploy] restoring api -> ${TARGET_API} (FE untouched)"
  ln -sfn "$TARGET_API" "$API_CURRENT"
  if [[ -f "$SAFE_START" ]] && grep -q 'start-api.mjs' "$SAFE_START" 2>/dev/null; then
    sed -i 's|/opt/valueor-releases/[^/ ]*/deploy/vps/start-api.mjs|/opt/valueor-current/deploy/vps/start-api.mjs|g' "$SAFE_START" || true
    sed -i 's|/opt/valueor-current/deploy/vps/start-api.mjs|/opt/valueor-current/deploy/vps/start-api.mjs|g' "$SAFE_START" || true
  fi
  systemctl reset-failed valueor-api.service || true
  systemctl daemon-reload || true
  systemctl restart valueor-api.service || true
  sleep 5
  systemctl is-active valueor-api.service || true
  echo "=== journal post (80) ==="
  journalctl -u valueor-api.service -n 80 --no-pager 2>/dev/null \
    | sed -E 's/(api[_-]?key|secret|token|password|authorization|bearer)[=: ]+[^ ,}"]+/\1=[redacted]/gi' || true
  code="$(curl -sS -o /tmp/vo-heal-health.json -w '%{http_code}' --max-time 8 http://127.0.0.1:3001/api/healthz || true)"
  echo "local_healthz=${code}"
  cat /tmp/vo-heal-health.json 2>/dev/null || true
  echo
  rm -f "$EMERGENCY_MARKER" || true
  if [[ "$code" != "200" ]]; then
    echo "[deploy] emergency restore health failed"
    exit 1
  fi
  echo "[deploy] emergency restore ok"
  exit 0
fi

# Migrations-only corrective path (no API/FE switch). Marker staged by Contabo Actions.
# Tooling SHA is checked out above so migration SQL + apply helper come from that SHA.
MIG_MARKER=""
if [[ -n "${ARTIFACTS_DIR:-}" ]]; then
  MIG_MARKER="${ARTIFACTS_DIR}/.apply-sales-followup-migrations"
fi
if [[ -n "$MIG_MARKER" && -f "$MIG_MARKER" ]]; then
  MODE_RAW="$(tr -d '[:space:]' <"$MIG_MARKER" | tr '[:upper:]' '[:lower:]' || true)"
  case "${MODE_RAW}" in
    apply|inspect) MODE="$MODE_RAW" ;;
    *) MODE=apply ;;
  esac
  SEED_WORKER=false
  SEED_FOLLOW_UP=false
  [[ -f "${ARTIFACTS_DIR}/.seed-delivery-worker" ]] && SEED_WORKER=true
  [[ -f "${ARTIFACTS_DIR}/.seed-follow-up" ]] && SEED_FOLLOW_UP=true
  WORKER_NAME="Omar Abdelaziz"
  WORKER_PHONE="+201011404109"
  if [[ -f "${ARTIFACTS_DIR}/.worker-name" ]]; then
    WORKER_NAME="$(tr -d '\r\n' <"${ARTIFACTS_DIR}/.worker-name")"
  fi
  if [[ -f "${ARTIFACTS_DIR}/.worker-phone" ]]; then
    WORKER_PHONE="$(tr -d '\r\n' <"${ARTIFACTS_DIR}/.worker-phone")"
  fi
  echo "[deploy] mode=apply-sales-followup-migrations tooling_sha=${SHA} sql_mode=${MODE} seed_worker=${SEED_WORKER} seed_follow_up=${SEED_FOLLOW_UP}"
  APPLY_SH="${APP_DIR}/deploy/vps/apply-sales-followup-migrations.sh"
  if [[ ! -f "$APPLY_SH" ]]; then
    echo "Missing ${APPLY_SH}"
    exit 2
  fi
  APP_DIR="$APP_DIR" ENV_FILE="$ENV_FILE" MODE="$MODE" SEED_WORKER="$SEED_WORKER" \
    SEED_FOLLOW_UP="$SEED_FOLLOW_UP" WORKER_NAME="$WORKER_NAME" WORKER_PHONE="$WORKER_PHONE" \
    /bin/bash "$APPLY_SH"
  rm -f "$MIG_MARKER" \
    "${ARTIFACTS_DIR}/.seed-delivery-worker" \
    "${ARTIFACTS_DIR}/.seed-follow-up" \
    "${ARTIFACTS_DIR}/.worker-name" \
    "${ARTIFACTS_DIR}/.worker-phone" || true
  echo "[deploy] ok"
  exit 0
fi

if [[ -z "$ARTIFACTS_DIR" ]]; then
  echo "VALUEOR_ARTIFACTS_DIR is required (staged api/ + frontend/ artifacts)."
  exit 2
fi

API_SRC="${ARTIFACTS_DIR}/api"
FE_SRC="${ARTIFACTS_DIR}/frontend"
REPLACE_MARKER="${ARTIFACTS_DIR}/.replace-frontend-only"

SWITCH_JS="${APP_DIR}/scripts/systemd-release-switch.mjs"
if [[ ! -f "$SWITCH_JS" ]]; then
  echo "Missing ${SWITCH_JS}"
  exit 2
fi

# Frontend-only corrective path: tooling SHA is $1 (checked out above);
# frontend contents/version come from FE artifact (must match marker/target).
if [[ -f "$REPLACE_MARKER" ]]; then
  if [[ ! -f "${FE_SRC}/index.html" || ! -f "${FE_SRC}/version.json" ]]; then
    echo "Missing frontend artifact (index.html/version.json) under ${FE_SRC}"
    exit 2
  fi
  FE_SHA="$(
    /usr/bin/node -e 'const fs=require("fs"); const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); if(!/^[0-9a-f]{40}$/i.test(String(j.sha||""))) process.exit(2); process.stdout.write(String(j.sha).toLowerCase());' \
      "${FE_SRC}/version.json"
  )"
  MARKER_SHA="$(tr -d '[:space:]' <"$REPLACE_MARKER" | tr '[:upper:]' '[:lower:]' || true)"
  if [[ -n "$MARKER_SHA" && "$MARKER_SHA" != "$FE_SHA" ]]; then
    echo "Replace-frontend marker sha does not match frontend/version.json"
    exit 2
  fi
  echo "[deploy] mode=replace-frontend tooling_sha=${SHA} frontend_sha=${FE_SHA}"
  SWITCH_ARGS=(replace-frontend --sha "$FE_SHA" --frontend-src "$FE_SRC")
  if [[ -n "$ROOT_PREFIX" ]]; then
    SWITCH_ARGS+=(--root "$ROOT_PREFIX")
  fi
  if [[ "$DRY_RUN" == "1" ]]; then
    SWITCH_ARGS+=(--dry-run)
  fi
  echo "[deploy] replacing frontend only (API untouched, no systemd restart)"
  /usr/bin/node "$SWITCH_JS" "${SWITCH_ARGS[@]}"
  echo "[deploy] ok"
  exit 0
fi

if [[ ! -f "${API_SRC}/artifacts/api-server/dist/main.mjs" ]]; then
  echo "Missing API artifact at ${API_SRC}/artifacts/api-server/dist/main.mjs"
  echo "Build on GitHub-hosted runners and place artifacts before calling this script."
  exit 2
fi
if [[ ! -f "${FE_SRC}/index.html" || ! -f "${FE_SRC}/version.json" ]]; then
  echo "Missing frontend artifact (index.html/version.json) under ${FE_SRC}"
  exit 2
fi

# Prefer the artifact's version.json sha when tooling SHA differs (Contabo full replace).
RELEASE_SHA="$(
  /usr/bin/node -e 'const fs=require("fs"); const j=JSON.parse(fs.readFileSync(process.argv[1],"utf8")); if(!/^[0-9a-f]{40}$/i.test(String(j.sha||""))) process.exit(2); process.stdout.write(String(j.sha).toLowerCase());' \
    "${FE_SRC}/version.json"
)"
echo "[deploy] mode=full tooling_sha=${SHA} release_sha=${RELEASE_SHA}"

SWITCH_ARGS=(deploy --sha "$RELEASE_SHA" --api-src "$API_SRC" --frontend-src "$FE_SRC")
if [[ -n "$ROOT_PREFIX" ]]; then
  SWITCH_ARGS+=(--root "$ROOT_PREFIX")
fi
if [[ "$DRY_RUN" == "1" ]]; then
  SWITCH_ARGS+=(--dry-run)
fi
if [[ "$SKIP_HEALTH" == "1" ]]; then
  SWITCH_ARGS+=(--skip-health)
fi
if [[ "$SKIP_RESTART" == "1" ]]; then
  SWITCH_ARGS+=(--skip-restart)
fi

echo "[deploy] switching releases (secrets not logged)"
/usr/bin/node "$SWITCH_JS" "${SWITCH_ARGS[@]}"

# Keep Contabo Nginx FE vhost in sync (tenant wildcard + www). Does not touch cert files.
if [[ -z "$ROOT_PREFIX" ]]; then
  NGINX_FE_SRC="${APP_DIR}/deploy/vps/nginx/valueor-frontend.conf"
  NGINX_FE_DST=/etc/nginx/sites-available/valueor
  if [[ -f "$NGINX_FE_SRC" ]]; then
    echo "[deploy] installing nginx frontend vhost (wildcard tenant hosts)"
    install -m 0644 "$NGINX_FE_SRC" "$NGINX_FE_DST"
    ln -sfn "$NGINX_FE_DST" /etc/nginx/sites-enabled/valueor
    if nginx -t; then
      systemctl reload nginx
      echo "[deploy] nginx frontend vhost reloaded"
      # Local SNI probe (no public DNS required): wildcard vhost must answer.
      # Do not follow redirects (a bounce to www would false-pass). Expect version.json 200.
      code="$(
        curl -sSk --max-time 5 \
          --resolve tenant-health.valueor.org:443:127.0.0.1 \
          -o /dev/null -w '%{http_code}' \
          https://tenant-health.valueor.org/version.json || true
      )"
      if [[ "$code" != "200" ]]; then
        echo "[deploy] tenant wildcard version.json expected 200, got '${code:-curl-fail}'"
        exit 2
      fi
      echo "[deploy] tenant wildcard vhost ok"
    else
      echo "[deploy] nginx -t failed after frontend vhost install; refusing to leave invalid config"
      exit 2
    fi
  fi
fi

echo "[deploy] ok"
