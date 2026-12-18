-- Skeler Labs — core schema
-- Applied automatically on boot, or by the TypeScript migrator in src/migrate.ts

create table if not exists labs (
    id                uuid primary key default gen_random_uuid(),
    slug              text not null unique,
    title             text not null,
    tagline           text not null default '',
    description       text not null default '',
    lab_type          text not null check (lab_type in ('download', 'hosted', 'challenge')),
    difficulty        text not null check (difficulty in ('very-easy', 'easy', 'medium', 'hard', 'insane')),
    os                text not null default 'web',
    category          text not null default 'Web App',
    points            integer not null default 0 check (points >= 0),
    rating            numeric(2, 1) not null default 0 check (rating >= 0 and rating <= 5),
    solves_count      integer not null default 0,
    likes             integer not null default 0,
    badge             text,
    release_date      date not null default current_date,
    featured          boolean not null default false,
    is_demo           boolean not null default false,
    is_active         boolean not null default true,
    download_url      text,
    download_format   text,
    download_size_mb  integer,
    download_sha256   text,
    hosted_url        text,
    hosted_provider   text,
    flag_sha256       text,
    created_at        timestamptz not null default now(),
    updated_at        timestamptz not null default now(),
    constraint lab_payload check (
        (lab_type = 'download' and download_format is not null)
        or (lab_type = 'hosted' and hosted_url is not null)
        or (lab_type = 'challenge' and flag_sha256 is not null)
    )
);

create index if not exists labs_type_idx on labs (lab_type);
create index if not exists labs_difficulty_idx on labs (difficulty);
create index if not exists labs_release_idx on labs (release_date desc);

create table if not exists lab_hints (
    id         bigserial primary key,
    lab_id     uuid not null references labs (id) on delete cascade,
    position   integer not null default 1,
    body       text not null,
    created_at timestamptz not null default now(),
    unique (lab_id, position)
);

create table if not exists tracks (
    id          uuid primary key default gen_random_uuid(),
    slug        text not null unique,
    title       text not null,
    tagline     text not null default '',
    description text not null default '',
    difficulty  text not null default 'easy',
    icon        text not null default 'layers',
    accent      text not null default 'bone',
    sort_order  integer not null default 0
);

create table if not exists track_labs (
    track_id uuid not null references tracks (id) on delete cascade,
    lab_id   uuid not null references labs (id) on delete cascade,
    position integer not null default 1,
    primary key (track_id, lab_id)
);

create table if not exists solves (
    id        bigserial primary key,
    client_id text not null check (char_length(client_id) between 8 and 64),
    lab_id    uuid not null references labs (id) on delete cascade,
    points    integer not null default 0,
    solved_at timestamptz not null default now(),
    unique (client_id, lab_id)
);

create index if not exists solves_client_idx on solves (client_id);
create index if not exists solves_lab_idx on solves (lab_id);

-- Seeded operators used by the demo leaderboard. Replace with real accounts
-- once Skeler Labs has authentication.
create table if not exists operators (
    id          uuid primary key default gen_random_uuid(),
    handle      text not null unique,
    country     text not null default 'XX',
    xp          integer not null default 0,
    avatar_seed text not null default '',
    created_at  timestamptz not null default now()
);
