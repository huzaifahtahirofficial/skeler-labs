# Skeler Labs - anondrop
#
# AnonDrop exposes the vulnerable anonymous FTP service through a browser file
# browser on 8080. The Go API derives a per-session pretty hostname
# (LAB_PRETTY_HOST) that the entrypoint maps to loopback. vsftpd (2121) serves
# the anonymous root behind a small zero-dependency Node FTP client; no shell
# is forked for the web surface.
#
# The proof is seeded into /srv/ftp/pub and owned by the ftp account, so it can
# only be read through the anonymous FTP service; the browser server runs as
# operator and cannot read it from disk.
#
# TTL: entrypoint.sh runs the web server under `timeout` (LAB_TTL_SECONDS,
# default 3600).

FROM node:24-bookworm-slim

LABEL org.opencontainers.image.title="skeler-lab-anondrop" \
      org.opencontainers.image.description="Training lab: anonymous FTP behind a browser file browser" \
      org.opencontainers.image.vendor="SkelerSecurity"

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl dnsutils file git iproute2 iputils-ping less nano \
      netcat-openbsd nmap passwd procps psmisc python3 python3-pip socat sudo \
      tnftp vim-tiny vsftpd \
 && pip3 install --break-system-packages --no-cache-dir \
      grpcio grpcio-tools protobuf \
 && rm -rf /var/lib/apt/lists/*

# vsftpd serves anonymous visitors as the ftp account. The base image does not
# guarantee that account, so create it when it is missing.
RUN if ! getent group ftp >/dev/null; then groupadd --system ftp; fi \
 && if ! id ftp >/dev/null 2>&1; then useradd --system --gid ftp --home-dir /srv/ftp --shell /usr/sbin/nologin ftp; fi

# The browser server starts from operator, separate from ftp, so it cannot read
# the proof that anonymous FTP can. Debian already ships an operator group, so
# create it only if missing and join it.
RUN if ! getent group operator >/dev/null; then groupadd --system operator; fi \
 && useradd -m -u 10001 -g operator -s /bin/bash operator

COPY vsftpd.conf /etc/vsftpd.conf
# Debian ships the client as tnftp (the `ftp` package is transitional and
# installs no binary), so expose the conventional `ftp` command.
RUN ln -sf "$(command -v tnftp)" /usr/local/bin/ftp \
 && install -d -o root -g root -m 755 /srv/ftp/pub \
 && install -d -o root -g root -m 755 /var/run/vsftpd/empty

WORKDIR /app
COPY server.js ./
COPY public/ ./public/
COPY entrypoint.sh ./
RUN chmod 755 entrypoint.sh

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["/app/entrypoint.sh"]
