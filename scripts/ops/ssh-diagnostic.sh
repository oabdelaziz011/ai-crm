#!/usr/bin/env bash
# ValueOR Contabo SSH diagnostic — READ ONLY
# Target host context: Ubuntu 24.04, root key auth troubleshooting.
#
# DO NOT run until the owner explicitly approves.
# This script must never modify SSH/firewall settings, never chmod/chown
# auth files, and never restart/reload ssh/sshd.
#
# After approval, from an already-authenticated root shell (Contabo VNC):
#   EXPECTED_PUBKEY_COMMENT=valueor-contabo bash /tmp/ssh-diagnostic.sh
#
# Report is always written to:
#   /tmp/valueor-ssh-diagnostic-report.txt
#
# Optional override:
#   EXPECTED_PUBKEY_COMMENT=valueor-contabo REPORT=/tmp/custom.txt bash /tmp/ssh-diagnostic.sh

set -euo pipefail

EXPECTED_COMMENT="${EXPECTED_PUBKEY_COMMENT:-valueor-contabo}"
REPORT="${REPORT:-/tmp/valueor-ssh-diagnostic-report.txt}"
OUT_TS="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

section() {
  printf '\n======== %s ========\n' "$1"
}

safe_ls() {
  # Permissions only; never cat private keys.
  local path="$1"
  if [[ -e "$path" ]]; then
    # shellcheck disable=SC2012
    ls -ldn "$path" 2>/dev/null || ls -ld "$path"
    if [[ -d "$path" ]]; then
      # shellcheck disable=SC2012
      ls -lan "$path" 2>/dev/null || ls -la "$path"
    fi
  else
    echo "MISSING: $path"
  fi
}

