-- Skeler Labs — season artwork and the managed Pro subscription plan.
--
-- Seasons carry a themed thumbnail used by the public archive. Plans hold the
-- public price and billing period; access is still granted by an administrator
-- and stored on users.plan, never inferred from the plan catalogue.

alter table seasons
    add column if not exists thumbnail_url text not null default '';

update seasons
   set thumbnail_url = '/assets/img/seasons/season-01.webp'
 where slug = 'season-01' and thumbnail_url = '';

create table if not exists plans (
    slug        text primary key check (slug ~ '^[a-z0-9][a-z0-9-]{1,80}$'),
    name        text not null,
    tagline     text not null default '',
    price_pkr   integer not null default 500 check (price_pkr >= 0),
    period_days integer not null default 30 check (period_days between 1 and 365),
    features    text[] not null default '{}',
    is_active   boolean not null default true,
    created_at  timestamptz not null default now(),
    updated_at  timestamptz not null default now()
);

insert into plans (slug, name, tagline, price_pkr, period_days, features)
values (
    'pro',
    'Pro Access',
    'Every lab on drop day, plus the full retired premium archive.',
    500,
    30,
    array[
        'New labs on drop day, seven days before free accounts',
        'Every retired premium lab, permanently unlocked',
        'Hints and artifacts included',
        'Activated on this account — cancel any time'
    ]
)
on conflict (slug) do nothing;
