# Skeler Labs - openline
#
# First interactive terminal lab. ttyd is wrapped by a Node token gate on the
# published port, so the shared slot URL is useless without the per-session
# LAB_TOKEN the API appends as ?token=. ttyd and the telnet line bind loopback
# only; 8080 is the sole public listener.
#
# This image holds a shell, so it is a Pro-tier lab: free Fly slots never run
# it. The browser terminal lands as the unprivileged `analyst` account, which
# has nmap and telnet but cannot read the proof; the telnet login lands as
# `operator`, whose backup directory holds the per-session proof.
#
# TTL: entrypoint.sh runs node under `timeout` (LAB_TTL_SECONDS, default 3600).
# On Fly, auto_destroy then deletes the Machine.

FROM node:24-bookworm-slim

ARG TTYD_VERSION=1.7.7
ARG TTYD_SHA256=8a217c968aba172e0dbf3f34447218dc015bc4d5e59bf51db2f2cd12b7be4f55

LABEL org.opencontainers.image.title="skeler-lab-openline" \
      org.opencontainers.image.description="Training lab: exposed cleartext telnet line behind a token-gated terminal wrapper" \
      org.opencontainers.image.vendor="SkelerSecurity"

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl inetutils-telnet inetutils-telnetd login nmap passwd xinetd \
 && curl -fsSL -o /usr/local/bin/ttyd \
      "https://github.com/tsl0922/ttyd/releases/download/${TTYD_VERSION}/ttyd.x86_64" \
 && echo "${TTYD_SHA256}  /usr/local/bin/ttyd" | sha256sum -c - \
 && chmod 755 /usr/local/bin/ttyd \
 && apt-get purge -y curl \
 && apt-get autoremove -y \
 && rm -rf /var/lib/apt/lists/*

# inetutils telnetd only runs under an inetd, so xinetd supplies the socket.
# xinetd stays in the foreground (entrypoint supervises it) and binds the line
# to loopback.
COPY xinetd.conf /etc/xinetd.conf
COPY xinetd-openline.conf /etc/xinetd.d/openline

# Weak shared credentials are the point of the lab: the line was never moved
# off the operator/operator pair. The `login` package already ships an
# `operator` group, so the account joins it instead of creating a new one.
RUN useradd -m -u 10001 -g operator -s /bin/bash operator \
 && usermod --password '$6$skeleropenline$vsixO/3MYAZU4QK1x.au8uDJVgNcGEFImeG.UZR6HRBDU4qYdRBHVbNUaE1GBlMWe2oleuE1Ugumk/iduF/XZ0' operator

# The browser terminal runs as analyst: it can scan and telnet loopback, but
# /home/operator is 700, so the proof only comes through the telnet login.
RUN useradd -m -u 10002 -U -s /bin/bash analyst

RUN printf '%s\n' \
      'OpenLine maintenance console - Meridian Field Services' \
      'Legacy cleartext line. Authorised operators only.' \
      > /etc/issue

COPY lab-shell /usr/local/bin/lab-shell
COPY lab-banner /etc/lab-banner
RUN chmod 755 /usr/local/bin/lab-shell

WORKDIR /app
COPY package.json server.js entrypoint.sh ./
RUN chmod 755 entrypoint.sh

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["/app/entrypoint.sh"]
