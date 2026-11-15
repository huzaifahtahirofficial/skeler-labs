-- Skeler Labs — transactional email outbox.
--
-- Payment mail is the only mail tied to money: a lost "Pro access activated"
-- message turns into a support ticket. Those messages are written here inside
-- the request that triggers them, then delivered by a worker with bounded
-- retries. Verification mail still goes out directly because it is not a
-- financial record and the account works without it.
--
-- Only the template name and its parameters are stored, never rendered HTML, so
-- a compromised database cannot be used to smuggle arbitrary content into the
-- relay.

create table if not exists email_outbox (
    id              uuid primary key default gen_random_uuid(),
    template        text not null,
    recipient       text not null,
    payload         jsonb not null default '{}'::jsonb,
    status          text not null default 'pending'
                    check (status in ('pending', 'sending', 'sent', 'failed')),
    attempts        int not null default 0,
    max_attempts    int not null default 6,
    next_attempt_at timestamptz not null default now(),
    last_error      text not null default '',
    created_at      timestamptz not null default now(),
    updated_at      timestamptz not null default now(),
    sent_at         timestamptz
);

create index if not exists email_outbox_due_idx
    on email_outbox (next_attempt_at)
    where status = 'pending';

create index if not exists email_outbox_failed_idx
    on email_outbox (updated_at desc)
    where status = 'failed';

-- Accounting keeps the delivery trail; prune sent rows after 30 days so the
-- table does not grow without bound.
delete from email_outbox
 where status = 'sent' and sent_at < now() - interval '30 days';
