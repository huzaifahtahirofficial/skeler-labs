-- Skeler Labs — phone verification, subscription tiers and manual upgrades.
--
-- Every account verifies a phone number with a one-time code before it can
-- start its first machine. Paid access moves from the single legacy
-- plan='premium' flag to an explicit tier (free / pro / squad) with a monthly
-- subscription window, while plan/plan_expires_at stay in sync so the older
-- UI and voucher flow keep working.
--
-- monthly_lab_seconds already exists from 023_lab_fair_use.sql and is not
-- re-created here.

alter table users
    add column if not exists phone_number text,
    add column if not exists is_phone_verified boolean not null default false,
    add column if not exists otp_hash text,
    add column if not exists otp_expires_at timestamptz,
    add column if not exists plan_tier text not null default 'free'
        check (plan_tier in ('free', 'pro', 'squad')),
    add column if not exists payment_status text not null default 'none'
        check (payment_status in ('none', 'pending', 'active', 'rejected')),
    add column if not exists subscription_ends_at timestamptz;

-- One verified phone number belongs to exactly one account. Unverified claims
-- are excluded so a typo (or a squatter) cannot lock the real owner out; the
-- claim is released and replaced when another account proves it.
create unique index if not exists users_phone_number_key
    on users (phone_number)
    where phone_number is not null and is_phone_verified;

-- Carry active legacy premium accounts into the tier model. Expired plans and
-- voucher grants that have run out stay free.
update users
   set plan_tier = 'pro',
       payment_status = 'active',
       subscription_ends_at = plan_expires_at
 where plan = 'premium'
   and (plan_expires_at is null or plan_expires_at > now())
   and plan_tier = 'free';

-- --------------------------------------------------------------------------
-- manual upgrades
--
-- A request records the tier the operator wants and the receipt that proves
-- the transfer. Screenshots follow the same three-business-day retention as
-- payment_proofs: the row survives for accounting, the bytes do not.

create table if not exists subscription_requests (
    id              uuid primary key default gen_random_uuid(),
    user_id         uuid not null references users (id) on delete cascade,
    plan_tier       text not null check (plan_tier in ('pro', 'squad')),
    months          integer not null default 1 check (months between 1 and 24),
    amount_pkr      integer not null default 0 check (amount_pkr >= 0),
    method          text not null default 'qr',
    reference       text not null default '',
    note            text not null default '',
    screenshot_url  text not null default '',
    image_mime      text,
    image_data      bytea,
    status          text not null default 'pending'
        check (status in ('pending', 'approved', 'rejected')),
    review_note     text not null default '',
    reviewed_by     uuid references users (id) on delete set null,
    reviewed_at     timestamptz,
    purge_after     timestamptz,
    purged_at       timestamptz,
    created_at      timestamptz not null default now()
);

create index if not exists subscription_requests_status_idx
    on subscription_requests (status, created_at desc);

create index if not exists subscription_requests_user_idx
    on subscription_requests (user_id, created_at desc);

create index if not exists subscription_requests_purge_idx
    on subscription_requests (purge_after)
    where image_data is not null;

-- One open request per account keeps the admin queue honest and stops a
-- double submit from queuing two grants.
create unique index if not exists subscription_requests_one_pending
    on subscription_requests (user_id)
    where status = 'pending';

create or replace function subscription_requests_default_purge_after()
returns trigger
language plpgsql
as $$
begin
    if new.purge_after is null then
        new.purge_after := add_business_days(coalesce(new.created_at, now()), 3);
    end if;
    return new;
end;
$$;

drop trigger if exists subscription_requests_purge_after on subscription_requests;
create trigger subscription_requests_purge_after
    before insert on subscription_requests
    for each row execute function subscription_requests_default_purge_after();

-- --------------------------------------------------------------------------
-- squad invites
--
-- Approving a squad subscription mints two codes. A friend who registers with
-- one gets 30 days of Pro access; each code can be redeemed once.

create table if not exists squad_invites (
    id          uuid primary key default gen_random_uuid(),
    code        text not null unique,
    owner_id    uuid not null references users (id) on delete cascade,
    request_id  uuid references subscription_requests (id) on delete set null,
    redeemed_by uuid references users (id) on delete set null,
    redeemed_at timestamptz,
    expires_at  timestamptz not null,
    created_at  timestamptz not null default now()
);

create index if not exists squad_invites_owner_idx on squad_invites (owner_id);
create index if not exists squad_invites_open_idx
    on squad_invites (code)
    where redeemed_by is null;

-- --------------------------------------------------------------------------
-- plan catalogue

insert into plans (slug, name, tagline, price_pkr, period_days, features,
                   payment_till, payment_qr_url, payment_note)
values (
    'squad',
    'Squad Access',
    'Pro access for you and two friends, billed together.',
    1500,
    30,
    array[
        'Everything in Pro, on this account',
        'Two one-time invite codes for friends',
        'Each friend gets 30 days of Pro access',
        'Shared monthly fair-use pool'
    ],
    '860008826',
    '/assets/img/payment-qr.webp',
    'Scan the QR in your banking app, or pay into TILL ID 860008826. Attach the receipt screenshot with your transaction ID.'
)
on conflict (slug) do nothing;
