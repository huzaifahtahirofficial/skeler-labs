-- Skeler Labs - reserve NetPulse for administrators.
--
-- The lab is finished and runnable, but it should not appear in the public
-- catalogue yet. `admin_only` hides an entry from the catalogue, tracks, paths
-- and public statistics for every ordinary viewer. An authenticated
-- administrator still sees and can launch it from the normal lab page, which
-- keeps the operator able to verify the machine.
--
-- Visibility is independent of `release_at`, so an admin-only lab never leaks
-- on its scheduled date. Flip the flag off to publish it.
--
-- To publish it on the December drop:
--   update labs
--      set admin_only = false,
--          public_open = false,
--          release_date = date '2026-12-14',
--          release_at = timestamptz '2026-12-14 00:00:00+00',
--          updated_at = now()
--    where slug = 'commandinjection';

alter table labs
    add column if not exists admin_only boolean not null default false;

update labs
   set admin_only = true,
       public_open = false,
       release_date = date '2026-12-14',
       release_at = timestamptz '2026-12-14 00:00:00+00',
       updated_at = now()
 where slug = 'commandinjection';
