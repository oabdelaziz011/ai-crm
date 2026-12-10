#!/usr/bin/env bash
# Root-only Contabo bootstrap for parallel self-hosted Supabase.
#
# Security model (required for gha-runner NOPASSWD):
# - This wrapper is installed to /usr/local/sbin/valueor-selfhost-bootstrap (root:root, 0750).
# - It ONLY executes scripts from TRUSTED_LIB=/usr/local/lib/valueor-selfhost.
# - That directory must be root-owned and not group/world-writable (no valueor/gha-runner writes).
# - TOOL_DIR / REPO_ROOT / GITHUB_WORKSPACE overrides are ignored (prevents sudo env / cwd tricks).
# - Updating tools requires Contabo Console root (see docs/operations/contabo-selfhost-one-time-root.md).
# - This wrapper never copies/syncs tools from /opt/valueor or the Actions workspace.
#
# Usage:
#   sudo valueor-selfhost-bootstrap <action>
set -euo pipefail

TRUSTED_LIB="/usr/local/lib/valueor-selfhost"
TRUSTED_WRAPPER="/usr/local/sbin/valueor-selfhost-bootstrap"
ACTION="${1:-}"

# Drop dangerous inherited environment that could affect resolution or dynamic loading.
unset TOOL_DIR REPO_ROOT GITHUB_WORKSPACE BASH_ENV ENV CDPATH
unset LD_PRELOAD LD_LIBRARY_PATH LD_AUDIT DYLD_INSERT_LIBRARIES
unset PYTHONPATH NODE_OPTIONS PERL5LIB RUBYLIB

if [[ "$(id -u)" -ne 0 ]]; then
  echo "must run as root" >&2
  exit 1
fi

# Refuse unexpected arguments (no flags / paths).
if [[ "$#" -gt 1 ]]; then
  echo "refusing: extra arguments not allowed" >&2
  exit 2
fi
if [[ -n "${ACTION}" && ! "${ACTION}" =~ ^[a-z0-9-]+$ ]]; then
  echo "refusing: invalid action name" >&2
  exit 2
fi

