-- Skeler Labs - Universities and companies, seat allocation and domain attribution.
--
-- An organization owns one or more email domains. Membership is derived, not
-- copied: every active account whose email domain matches belongs to the
-- organization automatically, including accounts created before the domain was
-- registered. Seats are the billed allocation; the admin portal shows usage
-- against them.

create table if not exists organizations (
    id                uuid primary key default gen_random_uuid(),
    slug              text not null unique check (slug ~ '^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$'),
    name              text not null check (char_length(name) between 2 and 120),
    kind              text not null default 'university' check (kind in ('university', 'company')),
    country           text not null default '' check (char_length(country) <= 80),
    website_url       text not null default '' check (char_length(website_url) <= 500),
    logo_url          text not null default '' check (char_length(logo_url) <= 500),
    about             text not null default '' check (char_length(about) <= 1000),
    seats             integer not null default 0 check (seats between 0 and 100000),
    seat_price_pkr    integer not null default 0 check (seat_price_pkr between 0 and 100000000),
    seat_period_days  integer not null default 365 check (seat_period_days between 1 and 3650),
    billing_email     text not null default '' check (char_length(billing_email) <= 200),
    is_public         boolean not null default true,
    is_active         boolean not null default true,
    created_at        timestamptz not null default now(),
    updated_at        timestamptz not null default now()
);

create table if not exists organization_domains (
    id              uuid primary key default gen_random_uuid(),
    organization_id uuid not null references organizations (id) on delete cascade,
    domain          text not null unique
                    check (domain = lower(domain) and char_length(domain) between 3 and 120),
    created_at      timestamptz not null default now()
);

create index if not exists organization_domains_org_idx
    on organization_domains (organization_id);

-- Domain lookups on every profile load and directory refresh.
create index if not exists users_email_domain_idx
    on users (split_part(lower(email_key), '@', 2));

create table if not exists organization_applications (
    id            uuid primary key default gen_random_uuid(),
    name          text not null check (char_length(name) between 2 and 120),
    kind          text not null default 'university' check (kind in ('university', 'company')),
    country       text not null default '' check (char_length(country) <= 80),
    domain        text not null check (char_length(domain) between 3 and 120),
    contact_name  text not null default '' check (char_length(contact_name) <= 120),
    contact_email text not null check (char_length(contact_email) between 3 and 200),
    seats         integer not null default 0 check (seats between 0 and 100000),
    message       text not null default '' check (char_length(message) <= 1500),
    status        text not null default 'new'
                  check (status in ('new', 'contacted', 'approved', 'declined')),
    created_at    timestamptz not null default now(),
    updated_at    timestamptz not null default now()
);

create index if not exists organization_applications_status_idx
    on organization_applications (status, created_at desc);
