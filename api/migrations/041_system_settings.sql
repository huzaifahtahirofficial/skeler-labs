-- Skeler Labs - runtime system settings.
--
-- Small key/value switches the operator can flip from the admin portal without
-- a redeploy. Values are strings so a setting can grow without a schema change;
-- booleans are stored as 'true'/'false'. Reads are cached by the API.

create table if not exists system_settings (
    key        text primary key check (length(key) between 1 and 120),
    value      text not null default '' check (length(value) <= 400),
    updated_at timestamptz not null default now()
);

insert into system_settings (key, value)
values ('force_northflank_labs', 'false')
on conflict (key) do nothing;
