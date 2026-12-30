#!/usr/bin/env bash
# The database → R2. Runs every night. The videos are already in R2.
set -euo pipefail
cd "$(dirname "$0")"
docker compose exec -T mongo mongodump --quiet --db ourcloud --archive --gzip | docker compose run --rm --no-deps -T gateway node ../scripts/backup.js put
