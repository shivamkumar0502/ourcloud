#!/usr/bin/env bash
# Waits until every service is ready
set -euo pipefail
cd "$(dirname "$0")"
for _ in $(seq 60); do
  # 401 = the gateway is there and asks for a login
  code="$(docker compose exec -T gateway node -e "fetch('http://localhost:3000/accounts/me').then(r=>console.log(r.status),()=>console.log(0))" 2>/dev/null || true)"
  live="$(docker compose exec -T redis redis-cli exists live-server 2>/dev/null | tr -d '\r' || true)"
  if [ "$code" = 401 ] && [ "$live" = 1 ] && [ -n "$(docker compose ps -q --status running worker)" ]; then echo 'Everything is running.'; exit 0; fi
  sleep 3
done
docker compose ps
docker compose logs --tail 3 kafka mongo redis web
docker compose logs --tail 12 gateway worker live
echo 'Something did not start. The reason is in the lines above.' >&2
exit 1
