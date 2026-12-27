-- Skeler Labs — paid Fly org pool.
--
-- Paying accounts now run on Fly Machines in the SkelerSecurity organisation
-- instead of Northflank. 'fly_paid' is a separate provider from the free 'fly'
-- slots so slot allocation, queues, metering and the reaper never mix the two
-- organisations. Legacy Northflank rows stay valid so they can still be
-- reaped and destroyed.

alter table lab_sessions
    drop constraint if exists lab_sessions_provider_check;
alter table lab_sessions
    add constraint lab_sessions_provider_check
    check (provider in ('fly', 'fly_paid', 'northflank'));
