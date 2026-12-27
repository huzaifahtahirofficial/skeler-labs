-- Skeler Labs — WireGuard-over-TCP relay fallback per session.
--
-- Some upstream networks drop UDP toward the hub after the first datagram of a
-- flow. The hub exposes a TCP relay for the same WireGuard session; the API
-- stores the relay player config (whose Endpoint points at the local relay
-- helper), the relay endpoint and the per-session relay auth token. All three
-- carry key material and are cleared when the session ends.

alter table lab_sessions
    add column if not exists vpn_relay_conf text not null default '',
    add column if not exists vpn_relay_endpoint text not null default '',
    add column if not exists vpn_relay_token text not null default '';
