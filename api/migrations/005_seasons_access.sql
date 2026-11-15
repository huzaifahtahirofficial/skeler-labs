-- Skeler Labs — seasons, membership plans and lab access tiers.
--
-- A season groups drops and carries the early-access window. Free labs become
-- available to everyone once that window has passed; premium labs stay behind
-- an active subscription. Access is always evaluated server-side from
-- release_at and the caller's plan, never from a client-supplied flag.

create table if not exists seasons (
    id                uuid primary key default gen_random_uuid(),
    slug              text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,80}$'),
    name              text not null,
    tagline           text not null default '',
    starts_at         timestamptz,
    ends_at           timestamptz,
    early_access_days integer not null default 7 check (early_access_days between 0 and 60),
    is_active         boolean not null default false,
    created_at        timestamptz not null default now(),
    updated_at        timestamptz not null default now()
);

-- At most one season may be flagged active at any time.
create unique index if not exists seasons_single_active_idx
    on seasons (is_active) where is_active;

alter table labs
    add column if not exists season_id uuid references seasons (id) on delete set null;
alter table labs
    add column if not exists access_tier text not null default 'free'
        check (access_tier in ('free', 'premium'));
alter table labs
    add column if not exists release_at timestamptz;

-- Existing rows release at the start of their recorded release day. New rows
-- default to the moment they are created.
update labs
   set release_at = (release_date::timestamp at time zone 'UTC')
 where release_at is null;

alter table labs alter column release_at set default now();
alter table labs alter column release_at set not null;

create index if not exists labs_release_at_idx on labs (release_at);
create index if not exists labs_season_idx on labs (season_id);
create index if not exists labs_access_idx on labs (access_tier);

insert into seasons (slug, name, tagline, starts_at, early_access_days, is_active)
values (
    'season-01',
    'Season 01',
    'The first drop. Free labs open to everyone after the early window.',
    (date '2026-10-01')::timestamp at time zone 'UTC',
    7,
    true
)
on conflict (slug) do nothing;

-- Adopt existing catalog entries into the seeded season. Rows an admin has
-- deliberately detached stay detached because the migration only runs once.
update labs
   set season_id = (select id from seasons where slug = 'season-01')
 where season_id is null;

alter table users
    add column if not exists plan text not null default 'free'
        check (plan in ('free', 'premium'));
alter table users
    add column if not exists plan_expires_at timestamptz;

create index if not exists users_plan_idx on users (plan);
