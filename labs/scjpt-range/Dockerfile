# Skeler Labs - scjpt-range
#
# SCJPT Phase 1 exclusive range: five Asterion Corp hosts (WEB01, NIX01, NIX02,
# WIN01, WIN02) emulated inside one Pro-tier container. ttyd serves the jump
# box shell on 8080; the five host addresses are bound to loopback and every
# host service runs under its own account so the attack shell cannot read the
# proofs directly.
#
# TTL: entrypoint.sh runs ttyd under `timeout` (LAB_TTL_SECONDS, default 3600).
# On Fly, auto_destroy then deletes the Machine.

FROM node:24-bookworm-slim

ARG TTYD_VERSION=1.7.7
ARG TTYD_SHA256=8a217c968aba172e0dbf3f34447218dc015bc4d5e59bf51db2f2cd12b7be4f55

LABEL org.opencontainers.image.title="skeler-lab-scjpt-range" \
      org.opencontainers.image.description="SCJPT Phase 1 exclusive range: five-host gray-box engagement" \
      org.opencontainers.image.vendor="SkelerSecurity"

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      busybox-static ca-certificates curl dnsutils file iproute2 iputils-ping \
      less nano netcat-openbsd nmap openssh-client openssh-server passwd \
      php-cli procps psmisc python3 socat sshpass sudo nftables wireguard-tools \
 && curl -fsSL -o /usr/local/bin/ttyd \
      "https://github.com/tsl0922/ttyd/releases/download/${TTYD_VERSION}/ttyd.x86_64" \
 && echo "${TTYD_SHA256}  /usr/local/bin/ttyd" | sha256sum -c - \
 && chmod 755 /usr/local/bin/ttyd \
 && rm -rf /var/lib/apt/lists/*

RUN if ! getent passwd sshd >/dev/null; then \
      useradd --system --no-create-home --shell /usr/sbin/nologin sshd; \
    fi

# Host accounts. Each emulated host service and proof lives under a separate
# account; analyst is the backing account for the jump box shell.
RUN groupadd --system wwwdata \
 && useradd --system --gid wwwdata -M -d /home/wwwdata -s /usr/sbin/nologin wwwdata \
 && groupadd --system webroot \
 && useradd --system --gid webroot -M -d /srv/web01/root -s /usr/sbin/nologin webroot \
 && groupadd --system nix01root \
 && useradd --system --gid nix01root -M -d /srv/nix01/root -s /usr/sbin/nologin nix01root \
 && groupadd --gid 20100 devops \
 && useradd -u 20100 -g 20100 -M -d /home/devops -s /bin/sh devops \
 && groupadd --system win01root \
 && useradd --system --gid win01root -M -d /srv/win01 -s /usr/sbin/nologin win01root \
 && groupadd --system win02root \
 && useradd --system --gid win02root -M -d /srv/win02 -s /usr/sbin/nologin win02root \
 && useradd -m -u 10002 -U -s /bin/bash analyst

# WEB01 backup script can only be run as the webroot account by wwwdata.
RUN printf '%s\n' \
      'Defaults:wwwdata !requiretty' \
      'wwwdata ALL=(webroot) NOPASSWD: /opt/web01/backup.sh' \
      > /etc/sudoers.d/wwwdata \
 && chmod 440 /etc/sudoers.d/wwwdata

# Strip setuid helpers the jump box should not use. sudo stays setuid because
# the web shell relies on it.
RUN for f in /usr/bin/su /usr/bin/passwd /usr/bin/chsh /usr/bin/chfn \
             /usr/bin/newgrp /usr/bin/gpasswd /usr/bin/mount /usr/bin/umount \
             /usr/bin/login /usr/bin/chage /usr/bin/expiry /usr/bin/wall \
             /usr/bin/write /usr/bin/pkexec; do \
      if [ -e "$f" ]; then chmod u-s "$f" || true; fi; \
    done

COPY lab-shell /usr/local/bin/lab-shell
COPY lab-banner /etc/lab-banner
COPY dirb /usr/local/bin/dirb
COPY wordlist.txt /usr/share/wordlists/common.txt
COPY evil-winrm /usr/local/bin/evil-winrm
COPY status_server.py /usr/local/bin/status_server.py
COPY smtp_banner.py /usr/local/bin/smtp_banner.py
COPY seed.py deploy_daemon.py /opt/lab/
RUN chmod 755 /usr/local/bin/lab-shell /usr/local/bin/dirb /usr/local/bin/evil-winrm \
      /usr/local/bin/status_server.py /usr/local/bin/smtp_banner.py \
 && chmod 644 /usr/share/wordlists/common.txt /etc/lab-banner \
 && chmod 700 /opt/lab /opt/lab/seed.py /opt/lab/deploy_daemon.py

# WEB01: Asterion portal on PHP's built-in server behind a port 80 relay.
COPY web01/ /srv/web01/www/
COPY web01_backup.sh /opt/web01/backup.sh
RUN install -d -m 755 -o wwwdata -g wwwdata /srv/web01/www /srv/web01/www/portal /srv/web01/www/portal/uploads /home/wwwdata \
 && chown -R wwwdata:wwwdata /srv/web01/www /home/wwwdata \
 && chmod 700 /home/wwwdata \
 && install -d -m 755 /opt/web01 \
 && chown wwwdata:wwwdata /opt/web01/backup.sh \
 && chmod 755 /opt/web01/backup.sh \
 && install -d -m 700 -o webroot -g webroot /srv/web01/root /srv/web01/root/backups \
 && chown root:root /srv/web01 \
 && chmod 755 /srv/web01

# NIX01 / NIX02: minimal busybox chroots for the devops SSH accounts.
RUN install -d -m 755 /srv/nix01 /srv/nix01/fs /srv/nix02 /srv/nix02/fs \
 && for host in nix01 nix02; do \
      fs="/srv/$host/fs"; \
      install -d -m 755 "$fs" "$fs/bin" "$fs/etc" "$fs/home" "$fs/opt" "$fs/tmp" "$fs/dev"; \
      cp /bin/busybox "$fs/bin/busybox"; \
      for applet in sh ash cat ls cp mv rm mkdir rmdir echo chmod chown id whoami pwd find grep egrep head tail wc touch date uname hostname env sleep tr base64 vi sed awk sort uniq cut tee stat readlink ln printf; do \
        ln -sf busybox "$fs/bin/$applet"; \
      done; \
      printf 'root:x:0:0:root:/root:/bin/sh\ndevops:x:20100:20100:devops:/home/devops:/bin/sh\n' > "$fs/etc/passwd"; \
      printf 'root:x:0:\ndevops:x:20100:\n' > "$fs/etc/group"; \
      printf '%s\n' "$host" > "$fs/etc/hostname"; \
      printf '127.0.0.1 localhost\n' > "$fs/etc/hosts"; \
      chmod 1777 "$fs/tmp"; \
    done \
 && printf '10.66.10.12 nix01.corp.internal nix01\n' >> /srv/nix01/fs/etc/hosts \
 && printf '10.66.10.13 nix02.corp.internal nix02\n' >> /srv/nix02/fs/etc/hosts \
 && install -d -m 700 -o devops -g devops /srv/nix01/fs/home/devops /srv/nix01/fs/opt/deploy /srv/nix02/fs/home/devops /srv/nix02/fs/home/devops/mail \
 && chmod 755 /srv/nix01/fs/opt/deploy \
 && install -d -m 700 -o nix01root -g nix01root /srv/nix01/root \
 && chown root:root /srv/nix01 /srv/nix01/fs /srv/nix02 /srv/nix02/fs \
 && chmod 755 /srv/nix01 /srv/nix01/fs /srv/nix02 /srv/nix02/fs

COPY deploy.sh /srv/nix01/fs/opt/deploy/deploy.sh
COPY nix01_home_readme.txt /srv/nix01/fs/home/devops/README.txt
RUN chown devops:devops /srv/nix01/fs/opt/deploy/deploy.sh /srv/nix01/fs/home/devops/README.txt \
 && chmod 755 /srv/nix01/fs/opt/deploy/deploy.sh \
 && chmod 644 /srv/nix01/fs/home/devops/README.txt

COPY sshd_config_nix01 /etc/ssh/sshd_config_nix01
COPY sshd_config_nix02 /etc/ssh/sshd_config_nix02

# Windows hosts: two WinRM emulators on their own accounts.
RUN install -d -m 700 -o win01root -g win01root /srv/win01 /srv/win02 \
 && chown win02root:win02root /srv/win02
COPY winhost.py /srv/win01/winhost.py
RUN chown win01root:win01root /srv/win01/winhost.py \
 && chmod 700 /srv/win01/winhost.py
COPY winhost.py /srv/win02/winhost.py
RUN chown win02root:win02root /srv/win02/winhost.py \
 && chmod 700 /srv/win02/winhost.py

WORKDIR /app
COPY entrypoint.sh ./
RUN chmod 755 entrypoint.sh

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["/app/entrypoint.sh"]
