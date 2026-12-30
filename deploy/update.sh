#!/usr/bin/env bash
# The newest code from GitHub, and changed settings from deploy/.env
set -euo pipefail
cd "$(dirname "$0")"
git -C .. pull --ff-only
docker compose build
docker compose up -d --remove-orphans
bash ./wait.sh
docker image prune -f >/dev/null
