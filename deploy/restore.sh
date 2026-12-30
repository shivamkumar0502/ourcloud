#!/usr/bin/env bash
# bash deploy/restore.sh 07     the database as it was on the 7th. What came later is LOST.
set -euo pipefail
cd "$(dirname "$0")"
[[ "${1:-}" =~ ^[0-9][0-9]$ ]] || { echo 'Which day? Two digits, for example:  bash deploy/restore.sh 07' >&2; exit 2; }
if [ -z "${YES:-}" ]; then read -rp "Replace the whole database with the backup of day $1? Type YES: " answer </dev/tty; [ "$answer" = YES ] || exit 1; fi
file="$(mktemp)"; trap 'rm -f "$file"' EXIT
docker compose run --rm --no-deps -T gateway node ../scripts/backup.js get "$1" > "$file"
docker compose stop gateway worker live
docker compose exec -T mongo mongorestore --quiet --drop --archive --gzip < "$file" && echo 'Restored.'
docker compose up -d
bash ./wait.sh
