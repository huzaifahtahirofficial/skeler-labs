# Skeler Labs - cookiehijack
#
# Intentionally vulnerable training image: the portal trusts a plain, unsigned
# `role` cookie. The per-session proof is handed in at startup via LAB_FLAG and
# never baked into a layer.
#
# The container holds no shell tooling beyond the base Alpine busybox and no
# outbound application logic, so a solved lab cannot be used as a pivot.
#
# TTL: entrypoint.sh runs node under `timeout` (LAB_TTL_SECONDS, default 3600).
# On Fly, auto_destroy then deletes the Machine.

FROM node:24-alpine AS build

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server.js entrypoint.sh ./
RUN chmod 755 entrypoint.sh

FROM node:24-alpine

LABEL org.opencontainers.image.title="skeler-lab-cookiehijack" \
      org.opencontainers.image.description="Training lab: unsigned role cookie privilege escalation" \
      org.opencontainers.image.vendor="SkelerSecurity"

RUN adduser -D -H -u 10001 lab

WORKDIR /app
COPY --from=build /app ./

# Runs as root so the embedded WireGuard bootstrap can configure wg0 and
# nftables; init_web.sh drops the lab server to the lab user.
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1

ENTRYPOINT ["/app/entrypoint.sh"]
