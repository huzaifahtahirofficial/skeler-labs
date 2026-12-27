-- Skeler Labs — shared WireGuard hub config per session.
--
-- VPN labs are clients of the always-on hub in the SkelerSecurity org. The
-- player's WireGuard config (which carries a per-session private key) is built
-- by the hub at launch and stored here so the lab page can offer it again
-- after a reload. It is cleared when the session ends.

alter table lab_sessions
    add column if not exists vpn_conf text not null default '';
