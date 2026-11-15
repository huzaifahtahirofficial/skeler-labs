-- Skeler Labs — email verification.
--
-- Accounts that predate this migration are trusted: their address was already
-- used to sign in, and forcing a re-verification wave would lock nobody out but
-- would nag every existing operator. New registrations start unverified.
--
-- Tokens are stored as SHA-256 hashes only. A leaked database cannot be used to
-- verify addresses, and every link is single-use and short-lived.

alter table users add column if not exists email_verified_at timestamptz;

update users set email_verified_at = created_at where email_verified_at is null;

create table if not exists email_verification_tokens (
    id         uuid primary key default gen_random_uuid(),
    user_id    uuid not null references users (id) on delete cascade,
    token_hash text not null unique,
    created_at timestamptz not null default now(),
    expires_at timestamptz not null,
    used_at    timestamptz
);

create index if not exists email_verification_tokens_user_idx
    on email_verification_tokens (user_id, created_at desc);

create index if not exists email_verification_tokens_expiry_idx
    on email_verification_tokens (expires_at);
