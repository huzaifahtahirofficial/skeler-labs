# Skeler Labs - memoryleak
#
# MemoryLeak publishes a browser Redis console on 8080 backed by the
# unauthenticated redis-server on loopback 6379. The Go API derives a
# per-session pretty hostname (LAB_PRETTY_HOST) that the entrypoint maps to
# loopback, and every console command is a real RESP request against Redis.
#
# The proof is seeded as the `flag` key at startup, then removed from the
# environment. This image holds a console into a live service, so it is
# Pro-tier: free Fly slots never run it.
#
# TTL: entrypoint.sh runs the console under `timeout` (LAB_TTL_SECONDS, default 3600).

FROM node:24-bookworm-slim

LABEL org.opencontainers.image.title="skeler-lab-memoryleak" \
      org.opencontainers.image.description="Training lab: unauthenticated Redis behind a browser console" \
      org.opencontainers.image.vendor="SkelerSecurity"

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates dnsutils file git iproute2 iputils-ping less nano \
      netcat-openbsd nmap passwd procps psmisc python3 python3-pip redis-server \
      redis-tools socat vim-tiny \
 && rm -rf /var/lib/apt/lists/*

# The package normally creates the redis account in postinst, but a container
# build can skip that; create it when missing and give it a private data dir.
RUN if ! getent group redis >/dev/null; then groupadd --system redis; fi \
 && if ! id redis >/dev/null 2>&1; then useradd --system --gid redis --home-dir /var/lib/redis --shell /usr/sbin/nologin redis; fi \
 && install -d -o redis -g redis -m 750 /var/lib/redis

# The console runs as operator, distinct from redis, so it cannot read the
# server's memory or files directly. Debian already ships an operator group.
RUN if ! getent group operator >/dev/null; then groupadd --system operator; fi \
 && useradd -m -u 10001 -g operator -s /bin/bash operator

COPY redis.conf /etc/redis/redis-lab.conf

WORKDIR /app
COPY server.js ./
COPY public/ ./public/
COPY entrypoint.sh ./
RUN chmod 755 entrypoint.sh

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["/app/entrypoint.sh"]
