#!/usr/bin/env bash
# Install Docker Engine + Compose plugin on Contabo (Ubuntu/Debian).
# Parallel stack prerequisite. Does not touch ValueOR Production API/FE.
set -euo pipefail
CONFIRM="${CONFIRM:-}"
if [[ "${CONFIRM}" != "install-docker" ]]; then
  echo "Refusing: set CONFIRM=install-docker"
  exit 1
fi
if [[ "$(id -u)" -ne 0 ]]; then
  echo "must run as root"
  exit 1
fi

if command -v docker >/dev/null 2>&1; then
  docker --version
  docker compose version || true
  echo "docker_already_installed=yes"
  exit 0
fi

export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y ca-certificates curl gnupg
install -m 0755 -d /etc/apt/keyrings
if [[ ! -f /etc/apt/keyrings/docker.asc ]]; then
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
fi
. /etc/os-release
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
  >/etc/apt/sources.list.d/docker.list
apt-get update -y
apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable --now docker
docker --version
docker compose version
# Allow gha-runner to use docker if present
if id gha-runner >/dev/null 2>&1; then
  usermod -aG docker gha-runner || true
fi
echo "docker_install=ok"
