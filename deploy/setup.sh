#!/usr/bin/env bash
# Puts ourcloud online on a fresh Ubuntu server. Run it again at any time: it keeps your settings and data.
#   git clone https://github.com/shivamkumar0502/ourcloud /opt/ourcloud
#   bash /opt/ourcloud/deploy/setup.sh
set -euo pipefail
cd "$(dirname "$0")"
say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
stop() { printf '\n%s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || stop 'Run this as root:  sudo bash deploy/setup.sh'
command -v apt-get >/dev/null || stop 'This needs Ubuntu (22.04 or 24.04) or Debian.'
memory=$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo)
[ "$memory" -ge 3500 ] || stop "This server has only $memory MB of memory. ourcloud needs 4 GB, better 8 GB."
[ "$(df --output=avail -BG / | tail -1 | tr -dc 0-9)" -ge 15 ] || stop 'Less than 15 GB of disk are free.'

# ---------- 1. Docker ----------
if ! docker compose version >/dev/null 2>&1 || ! docker buildx version >/dev/null 2>&1; then
  say 'Installing Docker'
  apt-get update -q
  command -v curl >/dev/null || apt-get install -y -q curl
  DEBIAN_FRONTEND=noninteractive apt-get install -y -q docker.io docker-compose-v2 docker-buildx
fi
docker info >/dev/null 2>&1 || systemctl enable --now docker

# Preparing videos needs memory for a moment. Without swap Linux would kill the database then.
if [ "$memory" -lt 12000 ] && [ -z "$(swapon --show 2>/dev/null)" ] && [ ! -e /swapfile ]; then
  say 'Adding 4 GB of swap'
  if fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap -q /swapfile && swapon /swapfile; then
    echo '/swapfile none swap sw 0 0' >> /etc/fstab
  else rm -f /swapfile; echo 'This server does not allow swap. Going on without it.'; fi
fi

# ---------- 2. Settings ----------
ask() { # name, question, hidden?
  local value="${!1:-}"
  while [ -z "$value" ]; do
    if [ -n "${3:-}" ]; then read -rsp "$2: " value </dev/tty; echo; else read -rp "$2: " value </dev/tty; fi
    value="$(printf %s "$value" | tr -d "[:space:]'\"")"
  done
  printf -v "$1" %s "$value"
}
random() { od -An -tx1 -N32 /dev/urandom | tr -d ' \n'; }
if [ ! -f .env ]; then
  say 'Your settings (they stay on this server, in deploy/.env)'
  ask DOMAIN 'Domain, for example ourcloud.in'
  DOMAIN="$(printf %s "$DOMAIN" | tr 'A-Z' 'a-z' | sed -E 's#^https?://##; s#/.*$##')"
  [[ "$DOMAIN" =~ ^([a-z0-9-]+\.)+[a-z]{2,}$ ]] || stop "\"$DOMAIN\" is not a domain."
  ask R2_ENDPOINT 'R2 address, https://<account id>.r2.cloudflarestorage.com'
  ask R2_BUCKET 'Name of the R2 bucket'
  ask R2_ACCESS_KEY_ID 'R2 access key ID'
  ask R2_SECRET_ACCESS_KEY 'R2 secret access key (you will not see it while pasting)' hidden
  (
    umask 077
    cat > .env.new <<SETTINGS
# Settings of this server. After a change:  bash deploy/update.sh
# KEEP A COPY of this file in a safe place. Without MASTER_KEY every API key and webhook secret is lost.
# A value with \$ or # must stand in single quotes:  SMTP_URL='smtps://me:pa\$\$word@smtp.example.com:465'
DOMAIN=$DOMAIN
STORAGE=r2
R2_ENDPOINT=$R2_ENDPOINT
R2_BUCKET=$R2_BUCKET
R2_ACCESS_KEY_ID=$R2_ACCESS_KEY_ID
R2_SECRET_ACCESS_KEY=$R2_SECRET_ACCESS_KEY
R2_REGION=${R2_REGION:-auto}

# Made by setup.sh. Never change them.
MASTER_KEY=$(random)
JWT_SECRET=$(random)
INTERNAL_TOKEN=$(random)

# Email (sign-up links, password reset). Without it nobody can reset a password.
SMTP_URL=
MAIL_FROM=

# Payments. The webhook address for Razorpay is https://$DOMAIN/api/billing/webhook
RAZORPAY_KEY_ID=
RAZORPAY_KEY_SECRET=
RAZORPAY_WEBHOOK_SECRET=

# AI subtitles, https://console.groq.com/keys
TRANSCRIBE_KEY=

# Live classes at the same time. Empty: half of the CPU cores
LIVE_MAX=
SETTINGS
  )
  mv .env.new .env
fi
setting() { sed -n "s/^$1=//p" .env | tail -1 | tr -d "'\""; }
DOMAIN="$(setting DOMAIN)"

# ---------- 3. Does the domain lead here? Without that there is no https certificate. ----------
if [ -z "${SKIP_DNS:-}" ]; then
  # Oracle, Azure, AWS and Google give the server a private address inside. Only somebody outside knows the public one.
  public="$(curl -4 -fsS -m 8 https://checkip.amazonaws.com 2>/dev/null || curl -4 -fsS -m 8 https://api.ipify.org 2>/dev/null || true)"
  public="$(printf %s "$public" | tr -d '[:space:]')"
  [[ "$public" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || public="$(hostname -I | awk '{print $1}')"
  mine=" $public $(hostname -I) "
  theirs="$(getent ahostsv4 "$DOMAIN" | awk 'NR==1 {print $1}' || true)"
  if [ -z "$theirs" ] || [[ "$mine" != *" $theirs "* ]]; then
    stop "$DOMAIN does not lead to this server yet (it leads to: ${theirs:-nowhere}).
At your DNS provider, add this record:   type A   name @ (or the part before your domain)   value $public
At Cloudflare set it to \"DNS only\" (grey cloud). Remove other A and AAAA records of this name.
Wait a few minutes, then run this again."
  fi
  if getent ahostsv6 "$DOMAIN" | awk '{print $1}' | grep -v '^::ffff:' | grep -q :; then echo "Note: $DOMAIN also has an AAAA (IPv6) record. If the site does not open, delete that record."; fi
fi

# ---------- 4. Build and start ----------
say 'Building (5 to 10 minutes the first time)'
docker compose build
say 'Checking R2'
docker compose run --rm --no-deps -T gateway node ../scripts/check-r2.js || stop 'Correct the R2_... lines in deploy/.env, then run this again.'
say 'Starting'
docker compose up -d --remove-orphans
bash ./wait.sh

# ---------- 5. A backup of the database every night ----------
if [ -d /etc/cron.d ]; then
  printf '# ourcloud: the database to R2, every night\nPATH=/usr/sbin:/usr/bin:/sbin:/bin\n20 21 * * * root bash %q >> /var/log/ourcloud-backup.log 2>&1\n' "$PWD/backup.sh" > /etc/cron.d/ourcloud
  command -v cron >/dev/null || DEBIAN_FRONTEND=noninteractive apt-get install -y -q cron
fi

say "ourcloud is online:  https://$DOMAIN"
echo "If it does not open: allow the ports 80, 443 and 1935 (TCP) in the firewall of your server provider.
Settings:  $PWD/.env   (keep a copy of this file somewhere else)
Update:    bash $PWD/update.sh
Logs:      docker compose -f $PWD/compose.yml logs -f --tail 50"
