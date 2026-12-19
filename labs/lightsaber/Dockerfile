# Skeler Labs - lightsaber
#
# Hard multi-stage terminal lab: PJL printer -> encrypted queued job -> gRPC
# feed engine SSRF/gopher -> Solr Velocity RCE -> feed account -> nested build
# container -> host root. ttyd serves a full root attack shell on 8080; every
# internal service binds loopback behind it.
#
# The Go API derives a per-session pretty hostname (LAB_PRETTY_HOST) that the
# entrypoint maps to loopback alongside printer.laserinternal.skeler. The shell
# starts from analyst inside a root user namespace, so the host accounts and
# proofs stay outside it.
#
# This image holds a shell, so it is Pro-tier: free Fly slots never run it.
#
# TTL: entrypoint.sh runs ttyd under `timeout` (LAB_TTL_SECONDS, default 3600).
# On Fly, auto_destroy then deletes the Machine.

FROM node:24-bookworm-slim

ARG TTYD_VERSION=1.7.7
ARG TTYD_SHA256=8a217c968aba172e0dbf3f34447218dc015bc4d5e59bf51db2f2cd12b7be4f55
ARG PRET_COMMIT=a04bd04b5490ea6a88d11951a55997113f526b77

LABEL org.opencontainers.image.title="skeler-lab-lightsaber" \
      org.opencontainers.image.description="Training lab: PJL printer, encrypted job, gRPC SSRF, Solr RCE and nested container escape" \
      org.opencontainers.image.vendor="SkelerSecurity"

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates curl dnsutils file git iproute2 iputils-ping less nano \
      netcat-openbsd nmap openssh-client openssh-server passwd \
      poppler-utils procps psmisc python3 python3-pip socat sshpass sudo \
 && curl -fsSL -o /usr/local/bin/ttyd \
      "https://github.com/tsl0922/ttyd/releases/download/${TTYD_VERSION}/ttyd.x86_64" \
 && echo "${TTYD_SHA256}  /usr/local/bin/ttyd" | sha256sum -c - \
 && chmod 755 /usr/local/bin/ttyd \
 && curl -fsSL -o /tmp/pret.tar.gz \
      "https://github.com/RUB-NDS/PRET/archive/${PRET_COMMIT}.tar.gz" \
 && mkdir -p /opt/PRET \
 && tar -xzf /tmp/pret.tar.gz -C /opt/PRET --strip-components=1 \
 && rm -f /tmp/pret.tar.gz \
 && sed -i 's|file().write(lpath, "")  # empty file|file().write(lpath, b"")  # empty file|' /opt/PRET/pjl.py \
 && sed -i 's|file().append(lpath, data)  # write copy of nvram to disk|file().append(lpath, data.encode("latin-1"))  # write copy of nvram to disk|' /opt/PRET/pjl.py \
 && pip3 install --break-system-packages --no-cache-dir \
      grpcio grpcio-tools protobuf pycryptodome paramiko requests colorama \
 && rm -rf /var/lib/apt/lists/*

# Package postinst normally creates the privilege-separation account; make sure
# it exists in the image.
RUN if ! getent passwd sshd >/dev/null; then \
      useradd --system --no-create-home --shell /usr/sbin/nologin sshd; \
    fi

# Lab accounts. printer owns the PJL queue, solr owns the feed engine and its
# proof, inner owns the nested build container tree, analyst is the backing
# account for the root shell.
RUN groupadd --system printer \
 && useradd --system --gid printer --no-create-home --home-dir /opt/printer --shell /usr/sbin/nologin printer \
 && groupadd --system solr \
 && useradd --system --gid solr --no-create-home --home-dir /home/solr --shell /bin/bash solr \
 && groupadd --system inner \
 && useradd --system --gid inner --no-create-home --home-dir /srv/inner --shell /usr/sbin/nologin inner \
 && useradd -m -u 10002 -U -s /bin/bash analyst

RUN printf '%s\n' \
      'Defaults !requiretty' \
      'analyst ALL=(ALL) NOPASSWD:ALL' \
      > /etc/sudoers.d/lab \
 && chmod 440 /etc/sudoers.d/lab

# Strip setuid helpers so the analyst shell cannot use the leaked root
# password locally.
RUN for f in /usr/bin/su /usr/bin/passwd /usr/bin/chsh /usr/bin/chfn \
             /usr/bin/newgrp /usr/bin/gpasswd /usr/bin/mount /usr/bin/umount \
             /usr/bin/login; do \
      if [ -e "$f" ]; then chmod u-s "$f" || true; fi; \
    done

COPY files/spec.pdf /opt/lab/spec.pdf
COPY seal-job.js host/mgmt_sshd.py /opt/lab/
COPY host/sshd_config_lightsaber /etc/ssh/sshd_config_lightsaber
COPY host/clear.sh /root/clear.sh
COPY host/sshpass-wrapper /usr/local/bin/sshpass

COPY printer/printer.py /opt/printer/printer.py
COPY feed_engine/ /home/solr/feed_engine/src/
COPY inner/inner_sshd.py /srv/inner/inner_sshd.py
COPY inner/bin/ /srv/inner/bin/
COPY inner/bashrc /srv/inner/root/.bashrc
COPY update/ /opt/updates/

COPY lab-shell /usr/local/bin/lab-shell
COPY lab-banner /etc/lab-banner
RUN chmod 755 /usr/local/bin/lab-shell

RUN cd /home/solr/feed_engine/src \
 && python3 -m grpc_tools.protoc -I. --python_out=. --grpc_python_out=. laser.proto

RUN chmod 755 /root/clear.sh /usr/local/bin/sshpass /opt/lab/mgmt_sshd.py /opt/lab/seal-job.js \
 && chmod 600 /opt/lab/spec.pdf \
 && chmod 700 /opt/lab \
 && install -d -m 700 -o printer -g printer /opt/printer /opt/printer/jobs /opt/printer/logs \
 && chown -R printer:printer /opt/printer \
 && chmod 755 /opt/printer/printer.py \
 && install -d -m 700 -o solr -g solr /home/solr \
 && chown -R solr:solr /home/solr \
 && chmod 755 /home/solr/feed_engine/src/server.py /home/solr/feed_engine/src/solr_mock.py \
 && chmod 644 /home/solr/feed_engine/src/laser.proto \
 && install -d -m 700 -o inner -g inner /srv/inner /srv/inner/run /srv/inner/tmp /srv/inner/root /srv/inner/root/feeds \
 && chown -R inner:inner /srv/inner \
 && chmod 755 /srv/inner/inner_sshd.py /srv/inner/bin/* \
 && chmod 644 /srv/inner/root/.bashrc \
 && chown -R root:root /opt/updates \
 && chmod 700 /opt/updates \
 && chmod 755 /opt/updates/run.sh \
 && chmod 644 /opt/updates/files/*

WORKDIR /app
COPY entrypoint.sh ./
RUN chmod 755 entrypoint.sh

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8080/').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["/app/entrypoint.sh"]
