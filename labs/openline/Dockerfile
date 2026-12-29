# Skeler Labs - openline
#
# OpenLine exposes the legacy cleartext telnet line through a browser telnet
# console on 8080. The Go API derives a per-session pretty hostname
# (LAB_PRETTY_HOST) that the entrypoint maps to loopback and a WireGuard lab
# address (LAB_WG_IP) that the line binds to. A small zero-dependency Node
# server bridges the browser session to the real xinetd + telnetd service on
# 2323; no shell is forked for the web surface.
#
# The telnet login lands as `operator`, whose archived backup holds the
# per-session proof. The browser server runs as `analyst` and cannot read the
# proof directly.
#
# TTL: entrypoint.sh runs the web console under `timeout` (LAB_TTL_SECONDS,
# default 3600). On Fly, auto_destroy then deletes the Machine.

FROM node:24-bookworm-slim

LABEL org.opencontainers.image.title="skeler-lab-openline" \
      org.opencontainers.image.description="Training lab: exposed cleartext telnet line behind a browser telnet console" \
      org.opencontainers.image.vendor="SkelerSecurity"

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl dnsutils file git inetutils-telnet inetutils-telnetd \
      iproute2 iputils-ping less login nano netcat-openbsd nmap passwd procps \
      psmisc python3 python3-pip socat sudo vim-tiny xinetd \
 && pip3 install --break-system-packages --no-cache-dir \
      grpcio grpcio-tools protobuf \
 && rm -rf /var/lib/apt/lists/*

# inetutils telnetd only runs under an inetd, so xinetd supplies the socket.
# xinetd stays in the foreground (entrypoint supervises it) and the entrypoint
# pins the bind address per session.
COPY xinetd.conf /etc/xinetd.conf
COPY xinetd-openline.conf /etc/xinetd.d/openline

# Weak shared credentials are the point of the lab: the line was never moved
# off the operator/operator pair. The `login` package already ships an
# `operator` group, so the account joins it instead of creating a new one.
RUN useradd -m -u 10001 -g operator -s /bin/bash operator \
 && usermod --password '$6$skeleropenline$vsixO/3MYAZU4QK1x.au8uDJVgNcGEFImeG.UZR6HRBDU4qYdRBHVbNUaE1GBlMWe2oleuE1Ugumk/iduF/XZ0' operator

# The browser console runs as analyst, so /home/operator stays 700 and the
# proof only comes through the telnet login.
RUN useradd -m -u 10002 -U -s /bin/bash analyst

RUN printf '%s\n' \
      'OpenLine maintenance console - Meridian Field Services' \
      'Legacy cleartext line. Authorised operators only.' \
      > /etc/issue

WORKDIR /app
COPY server.js ./
COPY public/ ./public/
COPY entrypoint.sh ./
RUN chmod 755 entrypoint.sh

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["/app/entrypoint.sh"]
