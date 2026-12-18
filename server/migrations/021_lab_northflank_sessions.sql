-- Skeler Labs - paid lab sessions on Northflank.
--
-- Every session now records which control plane owns it. Older rows default to
-- Fly, so the existing slot reaper keeps working without a backfill. A
-- Northflank session stores the deployment service ID that teardown and the
-- reaper need; the project is stored too so a project change cannot strand a
-- container that was created elsewhere.

alter table lab_sessions
    add column if not exists provider text not null default 'fly',
    add column if not exists northflank_service_id text,
    add column if not exists northflank_project_id text;

alter table lab_sessions
    drop constraint if exists lab_sessions_provider_check;
alter table lab_sessions
    add constraint lab_sessions_provider_check
    check (provider in ('fly', 'northflank'));

-- A deployment service must never be attached to two sessions. Fly machine IDs
-- already have a matching partial unique index in 019.
create unique index if not exists lab_sessions_northflank_service_idx
    on lab_sessions (northflank_service_id)
    where northflank_service_id is not null;

create index if not exists lab_sessions_provider_status_idx
    on lab_sessions (provider, status, created_at);
