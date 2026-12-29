-- Skeler Labs — final pricing table, Machine Hunt event seats and Muhammad SAW
-- Trust sponsored seats.
--
-- Pro gains an explicit USD price and the queue/usage benefits the pricing
-- table promises. Plans keep price_pkr unchanged; price_usd is the exact
-- international amount shown to operators (no floor conversion drift).

alter table plans
    add column if not exists price_usd integer not null default 0
        check (price_usd >= 0);

update plans set
    name = 'Pro / Student',
    tagline = 'For serious students: drop-day labs on a priority queue with 90-minute sessions.',
    price_pkr = 1000,
    price_usd = 4,
    period_days = 30,
    features = array[
        '40 machine-hours per month',
        'Priority queue when the pool is busy',
        '90-minute lab sessions',
        'WireGuard VPN + TCP relay fallback',
        'New labs on drop day',
        'Retired premium labs included'
    ],
    updated_at = now()
 where slug = 'pro';

update plans set
    name = 'Squad',
    tagline = 'For friends and university groups: three Pro accounts with invite codes.',
    price_pkr = 2500,
    price_usd = 9,
    period_days = 30,
    features = array[
        '3 accounts on Pro',
        'Two invite codes for friends at sign-up',
        '40 machine-hours per month per account',
        'Priority queue and 90-minute sessions',
        'New labs on drop day'
    ],
    updated_at = now()
 where slug = 'squad';

update plans set
    name = 'Advance Labs',
    tagline = 'Enterprise Environments, Lightsaber and heavy VPN labs only.',
    price_pkr = 2000,
    price_usd = 7,
    period_days = 30,
    features = array[
        'Enterprise Environments and Lightsaber',
        'Heavy VPN lab machines',
        'Exclusive to Advance Labs — not included in Pro or Squad',
        'Separate subscription, independent of Pro and Squad'
    ],
    updated_at = now()
 where slug = 'advance';

-- --------------------------------------------------------------------------
-- queue priority and per-session TTL
--
-- Pro and Squad accounts jump ordinary queued sessions. Machine Hunt seats need
-- a 2-hour window even on the free Web pool, which normally uses a 30-minute
-- TTL, so the requested lifetime is stored on the session and honoured when the
-- queue promoter starts it.

alter table lab_sessions
    add column if not exists priority integer not null default 0,
    add column if not exists ttl_seconds integer not null default 0
        check (ttl_seconds >= 0);

create index if not exists lab_sessions_queue_order_idx
    on lab_sessions (provider, status, priority desc, created_at)
    where status = 'queued';

-- --------------------------------------------------------------------------
-- Machine Hunt events and seats
--
-- One event books one disposable lab session for a fixed live window
-- (default 120 minutes). The seat carries its own receipt, approved manually
-- like a plan upgrade, and mints a certificate code once the attendee solves
-- the hunt lab.

create table if not exists hunt_events (
    id               uuid primary key default gen_random_uuid(),
    title            text not null,
    lab_slug         text not null,
    tagline          text not null default '',
    description      text not null default '',
    price_pkr        integer not null default 500 check (price_pkr >= 0),
    price_usd        integer not null default 5 check (price_usd >= 0),
    duration_minutes integer not null default 120 check (duration_minutes between 15 and 480),
    is_active        boolean not null default true,
    created_at       timestamptz not null default now(),
    updated_at       timestamptz not null default now()
);

create index if not exists hunt_events_active_idx
    on hunt_events (is_active, created_at desc);

create table if not exists hunt_seats (
    id                  uuid primary key default gen_random_uuid(),
    event_id            uuid not null references hunt_events (id) on delete restrict,
    user_id             uuid not null references users (id) on delete cascade,
    status              text not null default 'pending'
                        check (status in ('pending', 'approved', 'rejected')),
    payment_method      text not null default 'qr',
    payment_reference   text not null default '',
    payment_note        text not null default '',
    amount_pkr          integer not null default 0 check (amount_pkr >= 0),
    amount_usd          integer not null default 0 check (amount_usd >= 0),
    receipt_mime        text not null default '',
    receipt_data        bytea,
    receipt_uploaded_at timestamptz not null default now(),
    receipt_purge_after timestamptz not null default add_business_days(now(), 3),
    receipt_purged_at   timestamptz,
    reviewed_by         uuid references users (id) on delete set null,
    reviewed_at         timestamptz,
    review_note         text not null default '',
    certificate_code    text,
    session_id          uuid,
    started_at          timestamptz,
    completed_at        timestamptz,
    created_at          timestamptz not null default now(),
    updated_at          timestamptz not null default now()
);

create index if not exists hunt_seats_user_idx on hunt_seats (user_id, created_at desc);
create index if not exists hunt_seats_event_idx on hunt_seats (event_id, created_at desc);
create unique index if not exists hunt_seats_one_open_idx
    on hunt_seats (event_id, user_id)
    where status in ('pending', 'approved');
create unique index if not exists hunt_seats_certificate_idx
    on hunt_seats (certificate_code)
    where certificate_code is not null;

-- --------------------------------------------------------------------------
-- Muhammad SAW Trust — sponsored charity seats
--
-- Short application reviewed by an operator. Approving grants Pro months on
-- the account without any payment proof.

create table if not exists charity_applications (
    id            uuid primary key default gen_random_uuid(),
    user_id       uuid not null references users (id) on delete cascade,
    full_name     text not null,
    country       text not null default '',
    reason        text not null default '',
    status        text not null default 'pending'
                  check (status in ('pending', 'approved', 'rejected')),
    granted_tier  text not null default 'pro'
                  check (granted_tier in ('pro', 'squad', 'advance')),
    granted_months integer not null default 1 check (granted_months between 1 and 12),
    reviewed_by   uuid references users (id) on delete set null,
    reviewed_at   timestamptz,
    review_note   text not null default '',
    created_at    timestamptz not null default now(),
    updated_at    timestamptz not null default now()
);

create index if not exists charity_applications_user_idx
    on charity_applications (user_id, created_at desc);
create index if not exists charity_applications_status_idx
    on charity_applications (status, created_at desc);
create unique index if not exists charity_applications_one_pending_idx
    on charity_applications (user_id)
    where status = 'pending';
