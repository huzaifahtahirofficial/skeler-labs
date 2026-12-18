-- Skeler Labs - discount codes for manual plan purchases.
--
-- A code reduces the amount owed on a Pro or Squad upgrade request, either by
-- a percentage or a flat PKR amount. The price is recomputed on the server when
-- the receipt is submitted, so the client cannot choose what it pays. Usage is
-- reserved when the request is created and released again if an administrator
-- rejects the receipt.

create table if not exists discount_codes (
    id             uuid primary key default gen_random_uuid(),
    code           text not null unique check (code ~ '^[A-Z0-9][A-Z0-9-]{2,39}$'),
    label          text not null default '' check (length(label) <= 80),
    kind           text not null default 'percent' check (kind in ('percent', 'flat')),
    percent_off    integer not null default 0 check (percent_off between 0 and 90),
    amount_off_pkr integer not null default 0 check (amount_off_pkr between 0 and 1000000),
    plan_tier      text not null default '' check (plan_tier in ('', 'pro', 'squad')),
    max_uses       integer not null default 0 check (max_uses between 0 and 100000),
    times_used     integer not null default 0 check (times_used >= 0),
    expires_at     timestamptz,
    is_active      boolean not null default true,
    created_by     uuid references users (id) on delete set null,
    created_at     timestamptz not null default now(),
    updated_at     timestamptz not null default now(),
    check (
        (kind = 'percent' and percent_off between 1 and 90 and amount_off_pkr = 0) or
        (kind = 'flat' and amount_off_pkr between 1 and 1000000 and percent_off = 0)
    )
);

create index if not exists discount_codes_active_idx
    on discount_codes (is_active, created_at desc);

alter table subscription_requests
    add column if not exists discount_code text not null default '',
    add column if not exists discount_pkr integer not null default 0
        check (discount_pkr >= 0);