assert_root_owned_not_writable() {
  local path="$1"
  local label="$2"
  # Check -L before -e so dangling symlinks are rejected explicitly.
  if [[ -L "${path}" ]]; then
    echo "refusing: ${label} must not be a symlink (possibly dangling): ${path} -> $(readlink "${path}" 2>/dev/null || true)" >&2
    exit 1
  fi
  if [[ ! -e "${path}" ]]; then
    echo "missing ${label}: ${path}" >&2
    exit 1
  fi
  local owner mode mode_oct
  owner="$(stat -c '%U' "${path}")"
  mode="$(stat -c '%a' "${path}")"
  if [[ "${owner}" != "root" ]]; then
    echo "refusing: ${label} owner is ${owner}, want root: ${path}" >&2
    exit 1
  fi
  # Disallow group/world write bits (0022).
  mode_oct=$((8#${mode}))
  if (( (mode_oct & 8#022) != 0 )); then
    echo "refusing: ${label} mode ${mode} is group/world-writable: ${path}" >&2
    exit 1
  fi
}

assert_parent_trust_boundary() {
  local path="$1"
  local label="$2"
  if [[ -L "${path}" ]]; then
    echo "refusing: ${label} must not be a symlink (possibly dangling): ${path}" >&2
    exit 1
  fi
  if [[ ! -d "${path}" ]]; then
    echo "refusing: ${label} is not a directory: ${path}" >&2
    exit 1
  fi
  local owner mode mode_oct
  owner="$(stat -c '%U' "${path}")"
  mode="$(stat -c '%a' "${path}")"
  if [[ "${owner}" != "root" ]]; then
    echo "refusing: ${label} owner is ${owner}, want root: ${path}" >&2
    exit 1
  fi
  mode_oct=$((8#${mode}))
  if (( (mode_oct & 8#022) != 0 )); then
    echo "refusing: ${label} mode ${mode} is group/world-writable: ${path}" >&2
    exit 1
  fi
}

assert_trusted_lib() {
  assert_root_owned_not_writable "${TRUSTED_LIB}" "trusted lib dir"
  # Directory itself should not be writable by non-root (0755 or tighter).
  local dmode
  dmode="$(stat -c '%a' "${TRUSTED_LIB}")"
  if [[ "${dmode}" != "755" && "${dmode}" != "750" && "${dmode}" != "700" ]]; then
    echo "refusing: trusted lib mode ${dmode} (want 755/750/700): ${TRUSTED_LIB}" >&2
    exit 1
  fi
  # No symlinks or special files anywhere under the trusted tree.
  if [[ -n "$(find "${TRUSTED_LIB}" -type l -print -quit)" ]]; then
    echo "refusing: symlink(s) inside trusted lib:" >&2
    find "${TRUSTED_LIB}" -type l -print >&2
    exit 1
  fi
  if [[ -n "$(find "${TRUSTED_LIB}" ! -type d ! -type f -print -quit)" ]]; then
    echo "refusing: unexpected special file(s) inside trusted lib:" >&2
    find "${TRUSTED_LIB}" ! -type d ! -type f -print >&2
    exit 1
  fi
}

run_trusted() {
  local script_name="$1"
  shift
  local script_path="${TRUSTED_LIB}/${script_name}"
  assert_trusted_lib
  assert_root_owned_not_writable "${script_path}" "trusted script"
  if [[ -L "${script_path}" ]]; then
    echo "refusing: trusted script is a symlink: ${script_path}" >&2
    exit 1
  fi
  if [[ ! -f "${script_path}" ]]; then
    echo "missing trusted script: ${script_path}" >&2
    exit 1
  fi
  # Force migrations / repo path away from writable checkouts.
  export REPO_ROOT="${TRUSTED_LIB}"
  export VALUEOR_SELFHOST_TRUSTED_LIB="${TRUSTED_LIB}"
  # shellcheck disable=SC1090
  case "${script_name}" in
    *.sh)
      bash "${script_path}" "$@"
      ;;
    *)
      echo "refusing: unsupported trusted script type: ${script_name}" >&2
      exit 2
      ;;
  esac
}

case "${ACTION}" in
  preflight)
    run_trusted preflight.sh
    ;;
  install-docker)
    CONFIRM=install-docker run_trusted install-docker.sh
    ;;
  install-stack)
    CONFIRM=install-selfhost-parallel run_trusted install.sh
    ;;
  install-memory-alert)
    CONFIRM=install-memory-alert run_trusted install-memory-alert.sh
    ;;
  enable-nginx)
    CONFIRM=enable-supabase-nginx run_trusted enable-nginx.sh
    ;;
  migrate-from-hosted)
    CONFIRM=migrate-from-hosted run_trusted migrate-from-hosted.sh
    ;;
  write-staging-overlay)
    CONFIRM=write-staging-overlay run_trusted write-staging-overlay.sh
    ;;
  install-nightly-dump)
    CONFIRM=install-nightly-dump run_trusted install-nightly-dump.sh
    ;;
  verify)
    run_trusted verify-selfhost.sh
    ;;
  capture-inventory)
    run_trusted capture-rollback-inventory.sh
    ;;
  self-check)
    assert_parent_trust_boundary /usr/local/lib "/usr/local/lib"
    assert_parent_trust_boundary /usr/local/sbin "/usr/local/sbin"
    assert_parent_trust_boundary /etc/sudoers.d "/etc/sudoers.d"
    assert_trusted_lib
    assert_root_owned_not_writable "${TRUSTED_WRAPPER}" "installed wrapper"
    if [[ ! -f "${TRUSTED_WRAPPER}" ]]; then
      echo "refusing: wrapper is not a regular file: ${TRUSTED_WRAPPER}" >&2
      exit 1
    fi
    echo "trusted_lib=${TRUSTED_LIB}"
    echo "wrapper=${TRUSTED_WRAPPER}"
    echo "self_check=ok"
    ;;
  *)
    echo "Usage: ${TRUSTED_WRAPPER} {preflight|install-docker|install-stack|install-memory-alert|enable-nginx|migrate-from-hosted|write-staging-overlay|install-nightly-dump|verify|capture-inventory|self-check}" >&2
    exit 2
    ;;
esac
