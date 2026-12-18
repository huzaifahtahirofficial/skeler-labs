-- Skeler Labs — accounts and sessions.
--
-- Users own a stable client_id so the existing solves/XP machinery keeps
-- working unchanged: an authenticated request resolves progress through
-- users.client_id instead of a browser-generated header.
--
-- Session tokens are never stored in plaintext. The API keeps only the
-- SHA-256 of each token, so a database leak cannot be replayed as a login.

create table if not exists users (
    id              uuid primary key default gen_random_uuid(),
    email           text not null,
    email_key       text not null unique,
    handle          text not null,
    password_hash   text not null,
    role            text not null default 'member' check (role in ('admin', 'member')),
    status          text not null default 'active' check (status in ('active', 'suspended')),
    client_id       text not null unique check (char_length(client_id) between 8 and 64),
    last_login_at   timestamptz,
    created_at      timestamptz not null default now(),
    updated_at      timestamptz not null default now()
);

create index if not exists users_role_idx on users (role);
create index if not exists users_created_idx on users (created_at desc);

create table if not exists sessions (
    id           uuid primary key default gen_random_uuid(),
    user_id      uuid not null references users (id) on delete cascade,
    token_hash   text not null unique,
    user_agent   text not null default '',
    ip           text not null default '',
    created_at   timestamptz not null default now(),
    last_seen_at timestamptz not null default now(),
    expires_at   timestamptz not null
);

create index if not exists sessions_user_idx on sessions (user_id);
create index if not exists sessions_expiry_idx on sessions (expires_at);
