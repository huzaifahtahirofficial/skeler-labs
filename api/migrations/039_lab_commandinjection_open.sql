-- Skeler Labs - open NetPulse now.
--
-- The lab was catalogued with release_at on the next Monday drop, and the
-- public catalogue hides scheduled rows entirely. The operator asked to make it
-- visible immediately, so this clears the schedule and opens it to every
-- account rather than leaving it behind the early-access window.
--
-- To put it back on the December drop:
--   update labs
--      set public_open = false,
--          release_date = date '2026-12-14',
--          release_at = timestamptz '2026-12-14 00:00:00+00',
--          updated_at = now()
--    where slug = 'commandinjection';

update labs
   set public_open = true,
       release_date = current_date,
       release_at = now(),
       updated_at = now()
 where slug = 'commandinjection';
