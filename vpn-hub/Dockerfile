# Skeler Labs shared VPN hub.
#
# Runs as a single always-on Machine in the SkelerSecurity org. Lab session
# Machines join the WireGuard interface on 10.20.0.0/16; players use persistent
# OpenVPN profiles (UDP 1194 and TCP 443) and the hub only forwards between each
# session's own lab peer, its legacy player peer and the owning account's
# OpenVPN addresses.

FROM node:24-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        wireguard-tools nftables iproute2 openvpn openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

RUN mkdir -p /data /app
COPY hub.mjs /app/hub.mjs

ENV NODE_ENV=production \
    CONTROL_PORT=8080

EXPOSE 8080 443 1194

CMD ["node", "/app/hub.mjs"]
