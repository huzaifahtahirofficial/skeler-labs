# Skeler Labs - web-exposed-backup
#
# Intentionally vulnerable training image:
#   * nginx serves a staging portal
#   * /backup/ has directory listing enabled
#   * /backup/db.sql contains the challenge flag
#
# The image contains no shell tooling beyond busybox, no database, and no
# outbound application logic, so a solved lab cannot be used as a pivot.
#
# TTL: the container exits when `timeout` fires. On Fly, auto_destroy then
# deletes the machine, so no stopped-state rootfs billing.
# The flag is injected at runtime by the orchestrator as LAB_FLAG. The image
# only contains __LAB_FLAG__; there is no shared live flag in a layer.

FROM nginx:1.27-alpine

LABEL org.opencontainers.image.title="skeler-lab-web-exposed-backup" \
      org.opencontainers.image.description="Training lab: exposed backup directory" \
      org.opencontainers.image.vendor="SkelerSecurity"

# Replace the stock welcome page and default vhost.
RUN rm -rf /usr/share/nginx/html/* /etc/nginx/conf.d/default.conf

COPY nginx.conf /etc/nginx/nginx.conf
COPY entrypoint.sh /usr/local/bin/lab-entrypoint.sh
COPY site/ /usr/share/nginx/html/

# The nginx worker only needs read access. Keep ownership root so the
# unprivileged worker cannot rewrite the lab content. The entrypoint is the only
# process allowed to replace the flag placeholder.
RUN chmod 755 /usr/local/bin/lab-entrypoint.sh \
 && find /usr/share/nginx/html -type d -exec chmod 755 {} + \
 && find /usr/share/nginx/html -type f -exec chmod 644 {} +

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/ >/dev/null || exit 1

ENTRYPOINT ["/usr/local/bin/lab-entrypoint.sh"]
