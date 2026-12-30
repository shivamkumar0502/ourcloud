# Two images: "app" runs gateway, processing-worker and live-server. "web" is Caddy with the finished dashboard.
FROM node:24-bookworm-slim AS dashboard
WORKDIR /app/dashboard
COPY dashboard/package.json dashboard/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY shared /app/shared
COPY dashboard ./
# On the server the files are in R2, and the home page must not promise something else
RUN STORAGE=r2 npm run build

FROM node:24-bookworm-slim AS app
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY gateway/package.json gateway/package-lock.json gateway/
COPY processing-worker/package.json processing-worker/package-lock.json processing-worker/
COPY live-server/package.json live-server/package-lock.json live-server/
RUN for s in gateway processing-worker live-server; do npm ci --omit=dev --no-audit --no-fund --prefix $s || exit 1; done
COPY shared shared
COPY sdk sdk
COPY scripts scripts
COPY gateway gateway
COPY processing-worker processing-worker
COPY live-server live-server
RUN mkdir -p processing-worker/work live-server/work && chown -R node:node processing-worker/work live-server/work
ENV NODE_ENV=production
USER node

FROM caddy:2-alpine AS web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=dashboard /app/dashboard/dist /srv
