#!/usr/bin/env bash
# Offline security contract tests for valueor-selfhost-bootstrap.sh (no Contabo required).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="${ROOT}/valueor-selfhost-bootstrap.sh"
fail=0

assert_grep() {
  local pat="$1" msg="$2"
  if ! grep -qE "${pat}" "${SRC}"; then
    echo "FAIL: ${msg}"
    fail=1
  else
    echo "PASS: ${msg}"
  fi
}

assert_grep 'TRUSTED_LIB="/usr/local/lib/valueor-selfhost"' "fixed trusted lib path"
assert_grep 'unset TOOL_DIR REPO_ROOT GITHUB_WORKSPACE' "clears path override env"
assert_grep 'if \[\[ -L "\$\{path\}" \]\]' "symlink check present"
assert_grep 'assert_parent_trust_boundary /usr/local/lib' "parent /usr/local/lib checked"
assert_grep 'assert_parent_trust_boundary /usr/local/sbin' "parent /usr/local/sbin checked"
assert_grep 'assert_parent_trust_boundary /etc/sudoers.d' "parent /etc/sudoers.d checked"
assert_grep 'find "\$\{TRUSTED_LIB\}" -type l' "trusted lib symlink scan"
assert_grep 'find "\$\{TRUSTED_LIB\}" ! -type d ! -type f' "trusted lib special-file scan"
assert_grep 'extra arguments not allowed' "rejects extra args"

# Must NOT resolve tools from writable checkouts (unset of overrides is required).
if grep -vE '^\s*#' "${SRC}" | grep -qE '\$\{GITHUB_WORKSPACE\}|\$GITHUB_WORKSPACE|/opt/valueor/deploy'; then
  echo "FAIL: resolves tools via GITHUB_WORKSPACE or /opt/valueor/deploy"
  fail=1
else
  echo "PASS: no tool resolution via GITHUB_WORKSPACE|/opt/valueor/deploy"
fi
if grep -vE '^\s*#' "${SRC}" | grep -qE 'unset .*GITHUB_WORKSPACE'; then
  echo "PASS: explicitly unsets GITHUB_WORKSPACE"
else
  echo "FAIL: must unset GITHUB_WORKSPACE"
  fail=1
fi

# Action allowlist must not include a sync-from-writable-checkout action.
if grep -qE 'sync-from-|install-trusted-tools|copy-from-repo' "${SRC}"; then
  echo "FAIL: wrapper must not sync tools from writable paths"
  fail=1
else
  echo "PASS: no sync-from-writable action"
fi

test -f "${ROOT}/SUPABASE_DOCKER_REF"
ref="$(tr -d '[:space:]' <"${ROOT}/SUPABASE_DOCKER_REF")"
if [[ "${ref}" =~ ^[a-fA-F0-9]{40}$ ]]; then
  echo "PASS: SUPABASE_DOCKER_REF is 40-char SHA (${ref})"
else
  echo "FAIL: SUPABASE_DOCKER_REF not a commit SHA: ${ref}"
  fail=1
fi

if (( fail != 0 )); then
  echo "bootstrap_security_tests=FAIL"
  exit 1
fi
echo "bootstrap_security_tests=PASS"
