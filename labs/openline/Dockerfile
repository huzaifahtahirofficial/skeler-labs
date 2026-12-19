# Skeler Labs - openline
#
# OpenLine publishes a full root attack shell through ttyd on 8080. The Go API
# derives a per-session pretty hostname (LAB_PRETTY_HOST) that the entrypoint
# maps to loopback, and the shell lands as root inside its own user/pid/mount
# namespace while the proof stays owned by an account outside that namespace.
# The telnet line binds loopback behind it.
#
# This image holds a shell, so it is a Pro-tier lab: free Fly slots never run
# it. The browser terminal lands in a root shell inside the analyst namespace;
# the telnet login lands as `operator`, whose backup directory holds the
# per-session proof.
#
# TTL: entrypoint.sh runs ttyd under `timeout` (LAB_TTL_SECONDS, default 3600).
# On Fly, auto_destroy then deletes the Machine.

FROM node:24-bookworm-slim

ARG TTYD_VERSION=1.7.7
ARG TTYD_SHA256=8a217c968aba172e0dbf3f34447218dc015bc4d5e59bf51db2f2cd12b7be4f55

LABEL org.opencontainers.image.title="skeler-lab-openline" \
      org.opencontainers.image.description="Training lab: exposed cleartext telnet line behind a full root attack shell" \
      org.opencontainers.image.vendor="SkelerSecurity"

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl dnsutils file git inetutils-telnet inetutils-telnetd \
      iproute2 iputils-ping less login nano netcat-openbsd nmap passwd procps \
      psmisc python3 python3-pip socat sudo vim-tiny xinetd \
 && curl -fsSL -o /usr/local/bin/ttyd \
      "https://github.com/tsl0922/ttyd/releases/download/${TTYD_VERSION}/ttyd.x86_64" \
 && echo "${TTYD_SHA256}  /usr/local/bin/ttyd" | sha256sum -c - \
 && chmod 755 /usr/local/bin/ttyd \
 && pip3 install --break-system-packages --no-cache-dir \
      grpcio grpcio-tools protobuf \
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

# The browser shell starts from the analyst account and maps it to root inside
# a user namespace, so /home/operator stays 700 and the proof only comes through
# the telnet login.
RUN useradd -m -u 10002 -U -s /bin/bash analyst \
 && printf '%s\n' \
      'Defaults !requiretty' \
      'analyst ALL=(ALL) NOPASSWD:ALL' \
      'operator ALL=(ALL) NOPASSWD:ALL' \
      > /etc/sudoers.d/lab \
 && chmod 440 /etc/sudoers.d/lab

RUN printf '%s\n' \
      'OpenLine maintenance console - Meridian Field Services' \
      'Legacy cleartext line. Authorised operators only.' \
      > /etc/issue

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