run_diagnostic() {
  echo "ValueOR SSH diagnostic (read-only)"
  echo "timestamp_utc=$OUT_TS"
  echo "hostname=$(hostname 2>/dev/null || true)"
  echo "uname=$(uname -a 2>/dev/null || true)"
  echo "whoami=$(whoami 2>/dev/null || true)"
  echo "expected_pubkey_comment=$EXPECTED_COMMENT"
  echo "report_path=$REPORT"

  section "1. /root and /root/.ssh permissions"
  safe_ls /root
  safe_ls /root/.ssh
  if [[ -f /root/.ssh/authorized_keys ]]; then
    # shellcheck disable=SC2012
    ls -ln /root/.ssh/authorized_keys 2>/dev/null || ls -l /root/.ssh/authorized_keys
    echo "authorized_keys_bytes=$(wc -c < /root/.ssh/authorized_keys | tr -d ' ')"
    echo "authorized_keys_lines=$(grep -cve '^[[:space:]]*$' /root/.ssh/authorized_keys || true)"
    echo "authorized_keys_noncomment_lines=$(grep -Eve '^[[:space:]]*(#|$)' /root/.ssh/authorized_keys | wc -l | tr -d ' ')"
  else
    echo "MISSING: /root/.ssh/authorized_keys"
  fi

  # Do not print private key material if present; only note existence + mode.
  section "1b. Private key files under /root/.ssh (existence/mode only)"
  if [[ -d /root/.ssh ]]; then
    shopt -s nullglob
    for f in /root/.ssh/id_* /root/.ssh/*_key /root/.ssh/*.pem; do
      base="$(basename "$f")"
      case "$base" in
        *.pub) continue ;;
      esac
      # shellcheck disable=SC2012
      ls -ln "$f" 2>/dev/null || ls -l "$f"
    done
    shopt -u nullglob
  else
    echo "no /root/.ssh directory"
  fi

  section "2. authorized_keys public key fingerprints (safe)"
  if [[ -f /root/.ssh/authorized_keys ]]; then
    if command -v ssh-keygen >/dev/null 2>&1; then
      ssh-keygen -lf /root/.ssh/authorized_keys 2>&1 || true
      echo "--- filter comment=$EXPECTED_COMMENT ---"
      ssh-keygen -lf /root/.ssh/authorized_keys 2>/dev/null | grep -F "$EXPECTED_COMMENT" || echo "no_line_matching_comment"
    else
      echo "ssh-keygen_missing"
    fi
    echo "--- key type / comment columns only (no private key material; no full key body) ---"
    awk 'NF && $1 !~ /^#/ { print "algo=" $1 " comment=" $NF " len_field2=" length($2) }' /root/.ssh/authorized_keys
  else
    echo "skip: authorized_keys missing"
  fi

  section "3. Effective sshd settings (sshd -T)"
  if command -v sshd >/dev/null 2>&1; then
    if sshd -T >/tmp/valueor-sshd-T.out 2>/tmp/valueor-sshd-T.err; then
      grep -Ei '^(permitrootlogin|pubkeyauthentication|authorizedkeysfile|strictmodes|passwordauthentication|challengeresponseauthentication|kbdinteractiveauthentication|usepam|authenticationmethods|pubkeyacceptedalgorithms|hostkeyalgorithms|ciphers|macs|kexalgorithms|maxauthtries|loglevel) ' /tmp/valueor-sshd-T.out || true
      echo "--- full sshd -T dump saved /tmp/valueor-sshd-T.out (tmp diagnostic only) ---"
    else
      echo "sshd -T failed:"
      cat /tmp/valueor-sshd-T.err 2>/dev/null || true
    fi
  else
    echo "sshd_binary_missing"
  fi

  section "4. sshd_config Include files (paths only + matching directives)"
  for cfg in /etc/ssh/sshd_config /etc/ssh/sshd_config.d/*.conf; do
    [[ -e "$cfg" ]] || continue
    echo "FILE $cfg"
    # shellcheck disable=SC2012
    ls -ln "$cfg" 2>/dev/null || ls -l "$cfg"
    grep -Ein '^(PermitRootLogin|PubkeyAuthentication|AuthorizedKeysFile|StrictModes|PasswordAuthentication|ChallengeResponseAuthentication|KbdInteractiveAuthentication|UsePAM|AuthenticationMethods|PubkeyAcceptedAlgorithms|PubkeyAcceptedKeyTypes)' "$cfg" 2>/dev/null || true
  done

  section "5. SSH service status (read-only)"
  if command -v systemctl >/dev/null 2>&1; then
    systemctl is-active ssh 2>/dev/null || systemctl is-active sshd 2>/dev/null || true
    systemctl is-enabled ssh 2>/dev/null || systemctl is-enabled sshd 2>/dev/null || true
    systemctl status ssh --no-pager -l 2>/dev/null | sed -n '1,25p' || \
      systemctl status sshd --no-pager -l 2>/dev/null | sed -n '1,25p' || true
  else
    service ssh status 2>/dev/null | sed -n '1,20p' || true
  fi

  section "6. Listening SSH sockets"
  if command -v ss >/dev/null 2>&1; then
    ss -lntp 2>/dev/null | grep -E ':22\b' || echo "no_listener_grep_22"
  elif command -v netstat >/dev/null 2>&1; then
    netstat -lntp 2>/dev/null | grep -E ':22\b' || true
  fi

  section "7. Recent auth / ssh logs (last matching lines)"
  if command -v journalctl >/dev/null 2>&1; then
    echo "--- journalctl -u ssh (last 80) ---"
    journalctl -u ssh -n 80 --no-pager 2>/dev/null || journalctl -u sshd -n 80 --no-pager 2>/dev/null || true
    echo "--- journalctl AUTH/SSH keywords (last 24h, capped) ---"
    journalctl --since '24 hours ago' --no-pager 2>/dev/null \
      | grep -Ei 'sshd|Accepted publickey|Failed publickey|authenticating|signature|AuthorizedKeys|root' \
      | tail -n 120 || true
  fi
  if [[ -f /var/log/auth.log ]]; then
    echo "--- /var/log/auth.log (sshd, last 80 matches) ---"
    grep -E 'sshd\[' /var/log/auth.log | tail -n 80 || true
  fi

  section "8. Home directory ownership sanity (StrictModes)"
  id root 2>/dev/null || true
  stat -c 'path=%n mode=%a uid=%u gid=%g user=%U group=%G' /root /root/.ssh /root/.ssh/authorized_keys 2>/dev/null || \
    stat /root /root/.ssh /root/.ssh/authorized_keys 2>/dev/null || true

  section "9. SSH client algorithm defaults (local OpenSSH version on server)"
  ssh -V 2>&1 || true
  ssh -Q PubkeyAcceptedAlgorithms 2>/dev/null | tr '\n' ' ' | fold -s -w 100 || true
  echo
  ssh -Q hostkeyalgorithms 2>/dev/null | tr '\n' ' ' | fold -s -w 100 || true
  echo

  section "10. DONE"
  echo "read_only_complete=1"
  echo "report_saved=$REPORT"
  echo "reminder=Do not chmod/chown/restart from this script; apply fixes only after owner approval."
}

# Save report with a plain tee path (no nested bash -c / date-expansion escaping).
run_diagnostic 2>&1 | tee "$REPORT"
echo "report_path=$REPORT"
