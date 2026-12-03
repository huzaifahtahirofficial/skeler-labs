-- Skeler Labs - ephemeral Fly.io lab sessions.
--
-- A lab with a runtime image is not a static catalogue link. Clicking Play
-- leases one of the pre-created slot apps, creates one Machine, and returns the
-- slot URL. The raw flag lives only long enough to be injected into the
-- Machine; the database stores the SHA-256 hash used for submission checks.

alter table labs
    add column if not exists runtime_image text not null default '';

create table if not exists lab_sessions (
    id                uuid primary key default gen_random_uuid(),
    user_id           uuid not null references users (id) on delete cascade,
    lab_id            uuid not null references labs (id) on delete cascade,
    slug              text not null,
    status            text not null default 'queued'
        check (status in ('queued', 'starting', 'running', 'stopped', 'failed', 'expired')),
    slot_app          text,
    machine_id        text,
    public_url        text not null default '',
    flag_sha256       text not null default '',
    region            text not null default 'sin',
    queue_position    integer not null default 0 check (queue_position >= 0),
    launch_claimed_at timestamptz,
    error             text not null default '',
    created_at        timestamptz not null default now(),
    started_at        timestamptz,
    expires_at        timestamptz not null default now(),
    ended_at          timestamptz,
    updated_at        timestamptz not null default now()
);

create index if not exists lab_sessions_user_idx
    on lab_sessions (user_id, created_at desc);
create index if not exists lab_sessions_status_idx
    on lab_sessions (status, created_at);
create index if not exists lab_sessions_slot_idx
    on lab_sessions (slot_app, status);

-- One live session per account. A queued session counts as live, so a user
-- cannot fill the queue by opening every lab in a second tab.
create unique index if not exists lab_sessions_one_live_per_user_idx
    on lab_sessions (user_id)
    where status in ('queued', 'starting', 'running');

-- Machines are unique per Fly app, and a machine id must never be attached to
-- two sessions.
create unique index if not exists lab_sessions_machine_idx
    on lab_sessions (machine_id)
    where machine_id is not null;
