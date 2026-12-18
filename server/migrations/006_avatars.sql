-- Skeler Labs — avatar library.
--
-- Accounts pick a portrait from an admin-curated library instead of the
-- generated gradient initials. Options are rows so the admin portal can add,
-- relabel, retire or reorder them without a deploy. Images are absolute
-- http(s) URLs or site-relative paths.

create table if not exists avatar_options (
    id          uuid primary key default gen_random_uuid(),
    slug        text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,80}$'),
    name        text not null,
    image_url   text not null,
    sort_order  integer not null default 100,
    is_active   boolean not null default true,
    created_at  timestamptz not null default now(),
    updated_at  timestamptz not null default now()
);

create index if not exists avatar_options_sort_idx
    on avatar_options (sort_order, name) where is_active;

alter table users
    add column if not exists avatar_id uuid references avatar_options (id) on delete set null;

create index if not exists users_avatar_idx on users (avatar_id);

-- Starter crew, drawn in the platform's screen-print palette.
insert into avatar_options (slug, name, image_url, sort_order) values
    ('skull-bandana',      'Bandana Skull',  '/assets/img/avatars/skull-bandana.webp',      10),
    ('visor-hood',         'Night Visor',    '/assets/img/avatars/visor-hood.webp',         20),
    ('screwdriver-skull',  'Crossed Drivers','/assets/img/avatars/screwdriver-skull.webp',  30),
    ('circuit-eye',        'Circuit Eye',    '/assets/img/avatars/circuit-eye.webp',        40),
    ('gas-mask',           'Gas Mask',       '/assets/img/avatars/gas-mask.webp',           50),
    ('split-skull',        'Split Skull',    '/assets/img/avatars/split-skull.webp',        60)
on conflict (slug) do nothing;
