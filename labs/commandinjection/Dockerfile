# Skeler Labs - commandinjection
#
# Intentionally vulnerable training image: a network diagnostics console that
# passes the operator-supplied hostname to the shell without quoting. The
# per-session proof is seeded at /flag.txt by entrypoint.sh and never baked into
# a layer.
#
# The image is dependency-free Node: the server uses only node core modules,
# so there is no npm install step and no third-party code in the runtime. The
# iputils package supplies ping; file capabilities let the unprivileged lab
# user run it without root.
#
# TTL: entrypoint.sh runs node under `timeout` (LAB_TTL_SECONDS, default 3600).
# On Fly, auto_destroy then deletes the Machine.

FROM node:24-alpine

LABEL org.opencontainers.image.title="skeler-lab-commandinjection" \
      org.opencontainers.image.description="Training lab: OS command injection in a network diagnostics tool" \
      org.opencontainers.image.vendor="SkelerSecurity"

RUN adduser -D -H -u 10001 lab \
 && apk add --no-cache iputils libcap \
 && setcap cap_net_raw+ep /bin/ping \
 && touch /flag.txt \
 && chown lab:lab /flag.txt \
 && chmod 600 /flag.txt

WORKDIR /app
COPY server.js entrypoint.sh ./
RUN chmod 755 entrypoint.sh

# Runs as root so the embedded WireGuard bootstrap can configure wg0 and
# nftables; init_web.sh drops the lab server to the lab user.
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1

ENTRYPOINT ["/app/entrypoint.sh"]
