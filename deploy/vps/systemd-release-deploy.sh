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
if [[ -n "${ARTIFACTS_DIR:-}" ]]; then
  REPLACE_MARKER_EARLY="${ARTIFACTS_DIR}/.replace-frontend-only"
  SKIP_ENV_VALIDATE_MARKER="${ARTIFACTS_DIR}/.skip-env-validate"
fi
if [[ -n "$REPLACE_MARKER_EARLY" && -f "$REPLACE_MARKER_EARLY" ]]; then
  echo "[deploy] skip full env validate for replace-frontend-only"
elif [[ -n "$SKIP_ENV_VALIDATE_MARKER" && -f "$SKIP_ENV_VALIDATE_MARKER" ]]; then
  echo "[deploy] skip full env validate for .skip-env-validate marker"
else
  DEPLOY_TOPOLOGY=nginx-systemd
  if grep -Eiq '^[[:space:]]*VALUEOR_TOPOLOGY[[:space:]]*=[[:space:]]*["'\'']?selfhost-supabase["'\'']?' \
    "$ENV_FILE" \
    || grep -Eiq '^[[:space:]]*(SUPABASE_URL|VITE_SUPABASE_URL)[[:space:]]*=[[:space:]]*["'\'']?https://supabase\.valueor\.org' \
      "$ENV_FILE" \
    || grep -Eiq '^[[:space:]]*DATABASE_URL[[:space:]]*=.*(127\.0\.0\.1|localhost)' \
      "$ENV_FILE"; then
    DEPLOY_TOPOLOGY=selfhost-supabase
  fi
  echo "[deploy] validate topology=${DEPLOY_TOPOLOGY}"
  /usr/bin/node "${APP_DIR}/scripts/validate-vps-config.mjs" --env "$ENV_FILE" --topology "$DEPLOY_TOPOLOGY"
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
