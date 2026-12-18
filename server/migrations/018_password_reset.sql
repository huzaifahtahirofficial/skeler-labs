-- Skeler Labs — forgotten password resets.
--
-- A reset link is a bearer credential: whoever opens it can change the
-- password. Only its SHA-256 hash is stored, links are single-use and
-- short-lived, and a completed reset clears every session so a stolen browser
-- cannot keep using the old login.
--
-- Rows are removed when a newer link is issued and when a reset completes, so
-- the table only ever holds the newest pending request per account.

create table if not exists password_reset_tokens (
    id         uuid primary key default gen_random_uuid(),
    user_id    uuid not null references users (id) on delete cascade,
    token_hash text not null unique,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null,
    used_at    timestamptz
);

create index if not exists password_reset_tokens_user_idx
    on password_reset_tokens (user_id, created_at desc);

create index if not exists password_reset_tokens_expiry_idx
    on password_reset_tokens (expires_at);
