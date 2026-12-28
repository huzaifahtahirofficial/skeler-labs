# Skeler Labs - scjpt-siem
#
# SCJPT Phase 2 exclusive lab: a self-contained SOC triage console seeded with a
# per-session telemetry dataset. The candidate triages 13 alerts as True or
# False Positive against the log corpus and submits all verdicts to obtain the
# closure flag. Zero-dependency Node; the proof is delivered via LAB_FLAG and
# never baked into a layer.
#
# TTL: entrypoint.sh runs node under `timeout` (LAB_TTL_SECONDS, default 3600).
# On Fly, auto_destroy then deletes the Machine.

FROM node:24-alpine

LABEL org.opencontainers.image.title="skeler-lab-scjpt-siem" \
      org.opencontainers.image.description="SCJPT Phase 2 exclusive lab: SIEM alert validation console" \
      org.opencontainers.image.vendor="SkelerSecurity"

RUN adduser -D -H -u 10001 lab

WORKDIR /app
COPY server.js entrypoint.sh ./
COPY public/ ./public/
RUN chmod 755 entrypoint.sh

# Runs as root so the embedded WireGuard bootstrap can configure wg0 and
# nftables; init_web.sh drops the lab server to the lab user.
EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1

ENTRYPOINT ["/app/entrypoint.sh"]
