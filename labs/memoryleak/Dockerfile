# Skeler Labs - memoryleak
#
# MemoryLeak publishes a full root attack shell through ttyd on 8080. The Go
# API derives a per-session pretty hostname (LAB_PRETTY_HOST) that the entrypoint
# maps to loopback, and the shell lands as root inside its own user/pid/mount
# namespace. redis-server (6379) binds loopback behind it.
#
# The proof is seeded as the `flag` key at startup, then removed from the
# environment. This image holds a shell, so it is Pro-tier: free Fly slots
# never run it.
#
# TTL: entrypoint.sh runs ttyd under `timeout` (LAB_TTL_SECONDS, default 3600).

FROM node:24-bookworm-slim

ARG TTYD_VERSION=1.7.7
ARG TTYD_SHA256=8a217c968aba172e0dbf3f34447218dc015bc4d5e59bf51db2f2cd12b7be4f55

LABEL org.opencontainers.image.title="skeler-lab-memoryleak" \
      org.opencontainers.image.description="Training lab: unauthenticated Redis behind a full root attack shell" \
      org.opencontainers.image.vendor="SkelerSecurity"

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl dnsutils file git iproute2 iputils-ping less nano \
      netcat-openbsd nmap passwd procps psmisc python3 python3-pip redis-server \
      redis-tools socat sudo vim-tiny \
 && curl -fsSL -o /usr/local/bin/ttyd \
      "https://github.com/tsl0922/ttyd/releases/download/${TTYD_VERSION}/ttyd.x86_64" \
 && echo "${TTYD_SHA256}  /usr/local/bin/ttyd" | sha256sum -c - \
 && chmod 755 /usr/local/bin/ttyd \
 && pip3 install --break-system-packages --no-cache-dir \
      grpcio grpcio-tools protobuf \
 && rm -rf /var/lib/apt/lists/*

# The package normally creates the redis account in postinst, but a container
# build can skip that; create it when missing and give it a private data dir.
RUN if ! getent group redis >/dev/null; then groupadd --system redis; fi \
 && if ! id redis >/dev/null 2>&1; then useradd --system --gid redis --home-dir /var/lib/redis --shell /usr/sbin/nologin redis; fi \
 && install -d -o redis -g redis -m 750 /var/lib/redis

# The terminal shell starts from operator, distinct from redis, and maps it to
# root inside a user namespace, so it cannot read the server's memory or files
# directly. Debian already ships an operator group, so create it only if missing
# and join it.
RUN if ! getent group operator >/dev/null; then groupadd --system operator; fi \
 && useradd -m -u 10001 -g operator -s /bin/bash operator \
 && printf '%s\n' \
      'Defaults !requiretty' \
      'operator ALL=(ALL) NOPASSWD:ALL' \
      > /etc/sudoers.d/lab \
 && chmod 440 /etc/sudoers.d/lab

COPY redis.conf /etc/redis/redis-lab.conf
COPY lab-shell /usr/local/bin/lab-shell
COPY lab-banner /etc/lab-banner
RUN chmod 755 /usr/local/bin/lab-shell

WORKDIR /app
COPY entrypoint.sh ./
RUN chmod 755 entrypoint.sh

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["/app/entrypoint.sh"]
