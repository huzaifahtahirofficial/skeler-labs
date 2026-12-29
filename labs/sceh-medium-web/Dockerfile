# Skeler Labs - sceh-medium-web
#
# SCEH exclusive medium web exam machine. One host carries the full kill chain:
# a public Flask site with an IDOR document viewer and a path-traversal log
# exporter (:80), an internal staging portal with an SSTI template preview
# (:8080), a loopback Redis cache holding the developer's reused SHA-256
# password hash, an SSH account dev_user with a sudo backup script (tar wildcard
# privesc) and two per-session proofs: user.txt (dev_user) and root.txt (root).
#
# The entrypoint reads LAB_FLAG (root.txt) and LAB_FLAG_2 (user.txt), seeds the
# machine at boot and removes the raw flags from the environment. TTL is
# enforced by the entrypoint and the WireGuard bootstrap.
#
# No `lab` user is created so the generic WireGuard bootstrap runs the
# entrypoint as root; the web apps drop to www-data themselves.

FROM debian:bookworm-slim

LABEL org.opencontainers.image.title="skeler-lab-sceh-medium-web" \
      org.opencontainers.image.description="SCEH medium web machine: dual-proof web kill chain" \
      org.opencontainers.image.vendor="SkelerSecurity"

ENV DEBIAN_FRONTEND=noninteractive

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      bash ca-certificates coreutils curl iproute2 iputils-ping nftables \
      openssh-server passwd procps python3 python3-flask redis-server \
      redis-tools socat sudo tar wireguard-tools \
 && rm -rf /var/lib/apt/lists/*

# Developer account. Its password is the reused credential the Redis cache
# record leaks as a SHA-256 hash.
RUN useradd -m -u 1001 -s /bin/bash dev_user \
 && echo 'dev_user:sunshine' | chpasswd

RUN install -d -m 755 /opt/asterion /opt/maintenance /var/backups /var/log/lab \
 && install -d -m 755 -o dev_user -g dev_user /home/dev_user/uploads

COPY seed.py site.py portal.py /opt/asterion/
COPY backup.sh /opt/maintenance/backup.sh
COPY uploads/README.txt /home/dev_user/uploads/README.txt
COPY notes.txt /home/dev_user/notes.txt

RUN chown root:root /opt/asterion/seed.py /opt/asterion/site.py /opt/asterion/portal.py \
 && chmod 700 /opt/asterion/seed.py \
 && chmod 755 /opt/asterion/site.py /opt/asterion/portal.py \
 && chmod 755 /opt/maintenance/backup.sh \
 && chown dev_user:dev_user /home/dev_user/uploads/README.txt /home/dev_user/notes.txt \
 && chmod 644 /home/dev_user/uploads/README.txt /home/dev_user/notes.txt

RUN printf '%s\n' \
      'Defaults:dev_user !requiretty' \
      'dev_user ALL=(root) NOPASSWD: /opt/maintenance/backup.sh' \
      > /etc/sudoers.d/dev_user \
 && chmod 440 /etc/sudoers.d/dev_user

RUN printf '%s\n' \
      'PasswordAuthentication yes' \
      'KbdInteractiveAuthentication no' \
      'PermitRootLogin no' \
      'UsePAM yes' \
      > /etc/ssh/sshd_config.d/60-lab.conf \
 && chmod 644 /etc/ssh/sshd_config.d/60-lab.conf

WORKDIR /app
COPY entrypoint.sh /app/entrypoint.sh
RUN chmod 755 /app/entrypoint.sh

EXPOSE 22 80 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
  CMD python3 -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8080/healthz', timeout=2)" || exit 1

ENTRYPOINT ["/app/entrypoint.sh"]
