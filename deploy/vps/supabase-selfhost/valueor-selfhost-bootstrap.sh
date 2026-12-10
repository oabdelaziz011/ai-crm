#!/usr/bin/env bash
# Root-only Contabo bootstrap for parallel self-hosted Supabase.
# Install once as /usr/local/sbin/valueor-selfhost-bootstrap (mode 0750).
# Usage:
#   sudo valueor-selfhost-bootstrap preflight
#   sudo valueor-selfhost-bootstrap install-docker
#   sudo valueor-selfhost-bootstrap install-stack
#   sudo valueor-selfhost-bootstrap install-memory-alert
#   sudo valueor-selfhost-bootstrap enable-nginx
#   sudo valueor-selfhost-bootstrap migrate-from-hosted
#   sudo valueor-selfhost-bootstrap write-staging-overlay
#   sudo valueor-selfhost-bootstrap install-nightly-dump
#   sudo valueor-selfhost-bootstrap verify
set -euo pipefail

REPO_ROOT="${REPO_ROOT:-/opt/valueor}"
TOOL_DIR="${TOOL_DIR:-}"
ACTION="${1:-}"

if [[ "$(id -u)" -ne 0 ]]; then
  echo "must run as root"
  exit 1
fi

resolve_tool_dir() {
  if [[ -n "${TOOL_DIR}" && -d "${TOOL_DIR}" ]]; then
    echo "${TOOL_DIR}"
    return
  fi
  if [[ -d "${REPO_ROOT}/deploy/vps/supabase-selfhost" ]]; then
    echo "${REPO_ROOT}/deploy/vps/supabase-selfhost"
    return
  fi
  # GitHub Actions workspace fallback when wrappers are invoked from workflows.
  if [[ -n "${GITHUB_WORKSPACE:-}" && -d "${GITHUB_WORKSPACE}/deploy/vps/supabase-selfhost" ]]; then
    echo "${GITHUB_WORKSPACE}/deploy/vps/supabase-selfhost"
    return
  fi
  echo "cannot locate deploy/vps/supabase-selfhost" >&2
  exit 1
}

DIR="$(resolve_tool_dir)"
chmod +x "${DIR}"/*.sh || true

case "${ACTION}" in
  preflight)
    bash "${DIR}/preflight.sh"
    ;;
  install-docker)
    CONFIRM=install-docker bash "${DIR}/install-docker.sh"
    ;;
  install-stack)
    CONFIRM=install-selfhost-parallel bash "${DIR}/install.sh"
    ;;
  install-memory-alert)
    CONFIRM=install-memory-alert bash "${DIR}/install-memory-alert.sh"
    ;;
  enable-nginx)
    CONFIRM=enable-supabase-nginx bash "${DIR}/enable-nginx.sh"
    ;;
  migrate-from-hosted)
    CONFIRM=migrate-from-hosted bash "${DIR}/migrate-from-hosted.sh"
    ;;
  write-staging-overlay)
    CONFIRM=write-staging-overlay bash "${DIR}/write-staging-overlay.sh"
    ;;
  install-nightly-dump)
    CONFIRM=install-nightly-dump bash "${DIR}/install-nightly-dump.sh"
    ;;
  verify)
    bash "${DIR}/verify-selfhost.sh"
    ;;
  capture-inventory)
    bash "${DIR}/capture-rollback-inventory.sh"
    ;;
  *)
    echo "Usage: $0 {preflight|install-docker|install-stack|install-memory-alert|enable-nginx|migrate-from-hosted|write-staging-overlay|install-nightly-dump|verify|capture-inventory}"
    exit 2
    ;;
esac
