-- Skeler Labs — temporary paid-pool event override.
--
-- When set to an RFC3339 timestamp, free accounts are routed to the paid
-- SkelerSecurity Fly pool until that instant. Empty means the default
-- premium-only routing. The admin portal sets this; it expires on its own.

insert into system_settings (key, value)
values ('event_paid_override_until', '')
on conflict (key) do nothing;
