# Skeler Labs - filedrop
#
# Intentionally vulnerable training image: a PHP upload portal that checks MIME
# type in the browser, blocks common PHP extensions on the server, but serves
# .phtml through the PHP handler. The per-session proof is passed in as
# OPS_PROOF in the process environment and is never baked into a layer.
#
# TTL: entrypoint.sh runs Apache under `timeout` (LAB_TTL_SECONDS, default
# 3600). On Fly, auto_destroy then deletes the Machine.

FROM php:8.3-apache

LABEL org.opencontainers.image.title="skeler-lab-filedrop" \
      org.opencontainers.image.description="Training lab: client-side MIME bypass and .phtml web shell" \
      org.opencontainers.image.vendor="SkelerSecurity"

# Fly and Northflank route to 8080.
RUN sed -ri 's/^Listen 80$/Listen 8080/' /etc/apache2/ports.conf \
 && sed -ri 's/:80>/:8080>/' /etc/apache2/sites-available/000-default.conf

COPY apache-lab.conf /etc/apache2/conf-enabled/zz-lab.conf

COPY public/ /var/www/html/
RUN mkdir -p /var/www/html/uploads \
 && chown -R www-data:www-data /var/www/html/uploads

COPY entrypoint.sh /usr/local/bin/lab-entrypoint.sh
RUN chmod 755 /usr/local/bin/lab-entrypoint.sh

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=3s --start-period=8s --retries=3 \
  CMD php -r "exit(@file_get_contents('http://127.0.0.1:8080/healthz.php') === 'ok' ? 0 : 1);"

ENTRYPOINT ["/usr/local/bin/lab-entrypoint.sh"]
