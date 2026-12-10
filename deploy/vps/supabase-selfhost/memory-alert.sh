#!/usr/bin/env bash
# Contabo host memory watchdog → ALERT_WEBHOOK_URL (Discord/Slack compatible JSON).
set -euo pipefail

INSTALL_ROOT="${INSTALL_ROOT:-/opt/valueor-supabase}"
ENV_FILE="${ENV_FILE:-${INSTALL_ROOT}/.env}"
STATE_FILE="${STATE_FILE:-${INSTALL_ROOT}/logs/memory-alert.state}"
WARN_PERCENT="${MEMORY_WARN_PERCENT:-80}"
CRIT_PERCENT="${MEMORY_CRIT_PERCENT:-90}"

if [[ -f "${ENV_FILE}" ]]; then
  # shellcheck disable=SC1090
  set -a
  # Only load alert-related keys to avoid clobbering unrelated env
  while IFS= read -r line; do
    case "$line" in
      ALERT_WEBHOOK_URL=*|MEMORY_WARN_PERCENT=*|MEMORY_CRIT_PERCENT=*)
        export "$line"
        ;;
    esac
  done <"${ENV_FILE}"
  set +a
fi

WARN_PERCENT="${MEMORY_WARN_PERCENT:-$WARN_PERCENT}"
CRIT_PERCENT="${MEMORY_CRIT_PERCENT:-$CRIT_PERCENT}"
WEBHOOK="${ALERT_WEBHOOK_URL:-}"

total_kb="$(awk '/MemTotal:/ {print $2}' /proc/meminfo)"
avail_kb="$(awk '/MemAvailable:/ {print $2}' /proc/meminfo)"
used_kb=$((total_kb - avail_kb))
used_pct=$((used_kb * 100 / total_kb))
host="$(hostname)"
utc="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

level="ok"
if (( used_pct >= CRIT_PERCENT )); then
  level="critical"
elif (( used_pct >= WARN_PERCENT )); then
  level="warn"
fi

mkdir -p "$(dirname "${STATE_FILE}")"
prev="$(cat "${STATE_FILE}" 2>/dev/null || echo ok)"
echo "${level}" >"${STATE_FILE}"

echo "memory_used_pct=${used_pct} level=${level} prev=${prev} host=${host}"

if [[ "${level}" == "ok" ]]; then
  exit 0
fi
if [[ -z "${WEBHOOK}" ]]; then
  echo "ALERT_WEBHOOK_URL unset; logged only"
  exit 0
fi
# Deduplicate identical level spam for 30 minutes via mtime
if [[ "${level}" == "${prev}" ]]; then
  age=$(( $(date +%s) - $(stat -c %Y "${STATE_FILE}" 2>/dev/null || echo 0) ))
  # state file was just rewritten; use companion stamp
  :
fi
STAMP_FILE="${STATE_FILE}.${level}.sent"
if [[ -f "${STAMP_FILE}" ]]; then
  sent_age=$(( $(date +%s) - $(stat -c %Y "${STAMP_FILE}") ))
  if (( sent_age < 1800 )); then
    echo "suppress_duplicate age=${sent_age}s"
    exit 0
  fi
fi

payload=$(printf '{"content":"ValueOR Contabo memory %s: %s%% used on %s at %s UTC"}' \
  "${level}" "${used_pct}" "${host}" "${utc}")
curl -fsS -X POST -H 'Content-Type: application/json' -d "${payload}" "${WEBHOOK}" >/dev/null
touch "${STAMP_FILE}"
echo "alert_sent=${level}"
