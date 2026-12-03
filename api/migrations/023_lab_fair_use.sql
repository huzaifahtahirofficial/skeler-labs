-- Skeler Labs - fair use for the paid lab tier.
--
-- Paid sessions run on Northflank, which bills compute by the second. Track
-- the seconds each account consumes in the current calendar month so one
-- account cannot exhaust the project's credits. The counter is keyed by the
-- month it belongs to; reads and writes treat a stale month as zero, and a
-- sweep clears old months so every account starts the calendar month fresh.

alter table users
    add column if not exists lab_usage_month date,
    add column if not exists monthly_lab_seconds integer not null default 0
        check (monthly_lab_seconds >= 0);

-- usage_recorded makes metering idempotent: stop, reap and orphan sweeps can
-- all close the same session, but only the transition out of a live state adds
-- seconds to the account.
alter table lab_sessions
    add column if not exists usage_recorded boolean not null default false;

-- Sessions that ended before metering existed must not be billed retroactively.
update lab_sessions
   set usage_recorded = true
 where status in ('stopped', 'failed', 'expired')
   and not usage_recorded;
