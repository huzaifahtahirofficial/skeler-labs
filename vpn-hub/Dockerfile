# Skeler Labs shared WireGuard VPN hub.
#
# Runs as a single always-on Machine in the SkelerSecurity org. Lab session
# Machines and players join as WireGuard peers on 10.20.0.0/16; the hub only
# forwards between each session's own lab peer and player peer.

FROM node:24-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        wireguard-tools nftables iproute2 ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /data /app
COPY hub.mjs /app/hub.mjs

ENV NODE_ENV=production \
    CONTROL_PORT=8080

EXPOSE 8080 443

CMD ["node", "/app/hub.mjs"]
