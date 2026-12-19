-- Skeler Labs - tokenless pretty-host runtime.
--
-- Terminal labs now serve ttyd directly on the published port and the API
-- derives a stable sslip.io hostname (LAB_PRETTY_HOST) and internal IP
-- (LAB_INTERNAL_IP) per session. The per-session URL token and the Node token
-- gate are retired, so clear the catalogue marker that requested them.

update labs
   set runtime_token_required = false, updated_at = now()
 where runtime_token_required;
