# Skeler Labs - apileak
#
# Intentionally vulnerable training image: a banking API whose JWT middleware
# accepts alg "none" and whose GraphQL report resolver splices an argument into
# SQL. The per-session proof is handed in at startup via LAB_FLAG and never
# baked into a layer.
#
# The image is dependency-free Node: the server uses node:http and node:sqlite,
# so there is no npm install step and no third-party code in the runtime.
#
# TTL: entrypoint.sh runs node under `timeout` (LAB_TTL_SECONDS, default 3600).
# On Fly, auto_destroy then deletes the Machine.

FROM node:24-alpine

LABEL org.opencontainers.image.title="skeler-lab-apileak" \
      org.opencontainers.image.description="Training lab: JWT none-algorithm bypass and GraphQL injection" \
      org.opencontainers.image.vendor="SkelerSecurity"

RUN adduser -D -H -u 10001 lab

WORKDIR /app
COPY server.js entrypoint.sh ./
RUN chmod 755 entrypoint.sh

# Runs as root so the embedded WireGuard bootstrap can configure wg0 and
# nftables; init_web.sh drops the lab server to the lab user.
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1

ENTRYPOINT ["/app/entrypoint.sh"]
