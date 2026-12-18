-- Skeler Labs — lab ratings, invite attribution and community cards.
--
-- Ratings are stored per account (client_id matches the progress key used by
-- solves). labs.rating is kept in sync with the community average so catalog
-- sorting stays a single-column read; the seeded/editorial value remains the
-- fallback until the first operator rates a lab.
--
-- Invites are attribution-only: every account gets a short code, and a new
-- account records which code introduced it. No XP or access is granted by an
-- invite, so the count in the admin directory is purely informational.
--
-- Community card artwork lives in a small key/value settings table so the
-- Discord address and the two invite icons can change without a redeploy.

create table if not exists lab_ratings (
    client_id  text not null check (char_length(client_id) between 8 and 64),
    lab_id     uuid not null references labs (id) on delete cascade,
    stars      smallint not null check (stars between 1 and 5),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    primary key (client_id, lab_id)
);

create index if not exists lab_ratings_lab_idx on lab_ratings (lab_id);

-- Every account gets a stable 10-character code. The default keeps inserts
-- (registration and the bootstrap admin) working without touching Go code.
alter table users add column if not exists invite_code text;
update users set invite_code = upper(substr(md5(id::text), 1, 10)) where invite_code is null;
alter table users alter column invite_code set default upper(substr(md5(gen_random_uuid()::text), 1, 10));
alter table users alter column invite_code set not null;
create unique index if not exists users_invite_code_key on users (invite_code);

alter table users add column if not exists invited_by uuid references users (id) on delete set null;
create index if not exists users_invited_by_idx on users (invited_by);

create table if not exists app_settings (
    key        text primary key,
    value      text not null default '',
    updated_at timestamptz not null default now()
);

insert into app_settings (key, value) values
    ('community_discord_url', ''),
    ('community_discord_logo', ''),
    ('community_invite_icon', ''),
    ('community_invite_popup_icon', '')
on conflict (key) do nothing;
